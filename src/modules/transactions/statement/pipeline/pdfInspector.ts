/**
 * Bank Statement PDF Import — bank-agnostic PDF inspector (Task 2).
 *
 * Opens a PDF with pdfjs-dist ONLY to determine intake-relevant status:
 *   - is it a valid/readable PDF (vs malformed)?
 *   - is it encrypted (password required / incorrect password)?
 *   - is it scanned/image-only (no extractable text)?
 *
 * This is NOT the bank-facing extractor (Task 3+). It extracts just enough text
 * to count text items per page so a scanned PDF can be rejected. It has NO bank
 * knowledge and produces no ExtractedDocument / transaction data.
 *
 * SECURITY:
 *   - The password is used only to open the document in-memory and is never
 *     logged, persisted, returned, or placed in an error message.
 *   - Uses the pdfjs legacy build (pure JS, Lambda-safe; the rendering-only
 *     `canvas` optional dependency is not used).
 *   - pdf.js may transfer/detach the input buffer, so each open attempt receives
 *     a fresh copy of the bytes.
 */

import path from 'path';

/**
 * pdfjs-dist legacy CommonJS build (pure JS, Lambda-safe). The rendering-only
 * `canvas` optional dependency is intentionally NOT installed; pdf.js logs a
 * harmless "Cannot polyfill DOMMatrix/Path2D" warning that does not affect text
 * detection (we never render).
 */
type PdfjsModule = {
  getDocument: (opts: Record<string, unknown>) => { promise: Promise<unknown> };
};
// pdfjs-dist v3 legacy is a CommonJS module; require() is the correct loader here.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pdfjs: PdfjsModule = require('pdfjs-dist/legacy/build/pdf.js');

// Standard fonts ship with pdfjs-dist; pointing at them silences harmless
// font warnings. They do not affect text detection.
const STANDARD_FONT_DATA_URL = path.join(
  path.dirname(require.resolve('pdfjs-dist/package.json')),
  'standard_fonts/'
);

/** The inspection outcome (bank-agnostic). */
export type PdfInspectionOutcome =
  | 'ok'
  | 'malformed'
  | 'password_required'
  | 'password_incorrect'
  | 'scanned';

export interface PdfInspectionResult {
  outcome: PdfInspectionOutcome;
  encrypted: boolean;
  pageCount?: number;
}

/**
 * pdf.js PasswordException codes.
 * 1 = NEED_PASSWORD (encrypted, none supplied)
 * 2 = INCORRECT_PASSWORD (wrong password supplied)
 */
const PDF_PASSWORD_EXCEPTION = 'PasswordException';

interface OpenAttemptResult {
  doc: unknown | null;
  encrypted: boolean;
  outcome: 'ok' | 'password_required' | 'password_incorrect' | 'malformed';
}

async function openDocument(
  sourceBytes: Uint8Array,
  password?: string
): Promise<OpenAttemptResult> {
  // Fresh copy per attempt — pdf.js may detach the input buffer.
  const freshData = (): Uint8Array => new Uint8Array(sourceBytes);
  const baseOpts = {
    disableFontFace: true,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
    isEvalSupported: false,
    // Suppress pdf.js info/warn chatter (e.g. "Indexing all PDF objects") so no
    // statement internals are logged. 0 = ERRORS only.
    verbosity: 0,
  };

  // Attempt 1: open without a password to learn whether it is encrypted.
  try {
    const doc = await pdfjs.getDocument({ ...baseOpts, data: freshData() }).promise;
    return { doc, encrypted: false, outcome: 'ok' };
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name !== PDF_PASSWORD_EXCEPTION) {
      // Not a password issue → treat as malformed/unreadable.
      return { doc: null, encrypted: false, outcome: 'malformed' };
    }
    if (!password) {
      return { doc: null, encrypted: true, outcome: 'password_required' };
    }
    // Attempt 2: retry with the supplied password (kept only in memory).
    try {
      const doc = await pdfjs.getDocument({ ...baseOpts, data: freshData(), password }).promise;
      return { doc, encrypted: true, outcome: 'ok' };
    } catch (err2) {
      const name2 = (err2 as { name?: string })?.name;
      if (name2 === PDF_PASSWORD_EXCEPTION) {
        return { doc: null, encrypted: true, outcome: 'password_incorrect' };
      }
      // A non-password error after a valid password → malformed.
      return { doc: null, encrypted: true, outcome: 'malformed' };
    }
  }
}

/**
 * Inspect a PDF for intake purposes. Determines encryption/password state,
 * malformed state, and scanned (no-text) state. Does NOT return document text.
 */
export async function inspectPdf(
  sourceBytes: Uint8Array,
  password?: string
): Promise<PdfInspectionResult> {
  const opened = await openDocument(sourceBytes, password);

  if (opened.outcome !== 'ok' || !opened.doc) {
    return { outcome: opened.outcome, encrypted: opened.encrypted };
  }

  const doc = opened.doc as {
    numPages: number;
    getPage: (n: number) => Promise<{
      getTextContent: () => Promise<{ items: unknown[] }>;
      cleanup: () => void;
    }>;
    destroy: () => Promise<void>;
  };

  try {
    const numPages = doc.numPages;
    let totalTextItems = 0;

    for (let p = 1; p <= numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      totalTextItems += tc.items.length;
      page.cleanup();
      // Early exit: once we have text, it is not scanned.
      if (totalTextItems > 0) break;
    }

    if (totalTextItems === 0) {
      return { outcome: 'scanned', encrypted: opened.encrypted, pageCount: numPages };
    }
    return { outcome: 'ok', encrypted: opened.encrypted, pageCount: numPages };
  } catch {
    // Any failure while reading pages → treat as malformed (no content leaked).
    return { outcome: 'malformed', encrypted: opened.encrypted };
  } finally {
    try {
      await doc.destroy();
    } catch {
      // best-effort resource cleanup
    }
  }
}
