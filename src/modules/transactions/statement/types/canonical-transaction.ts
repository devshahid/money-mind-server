/**
 * Bank Statement PDF Import — Canonical_Transaction (Task 1).
 *
 * The single per-transaction representation that PDF import produces (and that a
 * future migration could also produce for Excel) before entering the EXISTING
 * persistence pipeline (TransactionLogsService).
 *
 * INVARIANTS (Requirement 13):
 *  - Focused on per-transaction business data ONLY.
 *  - MUST NOT contain rowId or any database identifier (rowId lives on
 *    Preview_Transaction; DB ids belong to the existing TransactionLogs model).
 *  - MUST NOT contain statement-level metadata (bankId, account number, IFSC,
 *    statement period, opening/closing balance) — those live on Statement_Metadata.
 *  - MUST NOT contain PDF-extraction internals (rawText, glyph coordinates, page
 *    layout) — those live on Extracted_Document / Raw_Transaction_Row.
 *  - MUST NOT contain the password or raw PDF data.
 *
 * Types only — no runtime logic.
 */

/** Credit (money in) or debit (money out). */
export type TransactionDirection = 'credit' | 'debit';

/**
 * Recognised transaction modes. `OTHER` is the safe fallback so parsers never
 * need to invent values. Populated only when the source narration/columns make
 * the mode determinable.
 */
export type TransactionMode =
  | 'UPI'
  | 'NEFT'
  | 'RTGS'
  | 'IMPS'
  | 'ATM'
  | 'POS'
  | 'CHARGE'
  | 'INTEREST'
  | 'REVERSAL'
  | 'CASH'
  | 'OTHER';

/**
 * One normalized transaction.
 *
 * Mandatory fields are always present and valid. Optional fields are populated
 * ONLY when the source statement provides them (Requirement 13.1–13.2).
 */
export interface CanonicalTransaction {
  // --- Mandatory ---
  /** A valid transaction date. */
  transactionDate: Date;
  /** Non-empty narration/description. */
  narration: string;
  /** Strictly positive amount (direction carries the sign semantics). */
  amount: number;
  /** Whether the amount is a credit or a debit. */
  direction: TransactionDirection;

  // --- Optional (only when the source provides them) ---
  /** Value date, when the statement distinguishes it from the transaction date. */
  valueDate?: Date;
  /** Bank reference number, when present. */
  referenceNumber?: string;
  /** Cheque number, when present. */
  chequeNumber?: string;
  /** Per-row closing/running balance where the bank prints one (used for reconciliation). */
  runningBalance?: number;
  /** Transaction mode, when determinable from the source. */
  transactionMode?: TransactionMode;
  /** Whether this is a cash transaction, when determinable. */
  isCash?: boolean;
}
