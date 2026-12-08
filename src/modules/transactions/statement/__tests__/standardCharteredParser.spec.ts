/**
 * Bank Statement PDF Import — Standard Chartered golden test (Task 10c).
 *
 * Runs the shared golden harness over the real (sanitized) SC fixture (115 rows,
 * opening 264,316.00, closing 109,027.58), exercising `Mmm DD` year inference,
 * blank-primary-date same-day rows, multi-line descriptions, and per-page
 * "Balance Brought Forward" / "Total" exclusion. Plus SC-specific checks that
 * dates resolve to a full year and same-day rows stay distinct.
 */

import {
  standardCharteredParser,
  parseStandardChartered,
} from '../../banks/standard_chartered/parser';
import type { ExtractedDocument } from '../types';
import { runGoldenSuite, GoldenFixture } from './goldenHarness';
import { normalizeRows } from '../normalizer/toCanonical';
import { reconcile } from '../validator/reconciliation';
import extractedDocument from '../../banks/standard_chartered/__fixtures__/extracted-document.json';
import golden from '../../banks/standard_chartered/__fixtures__/expected-transactions.json';

runGoldenSuite(
  'Standard Chartered',
  standardCharteredParser,
  extractedDocument as ExtractedDocument,
  golden as GoldenFixture
);

describe('Standard Chartered — SC-specific', () => {
  const rows = parseStandardChartered(extractedDocument as ExtractedDocument);

  it('resolves every Mmm DD date to a full DD-Mmm-YYYY with an inferred year', () => {
    for (const r of rows) {
      expect(r.date).toMatch(/^\d{2}-[A-Z][a-z]{2}-\d{4}$/);
    }
  });

  it('excludes "Balance Brought Forward" and "Total" lines', () => {
    for (const r of rows) {
      expect(r.narration).not.toMatch(/Balance Brought Forward/i);
      expect(r.narration).not.toMatch(/^Total\b/i);
    }
  });

  it('keeps same-day (blank-primary-date) rows as distinct transactions', () => {
    // The fixture has consecutive rows sharing a transaction date (SC blanks the
    // repeated primary date); they must be separate rows, not merged.
    const feb = rows.filter((r) => r.date === '01-Feb-2026' || r.date === '02-Feb-2026');
    expect(feb.length).toBeGreaterThan(1);
  });

  it('preserves negative running balances and reconciles across zero', () => {
    const cell = (text: string, x: number) => ({ text, x, y: 0, width: 20, height: 10 });
    const line = (date: string, amount: string, amountX: number, balance: string) => {
      const cells = [
        cell(date, 39),
        cell('Example transaction', 119),
        cell(amount, amountX),
        cell(balance, 540),
      ];
      return { y: 0, text: cells.map((c) => c.text).join(' '), cells };
    };
    const document: ExtractedDocument = {
      pages: [
        {
          pageNumber: 1,
          lines: [
            { y: 0, text: '01 Feb 2026 To 02 Jun 2026', cells: [] },
            line('Feb 01', '10.00', 480, '100.00'),
            line('Feb 02', '1,300.00', 480, '-1,200.00'),
            line('Feb 03', '1,250.00', 410, '50.00'),
          ],
        },
      ],
      totalTextItems: 12,
      isLikelyScanned: false,
    };

    const rows = parseStandardChartered(document);
    expect(rows).toHaveLength(3);
    expect(rows[1].balance).toBe('-1200.00');
    const { transactions, invalidRows } = normalizeRows(rows);
    expect(invalidRows).toHaveLength(0);
    expect(transactions[1].runningBalance).toBe(-1200);
    expect(reconcile(transactions)).toMatchObject({ available: true, severity: 'none' });
  });
});
