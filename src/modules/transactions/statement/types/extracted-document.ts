/**
 * Bank Statement PDF Import — Extracted_Document (Task 1).
 *
 * The generic, bank-agnostic representation produced by the PDF_Extractor.
 * This is where raw extraction internals (coordinates) live — NEVER on
 * Canonical_Transaction (Requirement 7, 18.5).
 *
 * This contract MUST NOT reference any bank, transaction mode, cheque semantics,
 * or column names — it is purely positional text (Requirement 7.3).
 *
 * Types only — no runtime logic.
 */

/**
 * A single positioned piece of text on a page, with its bounding box in PDF
 * user-space units (origin bottom-left, as produced by the extraction layer).
 */
export interface ExtractedTextCell {
  /** The text content of this cell. */
  text: string;
  /** Left edge (x) of the cell. */
  x: number;
  /** Baseline/position (y) of the cell. */
  y: number;
  /** Width of the cell. */
  width: number;
  /** Height of the cell. */
  height: number;
}

/**
 * A visual line: text cells grouped by vertical position and ordered
 * left-to-right by horizontal position.
 */
export interface ExtractedLine {
  /** The line's vertical position (y), used for grouping/ordering. */
  y: number;
  /** Convenience concatenation of the line's cell text (spacing is approximate). */
  text: string;
  /** The positioned cells that make up the line, ordered by x. */
  cells: ExtractedTextCell[];
}

/** One page of the extracted document. */
export interface ExtractedPage {
  /** 1-based page number, preserving page boundaries. */
  pageNumber: number;
  /** The page's lines, ordered top-to-bottom. */
  lines: ExtractedLine[];
}

/**
 * The full bank-agnostic extraction result handed to the Bank_Detector and the
 * selected Bank_Parser. Contains no bank knowledge and no business semantics.
 */
export interface ExtractedDocument {
  /** Ordered pages. */
  pages: ExtractedPage[];
  /** Total number of text items across all pages (0 ⇒ likely scanned/image PDF). */
  totalTextItems: number;
  /**
   * True when the document appears to be scanned/image-based (no extractable
   * text). Such documents are rejected as `unsupported_scanned`; OCR is out of
   * scope for this feature.
   */
  isLikelyScanned: boolean;
}
