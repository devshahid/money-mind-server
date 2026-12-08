/**
 * Bank Statement PDF Import — Task 8 validator + reconciliation tests.
 *
 * Covers Requirement 12: hard-fail vs warning classification, conditional
 * reconciliation (available/unavailable, isolated vs systemic), contamination
 * flagging, dedup marking via an injected lookup, the preview size cap, and the
 * invariant that a `failed` classification yields NO preview (Req 12.9).
 */

import {
  validateTransactions,
  DEFAULT_VALIDATOR_CONFIG,
  ExistingHashLookup,
} from '../validator/validateTransactions';
import { reconcile } from '../validator/reconciliation';
import type { CanonicalTransaction } from '../types';

const txn = (over: Partial<CanonicalTransaction>): CanonicalTransaction => ({
  transactionDate: new Date('2025-06-18T00:00:00.000Z'),
  narration: 'UPI payment',
  amount: 100,
  direction: 'debit',
  ...over,
});

/** A clean chain: opening 1000, then -100 (=900), +50 (=950). */
const cleanChain = (): CanonicalTransaction[] => [
  txn({ direction: 'debit', amount: 100, runningBalance: 900, narration: 'UPI a' }),
  txn({ direction: 'credit', amount: 50, runningBalance: 950, narration: 'UPI b' }),
];

describe('Task 8 — reconciliation', () => {
  it('is unavailable when there are no balances at all', () => {
    const r = reconcile([txn({ narration: 'x' })], {});
    expect(r.available).toBe(false);
    expect(r.severity).toBe('none');
  });

  it('reconciles a clean running-balance chain with opening balance', () => {
    const r = reconcile(cleanChain(), { openingBalance: 1000, closingBalance: 950 });
    expect(r.available).toBe(true);
    expect(r.severity).toBe('none');
    expect(r.brokenRowIndexes).toHaveLength(0);
  });

  it('flags a single isolated small break as a warning', () => {
    const rows = cleanChain();
    rows[1].runningBalance = 950.5; // 0.50 off — small, isolated
    const r = reconcile(rows, { openingBalance: 1000 });
    expect(r.available).toBe(true);
    expect(r.severity).toBe('warning');
    expect(r.brokenRowIndexes).toContain(1);
  });

  it('treats a large break as a hard failure', () => {
    const rows = cleanChain();
    rows[1].runningBalance = 5000; // way off
    const r = reconcile(rows, { openingBalance: 1000 });
    expect(r.severity).toBe('hard');
  });

  it('treats a statement-totals mismatch as a WARNING when the per-row chain reconciles', () => {
    // The scraped opening/closing disagree with the chain, but the per-row
    // running balances are internally consistent — the chain is authoritative,
    // so this is a warning, not a hard fail (guards against a mis-scraped header
    // balance, e.g. IDFC's multi-column "Opening ... Closing Balance" header).
    const r = reconcile(cleanChain(), { openingBalance: 1000, closingBalance: 9999 });
    expect(r.available).toBe(true);
    expect(r.severity).toBe('warning');
    expect(r.reasons).toContain('statement_totals_do_not_reconcile');
  });

  it('hard-fails on a statement-totals mismatch when there are NO running balances to trust', () => {
    // No per-row running balances → the opening/closing identity is the only
    // check, so a mismatch is a hard failure.
    const noBalances = [
      txn({ direction: 'debit', amount: 100, narration: 'a' }),
      txn({ direction: 'credit', amount: 50, narration: 'b' }),
    ];
    const r = reconcile(noBalances, { openingBalance: 1000, closingBalance: 9999 });
    expect(r.severity).toBe('hard');
    expect(r.reasons).toContain('statement_totals_do_not_reconcile');
  });
});

describe('Task 8 — validateTransactions', () => {
  it('classifies a clean batch as ok with a full preview', async () => {
    const res = await validateTransactions({
      transactions: cleanChain(),
      invalidRows: [],
      balances: { openingBalance: 1000, closingBalance: 950 },
    });
    expect(res.classification).toBe('ok');
    expect(res.report.reconciliationAvailable).toBe(true);
    expect(res.previewTransactions).toHaveLength(2);
    expect(res.previewTransactions?.[0].rowId).toBe('r0');
    expect(res.previewTransactions?.every((p) => p.validationStatus === 'ok')).toBe(true);
  });

  it('marks reconciliation as unavailable but still ok when no balances exist', async () => {
    const res = await validateTransactions({
      transactions: [txn({ narration: 'UPI x' }), txn({ narration: 'UPI y', direction: 'credit' })],
      invalidRows: [],
    });
    expect(res.classification).toBe('ok');
    expect(res.report.reconciliationAvailable).toBe(false);
    expect(res.previewTransactions).toHaveLength(2);
  });

  it('hard-fails (no preview) when there are no transactions', async () => {
    const res = await validateTransactions({ transactions: [], invalidRows: [] });
    expect(res.classification).toBe('failed');
    expect(res.previewTransactions).toBeUndefined();
    expect(res.report.reasons).toContain('no_transactions_found');
  });

  it('hard-fails (no preview) when normalization produced invalid rows', async () => {
    const res = await validateTransactions({
      transactions: cleanChain(),
      invalidRows: [{ index: 3, reasons: ['invalid_or_missing_date'] }],
    });
    expect(res.classification).toBe('failed');
    expect(res.previewTransactions).toBeUndefined();
    expect(res.report.reasons).toContain('unparseable_rows_present');
    expect(res.report.reasons).toContain('invalid_or_missing_date');
  });

  it('hard-fails when the batch exceeds the preview size cap', async () => {
    const many = Array.from({ length: 6 }, (_, i) => txn({ narration: `UPI ${i}` }));
    const res = await validateTransactions({
      transactions: many,
      invalidRows: [],
      config: { ...DEFAULT_VALIDATOR_CONFIG, maxPreviewTransactions: 5 },
    });
    expect(res.classification).toBe('failed');
    expect(res.report.reasons).toContain('statement_too_large_for_preview');
  });

  it('hard-fails on a systemic reconciliation break', async () => {
    const rows = cleanChain();
    rows[1].runningBalance = 99999;
    const res = await validateTransactions({
      transactions: rows,
      invalidRows: [],
      balances: { openingBalance: 1000 },
    });
    expect(res.classification).toBe('failed');
    expect(res.previewTransactions).toBeUndefined();
  });

  it('classifies as warnings (importable) on suspected contamination', async () => {
    const res = await validateTransactions({
      transactions: [
        txn({ narration: 'UPI clean', runningBalance: 900 }),
        txn({
          narration: 'STATEMENT OF ACCOUNT DCB BANK',
          direction: 'credit',
          amount: 0.01,
          runningBalance: 900.01,
        }),
      ],
      invalidRows: [],
      balances: { openingBalance: 1000 },
    });
    expect(res.classification).toBe('warnings');
    const contaminated = res.previewTransactions?.find((p) => p.rowId === 'r1');
    expect(contaminated?.validationStatus).toBe('warning');
    expect(res.report.perRow.r1.flags).toContain('possible_contamination');
  });

  it('marks duplicates via the injected lookup using the shared dedup hash', async () => {
    const transactions = cleanChain();
    // Precompute what the first row hashes to, and have the lookup report it existing.
    const { createTransactionHash } = await import('../../utils/hashMap');
    const { toTransactionPayload } = await import('../normalizer/toPayload');
    const firstHash = createTransactionHash(toTransactionPayload(transactions[0]));
    const lookup: ExistingHashLookup = async (hashes) =>
      new Set(hashes.filter((h) => h === firstHash));

    const res = await validateTransactions({
      transactions,
      invalidRows: [],
      balances: { openingBalance: 1000, closingBalance: 950 },
      findExistingHashes: lookup,
    });
    expect(res.classification).toBe('ok'); // duplicates are not warnings
    expect(res.previewTransactions?.[0].duplicateStatus).toBe('duplicate');
    expect(res.previewTransactions?.[1].duplicateStatus).toBe('unique');
    expect(res.report.perRow.r0.flags).toContain('duplicate');
  });

  it('defaults every row to unique when no dedup lookup is provided', async () => {
    const res = await validateTransactions({
      transactions: cleanChain(),
      invalidRows: [],
      balances: { openingBalance: 1000, closingBalance: 950 },
    });
    expect(res.previewTransactions?.every((p) => p.duplicateStatus === 'unique')).toBe(true);
  });
});
