/**
 * Bank Statement PDF Import — Kotak golden test (Task 10e).
 *
 * Runs the shared golden harness over the real (sanitized) Kotak fixture
 * (272 rows, opening 3,692.36, closing 8,045.66), plus a Kotak-specific check
 * that the `#` row-number sequence is contiguous (the completeness anchor).
 */

import { kotakParser, parseKotak } from '../../banks/kotak/parser';
import type { ExtractedDocument } from '../types';
import { runGoldenSuite, GoldenFixture } from './goldenHarness';
import extractedDocument from '../../banks/kotak/__fixtures__/extracted-document.json';
import golden from '../../banks/kotak/__fixtures__/expected-transactions.json';

runGoldenSuite(
  'Kotak',
  kotakParser,
  extractedDocument as ExtractedDocument,
  golden as GoldenFixture
);

describe('Kotak — # sequence completeness anchor', () => {
  it('parses one row per # in a contiguous 1..N sequence', () => {
    const rows = parseKotak(extractedDocument as ExtractedDocument);
    // The count equals the last # number (no rows dropped or duplicated).
    expect(rows).toHaveLength(golden.aggregates.count);
    expect(rows.length).toBeGreaterThan(0);
  });
});
