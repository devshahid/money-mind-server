/**
 * Bank Statement PDF Import — Task 5 detector + registry tests.
 *
 * Verifies the Bank_Detector (the sole selector):
 *   - detects DCB from real-shaped header/IFSC/column signals,
 *   - returns `unsupported_bank` for an unrelated document,
 *   - returns `ambiguous_bank` when two candidates score close together,
 *   - and that a bank hint only breaks a genuine tie (never overrides a winner).
 *
 * Uses small ExtractedDocument fixtures built to mirror the spike's DCB output
 * (no real PDF, no financial data committed).
 */

import type { ExtractedDocument, ExtractedLine } from '../types/extracted-document';
import type { BankDefinition } from '../../banks/types';
import { dcbDefinition } from '../../banks/dcb/definition';
import { getBankDefinitions } from '../../banks/registry';
import {
  detectBank,
  rankCandidates,
  DEFAULT_DETECTOR_CONFIG,
  BankDetectorConfig,
} from '../detector/bankDetector';

/** Build a one-page ExtractedDocument from plain header lines (cells unused by the detector). */
const docFromLines = (lines: string[]): ExtractedDocument => {
  const extractedLines: ExtractedLine[] = lines.map((text, i) => ({
    y: 1000 - i * 12,
    text,
    cells: [],
  }));
  return {
    pages: [{ pageNumber: 1, lines: extractedLines }],
    totalTextItems: lines.length,
    isLikelyScanned: false,
  };
};

/** A DCB header page mirroring the real spike output. */
const dcbDoc = docFromLines([
  'STATEMENT OF ACCOUNT DCB BANK',
  'Branch : RAIPUR Customer ID : 104913880',
  'IFSC : DCBL0000212 Customer Name : SHAHID QURESHI',
  'ACCOUNT DETAILS',
  'Date* Transaction Details Cheque Withdrawals Deposits Balance',
  'Opening Balance 0.00',
]);

describe('Task 5 — Bank_Detector', () => {
  describe('DCB detection from signals', () => {
    it('selects DCB with high confidence', () => {
      const result = detectBank(dcbDoc);
      expect(result.outcome).toBe('selected');
      if (result.outcome === 'selected') {
        expect(result.bankId).toBe('dcb');
        expect(result.confidence).toBeGreaterThanOrEqual(0.9);
      }
    });

    it('scores DCB from the IFSC prefix alone even without the column header', () => {
      const doc = docFromLines(['Some Bank', 'IFSC : DCBL0000212', 'random line']);
      const [top] = rankCandidates(doc, [dcbDefinition]);
      // IFSC prefix weight (0.5) + one title keyword coverage; comfortably > 0.
      expect(top.bankId).toBe('dcb');
      expect(top.confidence).toBeGreaterThan(0);
    });
  });

  describe('unsupported bank', () => {
    it('returns unsupported_bank for an unrelated document', () => {
      const doc = docFromLines([
        'MONTHLY SUBSCRIPTION INVOICE',
        'Thank you for your purchase',
        'Total due: 499.00',
      ]);
      const result = detectBank(doc);
      expect(result.outcome).toBe('unsupported_bank');
    });

    it('returns unsupported_bank for an empty/scanned document', () => {
      const doc: ExtractedDocument = {
        pages: [{ pageNumber: 1, lines: [] }],
        totalTextItems: 0,
        isLikelyScanned: true,
      };
      const result = detectBank(doc);
      expect(result.outcome).toBe('unsupported_bank');
    });
  });

  describe('ambiguous bank', () => {
    // A synthetic near-clone of DCB's signals to force two close scores.
    const lookalike: BankDefinition = {
      bankId: 'hdfc',
      displayName: 'Look-alike Bank',
      detectionSignals: {
        titleKeywords: ['statement of account', 'dcb bank'],
        columnHeaderKeywords: ['transaction details', 'withdrawals', 'deposits', 'balance'],
      },
    };

    it('flags ambiguity when two candidates are within the margin', () => {
      // Document WITHOUT an IFSC so neither candidate gets the 0.5 IFSC weight;
      // both then match title+column keywords and tie.
      const doc = docFromLines([
        'STATEMENT OF ACCOUNT DCB BANK',
        'Date* Transaction Details Cheque Withdrawals Deposits Balance',
      ]);
      const result = detectBank(doc, DEFAULT_DETECTOR_CONFIG, [dcbDefinition, lookalike]);
      expect(result.outcome).toBe('ambiguous_bank');
    });

    it('a bank hint breaks a genuine tie among the tied leaders', () => {
      const doc = docFromLines([
        'STATEMENT OF ACCOUNT DCB BANK',
        'Date* Transaction Details Cheque Withdrawals Deposits Balance',
      ]);
      const config: BankDetectorConfig = { ...DEFAULT_DETECTOR_CONFIG, bankHint: 'dcb' };
      const result = detectBank(doc, config, [dcbDefinition, lookalike]);
      expect(result.outcome).toBe('selected');
      if (result.outcome === 'selected') {
        expect(result.bankId).toBe('dcb');
      }
    });

    it('does not let a hint override a clear IFSC-backed winner', () => {
      // dcbDoc has the DCBL IFSC → DCB is a clear winner; a bogus hint must not flip it.
      const config: BankDetectorConfig = { ...DEFAULT_DETECTOR_CONFIG, bankHint: 'hdfc' };
      const result = detectBank(dcbDoc, config, [dcbDefinition, lookalike]);
      expect(result.outcome).toBe('selected');
      if (result.outcome === 'selected') {
        expect(result.bankId).toBe('dcb');
      }
    });
  });

  describe('registry wiring', () => {
    it('exposes DCB as a registered definition', () => {
      const ids = getBankDefinitions().map((d) => d.bankId);
      expect(ids).toContain('dcb');
    });
  });
});
