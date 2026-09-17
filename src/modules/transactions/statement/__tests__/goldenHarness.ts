/**
 * Bank Statement PDF Import — shared golden financial-integrity harness (Task 10).
 *
 * Every bank's parser is verified the SAME way: run it over the bank's sanitized
 * ExtractedDocument fixture and assert financial integrity (count, per-row
 * date/direction/amount/balance, Σdebits/Σcredits, and the reconciliation
 * identity opening + credits − debits ≈ closing). Expected values come from the
 * committed `expected-transactions.json`, which was cross-checked INDEPENDENTLY
 * of the parser (via balance deltas) when generated — so a parser regression is
 * caught, not rubber-stamped.
 */

import type { ExtractedDocument } from '../types';
import type { RawTransactionRow, BankParser } from '../../banks/types';

const CENTS = 0.01;

export interface GoldenExpectedRow {
  date: string;
  valueDate?: string;
  narration: string;
  amount: number;
  direction: 'debit' | 'credit';
  balance: number;
  sourcePage: number;
}

export interface GoldenFixture {
  meta: { bankId: string; source: string };
  aggregates: {
    count: number;
    openingBalance: number;
    closingBalance: number;
    sumDebits: number;
    sumCredits: number;
  };
  transactions: GoldenExpectedRow[];
}

const amountOf = (r: RawTransactionRow): number => Number(r.debit ?? r.credit ?? '0');
const directionOf = (r: RawTransactionRow): 'debit' | 'credit' => (r.debit ? 'debit' : 'credit');

/**
 * Register a full golden-integrity test suite for one bank.
 */
export const runGoldenSuite = (
  bankLabel: string,
  parser: BankParser,
  extractedDocument: ExtractedDocument,
  golden: GoldenFixture
): void => {
  describe(`Golden — ${bankLabel}`, () => {
    const rows = parser.parse(extractedDocument);

    it('parses exactly the expected number of transactions', () => {
      expect(rows).toHaveLength(golden.aggregates.count);
    });

    it('matches every row: date, direction, amount, running balance', () => {
      golden.transactions.forEach((exp, i) => {
        const row = rows[i];
        expect(row.date).toBe(exp.date);
        expect(directionOf(row)).toBe(exp.direction);
        expect(amountOf(row)).toBeCloseTo(exp.amount, 2);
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

    it('satisfies opening + credits - debits ≈ closing', () => {
      const debits = rows.filter((r) => r.debit).reduce((s, r) => s + Number(r.debit), 0);
      const credits = rows.filter((r) => r.credit).reduce((s, r) => s + Number(r.credit), 0);
      const derived = golden.aggregates.openingBalance + credits - debits;
      expect(Math.abs(derived - golden.aggregates.closingBalance)).toBeLessThanOrEqual(CENTS);
    });

    it('per-row running balance is internally consistent (previous ± amount = current)', () => {
      let prev = golden.aggregates.openingBalance;
      for (const r of rows) {
        const signed = directionOf(r) === 'debit' ? -amountOf(r) : amountOf(r);
        expect(Math.abs(Number(r.balance) - (prev + signed))).toBeLessThanOrEqual(CENTS);
        prev = Number(r.balance);
      }
    });
  });
};
