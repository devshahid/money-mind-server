/**
 * Bank Statement PDF Import — DCB parser golden test (Task 6).
 *
 * Runs the shared golden financial-integrity harness over the sanitized DCB
 * fixture (83 txns, closing 4,964.33), plus a DCB-specific check that
 * header/opening/footer lines are excluded. Expected values were cross-checked
 * INDEPENDENTLY of the parser (via balance deltas) when the fixture was built.
 */

import { dcbParser, parseDcb } from '../../banks/dcb/parser';
import type { ExtractedDocument } from '../types';
import { runGoldenSuite, GoldenFixture } from './goldenHarness';
import extractedDocument from '../../banks/dcb/__fixtures__/extracted-document.json';
import golden from '../../banks/dcb/__fixtures__/expected-transactions.json';

runGoldenSuite('DCB', dcbParser, extractedDocument as ExtractedDocument, golden as GoldenFixture);

describe('DCB — parser-specific exclusions', () => {
  const rows = parseDcb(extractedDocument as ExtractedDocument);

  it('excludes header / opening-balance / footer lines', () => {
    for (const r of rows) {
      expect(r.narration).not.toMatch(/STATEMENT OF ACCOUNT/i);
      expect(r.narration).not.toMatch(/END OF STATEMENT/i);
      expect(r.narration).not.toMatch(/^Opening Balance/i);
    }
  });
});
