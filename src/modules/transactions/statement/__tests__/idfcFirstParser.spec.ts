/**
 * Bank Statement PDF Import — IDFC FIRST golden test (Task 10a).
 *
 * Runs the shared golden financial-integrity harness over the real (sanitized)
 * IDFC FIRST fixture — the first 10 pages of a 73-page statement (116 rows),
 * enough to exercise multi-page continuity and multi-line Particulars merging
 * without committing the full 1.4 MB document.
 */

import { idfcFirstParser } from '../../banks/idfc_first/parser';
import type { ExtractedDocument } from '../types';
import { runGoldenSuite, GoldenFixture } from './goldenHarness';
import extractedDocument from '../../banks/idfc_first/__fixtures__/extracted-document.json';
import golden from '../../banks/idfc_first/__fixtures__/expected-transactions.json';

runGoldenSuite(
  'IDFC FIRST',
  idfcFirstParser,
  extractedDocument as ExtractedDocument,
  golden as GoldenFixture
);
