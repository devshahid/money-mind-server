/**
 * Bank Statement PDF Import — bank contracts (Task 1).
 *
 * The `BankParser` contract, `BankDefinition`, `BankId`, and `Raw_Transaction_Row`.
 *
 * Separation of concerns (Requirement 8, 9):
 *  - The Bank_Detector is the SOLE component that selects a bank; a BankParser
 *    only parses an ALREADY-selected bank's Extracted_Document.
 *  - A BankParser consumes only the ExtractedDocument (+ its own definition) and
 *    MUST NOT access raw PDF bytes/paths/library internals, and MUST NOT persist.
 *
 * Types only — no parser implementations here (those are later tasks; SBI has no
 * parser at all — decryption only).
 */

import type { ExtractedDocument } from '../statement/types/extracted-document';

/**
 * Stable, controlled internal bank identifier (snake_case).
 * Display names are separate (see BankDefinition.displayName).
 *
 * `sbi` is included for detection/decryption ONLY — no transaction parser is
 * registered for it until a real SBI transaction statement is available.
 */
export type BankId = 'kotak' | 'dcb' | 'idfc_first' | 'hdfc' | 'standard_chartered' | 'sbi';

/**
 * A row recovered by a BankParser BEFORE canonical normalization. Fields mirror
 * what a bank statement column can provide; all are strings/raw as read from the
 * document (normalization/typing happens in the Transaction_Normalizer, a later
 * task). May carry lightweight parser provenance for diagnostics.
 */
export interface RawTransactionRow {
  /** Raw transaction-date token as read from the statement (unparsed). */
  date?: string;
  /** Raw value-date token, when the statement has a separate column. */
  valueDate?: string;
  /** Assembled narration/description (continuation lines already merged). */
  narration?: string;
  /** Raw reference number, when present. */
  referenceNumber?: string;
  /** Raw cheque number, when present. */
  chequeNumber?: string;
  /** Raw debit/withdrawal amount token, when the row is a debit. */
  debit?: string;
  /** Raw credit/deposit amount token, when the row is a credit. */
  credit?: string;
  /** Raw running/closing balance token, when the bank prints one. */
  balance?: string;
  /** 1-based source page this row was parsed from (diagnostics/provenance). */
  sourcePage?: number;
}

/**
 * Static description of a supported bank: its identity, detection signals, and
 * date/column configuration. Lives in the Bank_Parser_Registry. This is a
 * structural contract; concrete signal/config shapes are refined by the detector
 * and parser tasks.
 */
export interface BankDefinition {
  /** Stable internal identifier. */
  bankId: BankId;
  /** Human-readable name (e.g. "IDFC FIRST Bank"). Separate from bankId. */
  displayName: string;
  /**
   * Detection signals used by the Bank_Detector to score this bank against an
   * ExtractedDocument (e.g. IFSC prefix, title/header text, column-header
   * signature). Kept open here; the detector task defines the concrete shape.
   */
  detectionSignals: BankDetectionSignals;
}

/**
 * Signals the Bank_Detector uses to score a candidate bank. Intentionally
 * minimal at the contract stage; the detection task may extend it.
 */
export interface BankDetectionSignals {
  /** Expected IFSC prefix (e.g. "KKBK" for Kotak), when applicable. */
  ifscPrefix?: string;
  /** Substrings expected in the statement title/header. */
  titleKeywords?: string[];
  /** Substrings expected in the transaction table's column header row. */
  columnHeaderKeywords?: string[];
}

/**
 * The contract every supported bank parser implements.
 *
 * `detect` returns a confidence in [0,1] that this parser owns the document — it
 * is a scoring hook consumed by the Bank_Detector, NOT a place to select the
 * bank. `parse` runs only after the detector has selected this bank.
 */
export interface BankParser {
  /** The bank this parser handles. */
  readonly bankId: BankId;
  /** Static definition (identity + detection signals). */
  readonly definition: BankDefinition;
  /**
   * Confidence in [0,1] that this parser's bank produced the document.
   * Pure/read-only over the ExtractedDocument.
   */
  detect(document: ExtractedDocument): number;
  /**
   * Parse an ALREADY-SELECTED bank's document into raw rows. MUST NOT access
   * raw PDF bytes/paths or persist anything.
   */
  parse(document: ExtractedDocument): RawTransactionRow[];
}
