/**
 * Bank Statement PDF Import — generic PDF text extractor (Task 3).
 *
 * Converts a validated PDF (bytes + optional password from Task 2 intake) into
 * Task 1's generic, bank-agnostic positioned-document model:
 *
 *   ExtractedDocument
 *     └── ExtractedPage[]
 *          └── ExtractedLine[]
 *               └── ExtractedTextCell[]
 *
 * It is COMPLETELY bank-agnostic: no bank detection, no column mapping, no date/
 * amount/debit-credit interpretation, no header/footer removal, no normalization.
 * It only preserves text + position. Later bank-specific parsers consume this.
 *
 * PDF opening/decryption is delegated to the shared `openPdfDocument` helper
 * (same logic Task 2 uses); this file adds NO new PDF library and does not
 * duplicate password handling.
 *
 * SECURITY: the password is only forwarded to the open helper; it is never
 * logged, persisted, or returned. Extracted financial content is never logged.
 */

import type {
  ExtractedDocument,
  ExtractedPage,
  ExtractedLine,
  ExtractedTextCell,
} from '../types/extracted-document';
import { openPdfDocument, PdfTextItem } from './pdfDocument';

/**
 * Vertical (Y) proximity, in PDF user-space units, within which text cells are
 * considered to belong to the same visual line. PDF coordinates are floating
 * point and font sizes vary between banks, so this is a small, single,
 * configurable tolerance used by the whole grouping algorithm — NOT scattered
 * per-call constants, and NOT a bank-specific rule.
 */
export const DEFAULT_LINE_Y_TOLERANCE = 2.5;

/** Options for the generic extractor (implementation-time configuration). */
export interface ExtractOptions {
  /** Y-proximity tolerance for grouping cells into a line. */
  lineYTolerance?: number;
}

/** Non-success extraction outcomes (mirror the shared open outcomes). */
export type ExtractFailureOutcome = 'malformed' | 'password_required' | 'password_incorrect';

export interface ExtractSuccess {
  ok: true;
  document: ExtractedDocument;
}

export interface ExtractFailure {
  ok: false;
  outcome: ExtractFailureOutcome;
  encrypted: boolean;
}

export type ExtractResult = ExtractSuccess | ExtractFailure;

/**
 * Convert a single pdf.js text item into an ExtractedTextCell.
 * The transform matrix is [a, b, c, d, e, f] where e = x and f = y (PDF user
 * space, origin bottom-left). Height falls back to the transform scale when the
 * item does not report it.
 */
function toCell(item: PdfTextItem): ExtractedTextCell | null {
  if (typeof item.str !== 'string' || item.str.length === 0) return null;
  const transform = item.transform;
  const x = Array.isArray(transform) ? (transform[4] ?? 0) : 0;
  const y = Array.isArray(transform) ? (transform[5] ?? 0) : 0;
  const width = typeof item.width === 'number' ? item.width : 0;
  let height = typeof item.height === 'number' ? item.height : 0;
  if (height === 0 && Array.isArray(transform)) {
    // Derive glyph height from the vertical scale/skew of the transform.
    height = Math.hypot(transform[1] ?? 0, transform[3] ?? 0);
  }
  return { text: item.str, x, y, width, height };
}

/**
 * Group already-collected cells into lines by Y proximity, sort each line's
 * cells left-to-right by X, and produce a readable `text` for the line WITHOUT
 * discarding any cell. Deterministic output: lines top-to-bottom, cells L→R.
 */
function groupCellsIntoLines(cells: ExtractedTextCell[], yTolerance: number): ExtractedLine[] {
  const lines: ExtractedLine[] = [];

  for (const cell of cells) {
    // Find an existing line whose Y is within tolerance.
    let line = lines.find((l) => Math.abs(l.y - cell.y) <= yTolerance);
    if (!line) {
      line = { y: cell.y, text: '', cells: [] };
      lines.push(line);
    }
    line.cells.push(cell);
  }

  // Lines top-to-bottom (higher Y first, since PDF origin is bottom-left).
  lines.sort((a, b) => b.y - a.y);

  for (const line of lines) {
    // Cells left-to-right.
    line.cells.sort((a, b) => a.x - b.x);
    // Build the line text by joining cells with a single space between cells
    // that are not already separated by whitespace. Original cell.text is left
    // untouched; only the derived line.text uses light spacing.
    line.text = buildLineText(line.cells);
  }

  return lines;
}

/**
 * Construct a line's display text from its (already X-sorted) cells. Inserts a
 * single separating space between adjacent cells only when neither side already
 * provides whitespace, so meaningful spaces inside a cell are preserved and we
 * do not glue unrelated words together. Cell.text values are NOT mutated.
 */
function buildLineText(cells: ExtractedTextCell[]): string {
  let text = '';
  for (let i = 0; i < cells.length; i++) {
    const current = cells[i].text;
    if (i === 0) {
      text = current;
      continue;
    }
    const endsWithSpace = /\s$/.test(text);
    const startsWithSpace = /^\s/.test(current);
    if (!endsWithSpace && !startsWithSpace) {
      text += ' ';
    }
    text += current;
  }
  return text;
}

/**
 * Extract the generic positioned-document model from validated PDF bytes.
 *
 * On a scanned/image-only PDF this still succeeds but yields a document with
 * `isLikelyScanned = true` and `totalTextItems = 0` (consistent with the Task 1
 * contract); the caller decides how to treat it (Task 2 already rejects scanned
 * uploads before this stage would run).
 */
export async function extractDocument(
  sourceBytes: Uint8Array,
  password?: string,
  options: ExtractOptions = {}
): Promise<ExtractResult> {
  const yTolerance = options.lineYTolerance ?? DEFAULT_LINE_Y_TOLERANCE;

  const opened = await openPdfDocument(sourceBytes, password);
  if (opened.outcome !== 'ok' || !opened.doc) {
    // outcome is one of the non-ok open outcomes here.
    return {
      ok: false,
      outcome: opened.outcome as ExtractFailureOutcome,
      encrypted: opened.encrypted,
    };
  }

  const doc = opened.doc;
  try {
    const numPages = doc.numPages;
    const pages: ExtractedPage[] = [];
    let totalTextItems = 0;

    for (let pageNumber = 1; pageNumber <= numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      try {
        const tc = await page.getTextContent();
        totalTextItems += tc.items.length;

        const cells: ExtractedTextCell[] = [];
        for (const item of tc.items) {
          const cell = toCell(item);
          if (cell) cells.push(cell);
        }

        const lines = groupCellsIntoLines(cells, yTolerance);
        pages.push({ pageNumber, lines });
      } finally {
        // Free per-page resources promptly (bounded memory for large PDFs).
        page.cleanup();
      }
    }

    const document: ExtractedDocument = {
      pages,
      totalTextItems,
      isLikelyScanned: totalTextItems === 0,
    };
    return { ok: true, document };
  } catch {
    // A failure while reading pages → malformed (no statement content leaked).
    return { ok: false, outcome: 'malformed', encrypted: opened.encrypted };
  } finally {
    try {
      await doc.destroy();
    } catch {
      // best-effort resource cleanup
    }
  }
}
