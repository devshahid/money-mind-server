/**
 * Bank Statement PDF Import — Transaction Normalizer (Task 7).
 *
 * Converts bank-agnostic `RawTransactionRow[]` (produced by a Bank_Parser) into
 * `CanonicalTransaction[]` — the single per-transaction representation the rest
 * of the pipeline (validator, preview, confirm) consumes (Requirement 11, 13).
 *
 * Rules:
 *  - Mandatory fields (transactionDate, narration, amount, direction) must be
 *    derivable; a row missing/invalid on any of them is NOT silently coerced —
 *    it is reported as an invalid row so the validator can hard-fail the
 *    document (Requirement 12.2). The normalizer never fabricates a date/amount.
 *  - Optional fields (valueDate, referenceNumber, chequeNumber, runningBalance,
 *    transactionMode, isCash) are populated ONLY when the source provides them
 *    (Requirement 13.2).
 *  - No statement-level fields and no extraction internals land on the canonical
 *    row (Requirement 13.3).
 */

import type { CanonicalTransaction, TransactionMode } from '../types/canonical-transaction';
import type { RawTransactionRow } from '../../banks/types';
import { common } from '../../../../utils/common';

/** A row that could not be normalized into a valid CanonicalTransaction. */
export interface InvalidRow {
  /** Index of the offending raw row (for diagnostics; never user-facing PII). */
  index: number;
  /** Machine-readable reasons the row is invalid. */
  reasons: string[];
  /** Source page, when known (diagnostics). */
  sourcePage?: number;
}

/** Outcome of normalizing a batch of raw rows. */
export interface NormalizationResult {
  transactions: CanonicalTransaction[];
  /** Rows that failed mandatory-field derivation (empty when all rows are valid). */
  invalidRows: InvalidRow[];
}

/** Parse an amount token (already comma-stripped by the parser, but be defensive). */
const parseAmount = (token: string | undefined): number | null => {
  if (!token) return null;
  const n = Number(token.replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
};

/**
 * Best-effort transaction-mode inference from the narration. Returns `undefined`
 * when no known signal is present — the mode is optional and we never guess
 * beyond an explicit keyword (Requirement 13.2). Bank-agnostic: keys off common
 * Indian bank narration prefixes/keywords, not any single bank's format.
 */
export const inferTransactionMode = (narration: string): TransactionMode | undefined => {
  const n = narration.toUpperCase();
  if (/\bUPI\b/.test(n)) return 'UPI';
  if (/\bIMPS\b/.test(n)) return 'IMPS';
  if (/\bNEFT\b/.test(n)) return 'NEFT';
  if (/\bRTGS\b/.test(n)) return 'RTGS';
  if (/\bPOS\b/.test(n)) return 'POS';
  if (/\b(ATM|NFSCWD|CWDR|CASH\s*WDL|CASH\s*WITHDRAWAL)\b/.test(n)) return 'ATM';
  if (/\b(INT\.?|INTEREST)\b/.test(n)) return 'INTEREST';
  if (/\b(CGST|SGST|IGST|CHARGES?|FEE|FEES|COMMISSION)\b/.test(n)) return 'CHARGE';
  if (/\b(REV|REVERSAL|REVERSED)\b/.test(n)) return 'REVERSAL';
  if (/\b(CASH\s*DEP|CASH\s*DEPOSIT|BY\s*CASH|CASH)\b/.test(n)) return 'CASH';
  return undefined;
};

/** Whether a narration indicates a cash transaction (optional flag). */
const inferIsCash = (mode: TransactionMode | undefined): boolean | undefined =>
  mode === 'CASH' || mode === 'ATM' ? true : undefined;

/**
 * Normalize a single raw row. Returns the canonical transaction, or a list of
 * reasons it is invalid (mandatory field(s) not derivable).
 */
const normalizeRow = (
  raw: RawTransactionRow
): { transaction: CanonicalTransaction } | { reasons: string[] } => {
  const reasons: string[] = [];

  const transactionDate = raw.date ? common.parseFlexibleDate(raw.date) : null;
  if (!transactionDate) reasons.push('invalid_or_missing_date');

  const narration = (raw.narration ?? '').trim();
  if (!narration) reasons.push('missing_narration');

  const debit = parseAmount(raw.debit);
  const credit = parseAmount(raw.credit);
  if (debit !== null && credit !== null) reasons.push('both_debit_and_credit');
  if (debit === null && credit === null) reasons.push('missing_amount');

  const direction: 'debit' | 'credit' | null =
    debit !== null && credit === null
      ? 'debit'
      : credit !== null && debit === null
        ? 'credit'
        : null;
  const amount = direction === 'debit' ? debit : direction === 'credit' ? credit : null;
  if (amount !== null && amount <= 0) reasons.push('non_positive_amount');

  if (reasons.length > 0 || !transactionDate || direction === null || amount === null) {
    return { reasons: reasons.length > 0 ? reasons : ['unparseable_row'] };
  }

  const mode = inferTransactionMode(narration);
  const runningBalance = parseAmount(raw.balance);
  const valueDate = raw.valueDate ? common.parseFlexibleDate(raw.valueDate) : null;

  const transaction: CanonicalTransaction = {
    transactionDate,
    narration,
    amount,
    direction,
  };
  if (valueDate) transaction.valueDate = valueDate;
  if (raw.referenceNumber) transaction.referenceNumber = raw.referenceNumber;
  if (raw.chequeNumber) transaction.chequeNumber = raw.chequeNumber;
  if (runningBalance !== null) transaction.runningBalance = runningBalance;
  if (mode) transaction.transactionMode = mode;
  const isCash = inferIsCash(mode);
  if (isCash !== undefined) transaction.isCash = isCash;

  return { transaction };
};

/**
 * Normalize a batch of raw rows into canonical transactions, collecting any rows
 * that fail mandatory-field derivation for the validator to act on.
 */
export const normalizeRows = (rawRows: RawTransactionRow[]): NormalizationResult => {
  const transactions: CanonicalTransaction[] = [];
  const invalidRows: InvalidRow[] = [];

  rawRows.forEach((raw, index) => {
    const result = normalizeRow(raw);
    if ('transaction' in result) {
      transactions.push(result.transaction);
    } else {
      invalidRows.push({ index, reasons: result.reasons, sourcePage: raw.sourcePage });
    }
  });

  return { transactions, invalidRows };
};
