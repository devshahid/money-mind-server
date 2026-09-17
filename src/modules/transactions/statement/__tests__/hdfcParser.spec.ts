/**
 * Bank Statement PDF Import — HDFC golden test (Task 10b).
 *
 * Runs the shared golden financial-integrity harness over the real (sanitized)
 * HDFC fixture (170 rows, opening 98,288.39, closing 9,544.01), exercising
 * multi-line narration and the Chq./Ref.No. + Value Dt columns.
 */

import { hdfcParser } from '../../banks/hdfc/parser';
import type { ExtractedDocument } from '../types';
import { runGoldenSuite, GoldenFixture } from './goldenHarness';
import extractedDocument from '../../banks/hdfc/__fixtures__/extracted-document.json';
import golden from '../../banks/hdfc/__fixtures__/expected-transactions.json';

runGoldenSuite('HDFC', hdfcParser, extractedDocument as ExtractedDocument, golden as GoldenFixture);
