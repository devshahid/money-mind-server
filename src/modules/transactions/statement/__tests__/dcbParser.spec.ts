/**
 * Bank Statement PDF Import — DCB parser golden test (Task 6).
 *
 * Runs the DCB parser over a sanitized ExtractedDocument fixture (derived from a
 * real DCB statement; personal identifiers removed, financial values preserved)
 * and asserts FINANCIAL INTEGRITY — not just JSON shape:
 *   - exact transaction count,
 *   - per-row date / direction / amount / balance,
 *   - Σdebits, Σcredits,
 *   - the reconciliation identity openingBalance + Σcredits − Σdebits ≈ closing.
 *
 * The expected values live in expected-transactions.json and were cross-checked
 * INDEPENDENTLY of the parser (via balance deltas), so this test would catch a
 * parser regression rather than rubber-stamping the parser's own output.
 */

import { parseDcb } from '../../banks/dcb/parser';
import type { ExtractedDocument } from '../types';
import extractedDocument from '../../banks/dcb/__fixtures__/extracted-document.json';
import golden from '../../banks/dcb/__fixtures__/expected-transactions.json';

const CENTS_TOLERANCE = 0.01;

const toAmount = (row: { debit?: string; credit?: string }): number =>
  Number(row.debit ?? row.credit ?? '0');

const directionOf = (row: { debit?: string; credit?: string }): 'debit' | 'credit' =>
  row.debit ? 'debit' : 'credit';

describe('Task 6 — DCB parser (golden financial-integrity)', () => {
  const rows = parseDcb(extractedDocument as ExtractedDocument);

  it('parses exactly the expected number of transactions', () => {
    expect(rows).toHaveLength(golden.aggregates.count);
  });

  it('excludes header / opening-balance / footer lines', () => {
    // No parsed row should carry a marker line's text as narration.
    for (const r of rows) {
      expect(r.narration).not.toMatch(/STATEMENT OF ACCOUNT/i);
      expect(r.narration).not.toMatch(/END OF STATEMENT/i);
      expect(r.narration).not.toMatch(/^Opening Balance/i);
    }
  });

  it('matches every row: date, direction, amount, running balance', () => {
    expect(rows).toHaveLength(golden.transactions.length);
    golden.transactions.forEach((exp, i) => {
      const row = rows[i];
      expect(row.date).toBe(exp.date);
      expect(directionOf(row)).toBe(exp.direction);
      expect(toAmount(row)).toBeCloseTo(exp.amount, 2);
      expect(Number(row.balance)).toBeCloseTo(exp.balance, 2);
      expect(row.sourcePage).toBe(exp.sourcePage);
    });
  });

  it('reproduces the statement financial aggregates', () => {
    const debits = rows.filter((r) => r.debit).reduce((s, r) => s + Number(r.debit), 0);
    const credits = rows.filter((r) => r.credit).reduce((s, r) => s + Number(r.credit), 0);
    expect(debits).toBeCloseTo(golden.aggregates.sumDebits, 2);
    expect(credits).toBeCloseTo(golden.aggregates.sumCredits, 2);
  });

  it('satisfies the reconciliation identity opening + credits - debits ≈ closing', () => {
    const debits = rows.filter((r) => r.debit).reduce((s, r) => s + Number(r.debit), 0);
    const credits = rows.filter((r) => r.credit).reduce((s, r) => s + Number(r.credit), 0);
    const derivedClosing = golden.aggregates.openingBalance + credits - debits;
    expect(Math.abs(derivedClosing - golden.aggregates.closingBalance)).toBeLessThanOrEqual(
      CENTS_TOLERANCE
    );
  });

  it('per-row running balance is internally consistent with amount + direction', () => {
    // Independent structural check: each balance = previous ± amount.
    let prev = golden.aggregates.openingBalance;
    for (const r of rows) {
      const amt = toAmount(r);
      const signed = directionOf(r) === 'debit' ? -amt : amt;
      const expectedBalance = prev + signed;
      expect(Math.abs(Number(r.balance) - expectedBalance)).toBeLessThanOrEqual(CENTS_TOLERANCE);
      prev = Number(r.balance);
    }
  });
});
