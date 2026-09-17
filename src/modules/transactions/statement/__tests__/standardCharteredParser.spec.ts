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
});
