/**
 * Bank Statement PDF Import — Transaction Validator (Task 8, Requirement 12).
 *
 * Classifies a parsed+normalized statement as `ok` | `warnings` | `failed`,
 * builds the per-row Preview_Transaction wrappers (rowId, duplicateStatus,
 * validationStatus), and produces the Validation_Report.
 *
 * HARD FAILURES (classification `failed`, no preview for confirmation):
 *  - any normalization invalidRows (missing/invalid mandatory field, both
 *    debit+credit, etc. — from the normalizer),
 *  - no transactions at all (boundaries not found),
 *  - a systemic/large reconciliation break,
 *  - the batch exceeds the preview size cap (Requirement 2.6).
 *
 * WARNINGS (classification `warnings`, importable after review):
 *  - an isolated, within-tolerance reconciliation discrepancy,
 *  - suspected header/footer contamination on a row,
 *  - (duplicates are NOT warnings — they are marked via duplicateStatus and
 *    skipped by Hash_Dedup at persistence).
 *
 * Dedup marking is done via an INJECTED lookup so this module stays pure and
 * unit-testable; the service wires in the real DB query.
 */

import type { CanonicalTransaction } from '../types/canonical-transaction';
import type { PreviewTransaction, DuplicateStatus } from '../types/preview-transaction';
import type {
  ValidationReport,
  ValidationClassification,
  RowValidationStatus,
} from '../types/validation-report';
import type { InvalidRow } from '../normalizer/toCanonical';
import { toTransactionPayload } from '../normalizer/toPayload';
import { createTransactionHash } from '../../utils/hashMap';
import {
  reconcile,
  BalanceContext,
  ReconciliationConfig,
  DEFAULT_RECONCILIATION_CONFIG,
} from './reconciliation';

/** Looks up which of the given dedup hashes already exist for the user. */
export type ExistingHashLookup = (hashes: string[]) => Promise<Set<string>>;

/** Validator configuration (implementation-time). */
export interface ValidatorConfig {
  /** Max transactions allowed in a single preview (session-size safety). */
  maxPreviewTransactions: number;
  reconciliation: ReconciliationConfig;
}

export const DEFAULT_VALIDATOR_CONFIG: ValidatorConfig = {
  maxPreviewTransactions: 2000,
  reconciliation: DEFAULT_RECONCILIATION_CONFIG,
};

export interface ValidateInput {
  transactions: CanonicalTransaction[];
  invalidRows: InvalidRow[];
  balances?: BalanceContext;
  /** Injected dedup lookup; when omitted, no duplicate marking is performed. */
  findExistingHashes?: ExistingHashLookup;
  config?: ValidatorConfig;
}

export interface ValidateResult {
  classification: ValidationClassification;
  report: ValidationReport;
  /** Present only when classification !== 'failed' (Requirement 12.9). */
  previewTransactions?: PreviewTransaction[];
}

/** Obvious header/footer contamination that a parser might have let through. */
const CONTAMINATION = [
  /statement of account/i,
  /opening balance/i,
  /closing balance/i,
  /end of statement/i,
  /page\s*\d+\s*of\s*\d+/i,
];

const looksContaminated = (narration: string): boolean =>
  CONTAMINATION.some((re) => re.test(narration));

const rowIdFor = (index: number): string => `r${index}`;

/**
 * Validate + classify a parsed statement and build preview rows.
 */
export const validateTransactions = async (input: ValidateInput): Promise<ValidateResult> => {
  const config = input.config ?? DEFAULT_VALIDATOR_CONFIG;
  const { transactions, invalidRows } = input;

  const reasons: string[] = [];

  // --- HARD failures that short-circuit (no preview) ---

  if (transactions.length === 0) {
    reasons.push('no_transactions_found');
    return failed(reasons);
  }

  if (invalidRows.length > 0) {
    reasons.push('unparseable_rows_present');
    // Surface the distinct reasons (non-sensitive) for diagnostics.
    const distinct = new Set<string>();
    invalidRows.forEach((r) => r.reasons.forEach((x) => distinct.add(x)));
    distinct.forEach((r) => reasons.push(r));
    return failed(reasons);
  }

  if (transactions.length > config.maxPreviewTransactions) {
    reasons.push('statement_too_large_for_preview');
    return failed(reasons);
  }

  // --- Reconciliation (conditional) ---
  const recon = reconcile(transactions, input.balances ?? {}, config.reconciliation);
  if (recon.severity === 'hard') {
    reasons.push(...recon.reasons);
    return failed(reasons, recon.available);
  }

  // --- Per-row analysis: contamination + warning flags ---
  const brokenSet = new Set(recon.brokenRowIndexes);
  const perRowStatus: RowValidationStatus[] = transactions.map((t, i) => {
    const flags: string[] = [];
    if (looksContaminated(t.narration)) flags.push('possible_contamination');
    if (brokenSet.has(i)) flags.push('reconciliation_warning');
    return flags.length > 0 ? 'warning' : 'ok';
  });

  // --- Dedup marking (injected lookup) ---
  const duplicateStatuses = await markDuplicates(transactions, input.findExistingHashes);

  // --- Build preview rows + report ---
  const perRow: ValidationReport['perRow'] = {};
  const previewTransactions: PreviewTransaction[] = transactions.map((transaction, i) => {
    const rowId = rowIdFor(i);
    const flags: string[] = [];
    if (looksContaminated(transaction.narration)) flags.push('possible_contamination');
    if (brokenSet.has(i)) flags.push('reconciliation_warning');
    if (duplicateStatuses[i] === 'duplicate') flags.push('duplicate');
    const validationStatus = perRowStatus[i];
    perRow[rowId] = { validationStatus, flags };
    return {
      rowId,
      transaction,
      duplicateStatus: duplicateStatuses[i],
      validationStatus,
    };
  });

  const hasWarnings = recon.severity === 'warning' || perRowStatus.some((s) => s === 'warning');
  if (recon.severity === 'warning') reasons.push(...recon.reasons);
  if (perRowStatus.some((s) => s === 'warning')) reasons.push('row_level_warnings');

  const classification: ValidationClassification = hasWarnings ? 'warnings' : 'ok';

  const report: ValidationReport = {
    classification,
    reconciliationAvailable: recon.available,
    reasons,
    perRow,
  };

  return { classification, report, previewTransactions };
};

/** Build a `failed` result (no preview) with the given reasons. */
const failed = (reasons: string[], reconciliationAvailable = false): ValidateResult => ({
  classification: 'failed',
  report: { classification: 'failed', reconciliationAvailable, reasons, perRow: {} },
});

/**
 * Mark each transaction unique/duplicate using the injected lookup. Duplicates
 * are detected via the SAME dedup hash the persistence layer uses (Canonical →
 * ITransactionPayload → createTransactionHash), so preview marking matches the
 * eventual Hash_Dedup outcome.
 */
const markDuplicates = async (
  transactions: CanonicalTransaction[],
  lookup?: ExistingHashLookup
): Promise<DuplicateStatus[]> => {
  if (!lookup) return transactions.map(() => 'unique');
  const hashes = transactions.map((t) => createTransactionHash(toTransactionPayload(t)));
  const existing = await lookup(hashes);
  return hashes.map((h) => (existing.has(h) ? 'duplicate' : 'unique'));
};
