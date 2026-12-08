/**
 * Bank Statement PDF Import — reconciliation (Task 8, Requirement 12.5–12.6).
 *
 * CONDITIONAL reconciliation:
 *  - When enough balance information exists (per-row running balances and/or
 *    opening+closing), verify the arithmetic and report discrepancies.
 *  - When it does NOT, set `reconciliationAvailable = false` and DO NOT fail the
 *    import for lack of reconciliation — structural checks carry the load.
 *
 * Severity (Requirement 12.4, 12.6):
 *  - A single large / systemic break is a HARD failure.
 *  - An isolated, minor discrepancy within tolerance is a WARNING.
 *
 * Pure module — no I/O.
 */

import type { CanonicalTransaction } from '../types/canonical-transaction';

/** Rounding tolerance (currency units) for treating two balances as equal. */
export const DEFAULT_RECON_TOLERANCE = 0.01;

/**
 * Above this many rounding-tolerance breaks (or a single break far larger than
 * tolerance), the mismatch is considered SYSTEMIC → hard failure rather than an
 * isolated warning. Implementation-time configuration.
 */
export interface ReconciliationConfig {
  tolerance: number;
  /** A per-row break larger than this multiple of tolerance is "large". */
  largeBreakMultiple: number;
  /** More than this many isolated breaks is treated as systemic. */
  maxIsolatedBreaks: number;
}

export const DEFAULT_RECONCILIATION_CONFIG: ReconciliationConfig = {
  tolerance: DEFAULT_RECON_TOLERANCE,
  largeBreakMultiple: 100, // > 1.00 currency unit on a 0.01 tolerance
  maxIsolatedBreaks: 1,
};

export type ReconciliationSeverity = 'none' | 'warning' | 'hard';

export interface ReconciliationResult {
  /** Whether reconciliation could be attempted at all. */
  available: boolean;
  /** Severity of any discrepancy found. */
  severity: ReconciliationSeverity;
  /** User-safe, non-sensitive reasons. */
  reasons: string[];
  /** rowIndex → true for rows whose running-balance step did not reconcile. */
  brokenRowIndexes: number[];
}

/** Opening/closing balances, when the statement metadata exposes them. */
export interface BalanceContext {
  openingBalance?: number;
  closingBalance?: number;
}

const signed = (t: CanonicalTransaction): number =>
  t.direction === 'debit' ? -t.amount : t.amount;

/**
 * Reconcile canonical transactions against available balance information.
 */
export const reconcile = (
  transactions: CanonicalTransaction[],
  balances: BalanceContext = {},
  config: ReconciliationConfig = DEFAULT_RECONCILIATION_CONFIG
): ReconciliationResult => {
  const { tolerance, largeBreakMultiple, maxIsolatedBreaks } = config;
  const hasRunningBalances =
    transactions.length > 0 && transactions.every((t) => typeof t.runningBalance === 'number');
  const hasOpenClose =
    typeof balances.openingBalance === 'number' && typeof balances.closingBalance === 'number';

  // Not enough info to reconcile → not available; do not fail for this.
  if (!hasRunningBalances && !hasOpenClose) {
    return { available: false, severity: 'none', reasons: [], brokenRowIndexes: [] };
  }

  const reasons: string[] = [];
  const brokenRowIndexes: number[] = [];
  let hasLargeBreak = false;

  // Per-row step check: previousBalance ± amount ≈ currentBalance.
  if (hasRunningBalances) {
    // Seed "previous" from openingBalance if we have it; otherwise derive it from
    // the first row (first row's step is then unverifiable and skipped).
    let prev: number | undefined = hasOpenClose ? balances.openingBalance : undefined;
    transactions.forEach((t, i) => {
      const current = t.runningBalance as number;
      if (prev !== undefined) {
        const expected = prev + signed(t);
        const diff = Math.abs(expected - current);
        if (diff > tolerance) {
          brokenRowIndexes.push(i);
          if (diff > tolerance * largeBreakMultiple) hasLargeBreak = true;
        }
      }
      prev = current;
    });
  }

  // Whole-statement identity: opening + Σcredits − Σdebits ≈ closing.
  //
  // AUTHORITY: the per-row running-balance chain is the trustworthy source. The
  // statement-level opening/closing are scraped from header text and can be
  // mis-read (e.g. a multi-column "Opening Balance ... Closing Balance" header
  // where the closing value is not adjacent to its label). Therefore:
  //  - When running balances are available AND fully reconcile, a mismatch with
  //    the scraped statement totals is at most a WARNING (never a hard fail) —
  //    we trust the internally-consistent chain over a header regex.
  //  - When running balances are NOT available, the statement-totals identity is
  //    the only check we have, so a mismatch is a hard failure as before.
  let statementTotalsMismatch = false;
  if (hasOpenClose) {
    const net = transactions.reduce((s, t) => s + signed(t), 0);
    const derivedClosing = (balances.openingBalance as number) + net;
    const diff = Math.abs(derivedClosing - (balances.closingBalance as number));
    if (diff > tolerance) {
      statementTotalsMismatch = true;
      reasons.push('statement_totals_do_not_reconcile');
      // Only escalate to a large/hard break when we have no per-row chain to
      // trust instead.
      if (!hasRunningBalances && diff > tolerance * largeBreakMultiple) hasLargeBreak = true;
    }
  }

  const breakCount = brokenRowIndexes.length;
  // A statement-totals mismatch is hard ONLY when there is no reconciling
  // per-row chain to fall back on.
  const statementTotalsHardFail =
    statementTotalsMismatch && !(hasRunningBalances && breakCount === 0);

  // Decide severity.
  let severity: ReconciliationSeverity = 'none';
  if (hasLargeBreak || breakCount > maxIsolatedBreaks || statementTotalsHardFail) {
    severity = 'hard';
  } else if (breakCount > 0 || statementTotalsMismatch) {
    severity = 'warning';
  }

  if (breakCount > 0) {
    reasons.push(
      severity === 'hard'
        ? 'systemic_running_balance_mismatch'
        : 'isolated_running_balance_discrepancy'
    );
  }

  return { available: true, severity, reasons, brokenRowIndexes };
};
