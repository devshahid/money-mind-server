/**
 * Bank Statement PDF Import — shared pdfjs open/password helper (Task 2 + Task 3).
 *
 * Single source of truth for opening a PDF with pdfjs-dist, detecting encryption,
 * and applying a transient password. Both the Task 2 inspector and the Task 3
 * generic extractor use this so the open/decrypt logic is not duplicated.
 *
 * Bank-agnostic. No text extraction here — callers read pages themselves.
 *
 * SECURITY:
 *   - The password is used only to open the document in-memory and is never
 *     logged, persisted, returned, or placed in an error message.
 *   - pdf.js may transfer/detach the input buffer, so each open attempt receives
 *     a fresh copy of the bytes.
 */

import path from 'path';

import Module from 'module';

interface ModuleLoader {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
}

const moduleLoader = Module as unknown as ModuleLoader;
const originalLoad = moduleLoader._load;
moduleLoader._load = function (request: string, parent: unknown, isMain: boolean): unknown {
  if (request === 'canvas') {
    return {};
  }
  return Reflect.apply(originalLoad, this, [request, parent, isMain]);
};

/**
 * pdfjs-dist v3 legacy CommonJS build (pure JS, Lambda-safe). The rendering-only
 * `canvas` optional dependency is intentionally NOT installed; pdf.js logs a
 * harmless "Cannot polyfill DOMMatrix/Path2D" warning that does not affect text
 * extraction (we never render).
 */
export type PdfjsModule = {
  getDocument: (opts: Record<string, unknown>) => { promise: Promise<unknown> };
};
// pdfjs-dist v3 legacy is a CommonJS module; require() is the correct loader here.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pdfjs: PdfjsModule = require('pdfjs-dist/legacy/build/pdf.js');

// Standard fonts ship with pdfjs-dist; pointing at them silences harmless font
// warnings. They do not affect text extraction.
const STANDARD_FONT_DATA_URL = path.join(
  path.dirname(require.resolve('pdfjs-dist/package.json')),
  'standard_fonts/'
);

/** pdf.js `getDocument` options shared by every open attempt. */
const BASE_OPTS = {
  disableFontFace: true,
  standardFontDataUrl: STANDARD_FONT_DATA_URL,
  isEvalSupported: false,
  // Suppress pdf.js info/warn chatter (e.g. "Indexing all PDF objects") so no
  // statement internals are logged. 0 = ERRORS only.
  verbosity: 0,
};

/** pdf.js PasswordException name. Codes: 1 = NEED_PASSWORD, 2 = INCORRECT_PASSWORD. */
const PDF_PASSWORD_EXCEPTION = 'PasswordException';

/** Minimal structural view of a loaded pdf.js document (bank-agnostic). */
export interface PdfDocument {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPage>;
  destroy: () => Promise<void>;
}

/** Minimal structural view of a pdf.js page. */
export interface PdfPage {
  getTextContent: () => Promise<{ items: PdfTextItem[] }>;
  cleanup: () => void;
}

/** A pdf.js text item (subset we rely on). */
export interface PdfTextItem {
  str?: string;
  /** 6-element transform matrix [a, b, c, d, e, f]; e = x, f = y. */
  transform?: number[];
  width?: number;
  height?: number;
}

/** Outcome of attempting to open a PDF (bank-agnostic). */
export type PdfOpenOutcome = 'ok' | 'password_required' | 'password_incorrect' | 'malformed';

export interface PdfOpenResult {
  /** The opened document, or null when it could not be opened. */
  doc: PdfDocument | null;
  /** Whether the PDF is encrypted (password protected). */
  encrypted: boolean;
  outcome: PdfOpenOutcome;
}

/**
 * Open a PDF, transparently handling encryption. Tries with no password first to
 * learn whether the file is encrypted; if so and a password is supplied, retries
 * once with it. Returns a structured outcome; never throws for password/malformed
 * cases and never leaks the password.
 */
export async function openPdfDocument(
  sourceBytes: Uint8Array,
  password?: string
): Promise<PdfOpenResult> {
  // Fresh copy per attempt — pdf.js may detach the input buffer.
  const freshData = (): Uint8Array => new Uint8Array(sourceBytes);

  // Attempt 1: open without a password to learn whether it is encrypted.
  try {
    const doc = (await pdfjs.getDocument({ ...BASE_OPTS, data: freshData() })
      .promise) as PdfDocument;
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
      const doc = (await pdfjs.getDocument({ ...BASE_OPTS, data: freshData(), password })
        .promise) as PdfDocument;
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
