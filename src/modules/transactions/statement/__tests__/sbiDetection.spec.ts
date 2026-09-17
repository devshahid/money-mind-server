/**
 * Bank Statement PDF Import — SBI detection-only test (Task 10d).
 *
 * SBI is registered for DETECTION + DECRYPTION but has NO transaction parser yet
 * (Requirement 12): the only available SBI PDF is a profile/summary export, not
 * a transaction ledger. This test asserts:
 *   - the SBI definition is detected from real SBI signals (IFSC SBIN + domain),
 *   - no parser is registered for SBI, and
 *   - the pipeline therefore routes a detected SBI document to `unsupported_bank`
 *     (never fabricating transactions).
 */

import { Types } from 'mongoose';
import { detectBank } from '../detector/bankDetector';
import { getBankParser, isBankRegistered } from '../../banks/registry';
import { StatementIngestionService } from '../statement.service';
import type { ExtractedDocument } from '../types';

/** A minimal SBI-shaped header (profile export), non-PII. */
const sbiDoc: ExtractedDocument = {
  pages: [
    {
      pageNumber: 1,
      lines: [
        { y: 800, text: 'Welcome to State Bank of India', cells: [] },
        { y: 788, text: 'IFSC Code SBIN0017732', cells: [] },
        { y: 776, text: 'Branch Email sbi.17732@sbi.co.in', cells: [] },
        { y: 764, text: 'MY ACCOUNTS SAVING ACCOUNT INR', cells: [] },
      ],
    },
  ],
  totalTextItems: 4,
  isLikelyScanned: false,
};

describe('Task 10d — SBI detection + decryption only (no parser)', () => {
  it('detects the document as SBI', () => {
    const result = detectBank(sbiDoc);
    expect(result.outcome).toBe('selected');
    if (result.outcome === 'selected') {
      expect(result.bankId).toBe('sbi');
    }
  });

  it('registers SBI (for detection) but with no parser', () => {
    expect(isBankRegistered('sbi')).toBe(true);
    expect(getBankParser('sbi')).toBeUndefined();
  });

  it('routes a detected SBI document to unsupported_bank (never fabricates)', async () => {
    const service = new StatementIngestionService(new Types.ObjectId());
    const result = await service.buildPreviewFromDocument(sbiDoc, 1000);
    expect(result.status).toBe('unsupported_bank');
  });
});
