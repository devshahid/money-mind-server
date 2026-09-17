/**
 * Bank Statement PDF Import — Canonical → ITransactionPayload mapper (Task 8).
 *
 * Converts a `CanonicalTransaction` into the EXISTING `ITransactionPayload`
 * shape (Requirement 11.4) so PDF-imported rows flow through the unchanged
 * `TransactionLogsService` — used both for:
 *   - dedup hashing in the validator (Task 8), and
 *   - confirmation/persistence (Task 10).
 *
 * Field mapping (must match how the service interprets a payload):
 *   - `direction` → `withdrawlAmount` (debit) OR `depositAmount` (credit), as a
 *     string; the OTHER stays an empty string. The service derives `isCredit`
 *     from whether `withdrawlAmount` is a non-empty string, so exactly one of
 *     the two amount strings is populated.
 *   - `transactionDate` (Date) → `date` string in `DD-MM-YYYY` (an accepted
 *     `parseFlexibleDate` format), so the service re-parses it identically.
 *   - `valueDate` (Date) → `valueDate` string (same format) when present.
 *   - `referenceNumber` → `refNumber`; `runningBalance` → `closingBalance`.
 *   - `isCash` defaults to false when undefined.
 *
 * No rounding or reformatting of amounts beyond a plain numeric string, so the
 * dedup hash stays consistent.
 */

import dayjs from 'dayjs';
import type { CanonicalTransaction } from '../types/canonical-transaction';
import type { ITransactionPayload } from '../../models/transaction-logs.model';

/** Format a Date as DD-MM-YYYY (an accepted parseFlexibleDate format). */
const formatDate = (date: Date): string => dayjs(date).format('DD-MM-YYYY');

/** Amount as a plain numeric string (no grouping); '' when not applicable. */
const amountString = (n: number | undefined): string => (n === undefined ? '' : String(n));

/**
 * Map one CanonicalTransaction to the existing payload shape.
 */
export const toTransactionPayload = (txn: CanonicalTransaction): ITransactionPayload => {
  const isDebit = txn.direction === 'debit';
  return {
    date: formatDate(txn.transactionDate),
    narration: txn.narration,
    withdrawlAmount: isDebit ? amountString(txn.amount) : '',
    depositAmount: isDebit ? '' : amountString(txn.amount),
    refNumber: txn.referenceNumber ?? '',
    valueDate: txn.valueDate ? formatDate(txn.valueDate) : '',
    closingBalance: txn.runningBalance ?? 0,
    isCash: txn.isCash ?? false,
  };
};

/** Map a batch of canonical transactions to payloads. */
export const toTransactionPayloads = (txns: CanonicalTransaction[]): ITransactionPayload[] =>
  txns.map(toTransactionPayload);
