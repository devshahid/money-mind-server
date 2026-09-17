/**
 * Bank Statement PDF Import — bank-agnostic PDF inspector (Task 2).
 *
 * Opens a PDF (via the shared pdfDocument helper) ONLY to determine
 * intake-relevant status:
 *   - is it a valid/readable PDF (vs malformed)?
 *   - is it encrypted (password required / incorrect password)?
 *   - is it scanned/image-only (no extractable text)?
 *
 * This is NOT the bank-facing extractor (Task 3). It reads just enough text to
 * count text items per page so a scanned PDF can be rejected. It has NO bank
 * knowledge and produces no ExtractedDocument / transaction data.
 *
 * SECURITY: the password is used only to open the document in-memory and is
 * never logged, persisted, returned, or placed in an error message.
 */

import { openPdfDocument } from './pdfDocument';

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
 * Inspect a PDF for intake purposes. Determines encryption/password state,
 * malformed state, and scanned (no-text) state. Does NOT return document text.
 */
export async function inspectPdf(
  sourceBytes: Uint8Array,
  password?: string
): Promise<PdfInspectionResult> {
  const opened = await openPdfDocument(sourceBytes, password);

  if (opened.outcome !== 'ok' || !opened.doc) {
    return { outcome: opened.outcome, encrypted: opened.encrypted };
  }

  const doc = opened.doc;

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
