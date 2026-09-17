/**
 * Shared per-user transaction dedup hash (Task 8).
 *
 * Extracted verbatim from `TransactionLogsService.createHashMap` so BOTH the
 * existing Excel/JSON upload path and the new PDF import path produce the
 * IDENTICAL hash for the same transaction — a PDF-imported row therefore
 * deduplicates against an Excel-imported row and vice versa.
 *
 * The hash is intentionally built from the `ITransactionPayload` field shapes
 * (raw `date` string, `depositAmount`/`withdrawlAmount` strings, `refNumber`),
 * NOT the canonical Date/number types, so any new source must first map to
 * `ITransactionPayload` (see normalizer/toPayload.ts) before hashing.
 *
 * DO NOT change the format without a migration: the resulting string is stored
 * on `TransactionLogs.hashMap` and compared across every existing user record.
 * Format (unchanged):
 *   `${date}-${narration}-${refNumber}-${depositAmount}-${withdrawlAmount}`
 * where each field is trimmed, stripped of non-alphanumerics, and lowercased.
 */

import type { ITransactionPayload } from '../models/transaction-logs.model';

/** Normalize a single field: trim, strip non-alphanumerics, lowercase. */
const normalizeField = (value: string | number | undefined | null): string =>
  (value ?? '')
    .toString()
    .trim()
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();

/**
 * Build the dedup hash for a transaction payload. Pure and deterministic.
 * Preserves the exact original field order and normalization.
 */
export const createTransactionHash = (log: ITransactionPayload): string => {
  const date = normalizeField(log.date);
  const narration = normalizeField(log.narration);
  const withdrawlAmount = normalizeField(log.withdrawlAmount);
  const depositAmount = normalizeField(log.depositAmount);
  const refNumber = normalizeField(log.refNumber);
  return `${date}-${narration}-${refNumber}-${depositAmount}-${withdrawlAmount}`;
};
