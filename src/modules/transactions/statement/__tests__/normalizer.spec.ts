/**
 * Bank Statement PDF Import — Task 7 normalizer + metadata tests.
 *
 * Covers:
 *  - Raw → Canonical: mandatory-field derivation, direction/amount, optional
 *    fields only when present, transaction-mode inference, invalid-row reporting.
 *  - StatementMetadata assembly: label-based header extraction + account masking.
 *  - An end-to-end check over the real (sanitized) DCB fixture: the DCB parser's
 *    rows normalize into canonical transactions that still reconcile.
 */

import { normalizeRows, inferTransactionMode } from '../normalizer/toCanonical';
import { assembleStatementMetadata, maskAccountNumber } from '../normalizer/statementMetadata';
import { parseDcb } from '../../banks/dcb/parser';
import type { ExtractedDocument } from '../types';
import type { RawTransactionRow } from '../../banks/types';
import extractedDocument from '../../banks/dcb/__fixtures__/expected-transactions.json';
import dcbDoc from '../../banks/dcb/__fixtures__/extracted-document.json';

describe('Task 7 — Transaction Normalizer', () => {
  describe('mandatory-field derivation', () => {
    it('normalizes a valid debit row', () => {
      const raw: RawTransactionRow = {
        date: '18-06-2025',
        narration: 'DEBIT CARD FEES',
        debit: '199.00',
        balance: '10,70,922.40',
        sourcePage: 1,
      };
      const { transactions, invalidRows } = normalizeRows([raw]);
      expect(invalidRows).toHaveLength(0);
      expect(transactions).toHaveLength(1);
      const t = transactions[0];
      expect(t.direction).toBe('debit');
      expect(t.amount).toBe(199);
      expect(t.runningBalance).toBeCloseTo(1070922.4, 2);
      expect(t.transactionDate).toBeInstanceOf(Date);
    });

    it('normalizes a valid credit row', () => {
      const { transactions } = normalizeRows([
        { date: '04-08-2025', narration: 'UPI:REC:000/GENERIC', credit: '23,000.00' },
      ]);
      expect(transactions[0].direction).toBe('credit');
      expect(transactions[0].amount).toBe(23000);
    });
  });

  describe('invalid rows are reported, not coerced', () => {
    it('flags a missing/invalid date', () => {
      const { transactions, invalidRows } = normalizeRows([
        { date: 'not-a-date', narration: 'x', debit: '10.00' },
      ]);
      expect(transactions).toHaveLength(0);
      expect(invalidRows[0].reasons).toContain('invalid_or_missing_date');
    });

    it('flags a row with both debit and credit', () => {
      const { invalidRows } = normalizeRows([
        { date: '18-06-2025', narration: 'x', debit: '10.00', credit: '5.00' },
      ]);
      expect(invalidRows[0].reasons).toContain('both_debit_and_credit');
    });

    it('flags a row with no amount', () => {
      const { invalidRows } = normalizeRows([{ date: '18-06-2025', narration: 'x' }]);
      expect(invalidRows[0].reasons).toContain('missing_amount');
    });

    it('flags a missing narration', () => {
      const { invalidRows } = normalizeRows([
        { date: '18-06-2025', narration: '  ', debit: '10.00' },
      ]);
      expect(invalidRows[0].reasons).toContain('missing_narration');
    });
  });

  describe('optional fields only when present', () => {
    it('omits optionals that the source does not provide', () => {
      const { transactions } = normalizeRows([
        { date: '18-06-2025', narration: 'plain transfer', debit: '10.00' },
      ]);
      const t = transactions[0];
      expect(t).not.toHaveProperty('valueDate');
      expect(t).not.toHaveProperty('referenceNumber');
      expect(t).not.toHaveProperty('runningBalance');
      expect(t).not.toHaveProperty('transactionMode');
    });

    it('carries referenceNumber and runningBalance when present', () => {
      const { transactions } = normalizeRows([
        {
          date: '18-06-2025',
          narration: 'NEFT transfer',
          credit: '100.00',
          balance: '500.00',
          referenceNumber: 'REF123',
        },
      ]);
      expect(transactions[0].referenceNumber).toBe('REF123');
      expect(transactions[0].runningBalance).toBe(500);
    });
  });

  describe('transaction-mode inference (best-effort, no guessing)', () => {
    it.each([
      ['UPI:PAY:000/GENERIC', 'UPI'],
      ['IMPS:PAY:000/GENERIC', 'IMPS'],
      ['MB NEFT/000/GENERIC', 'NEFT'],
      ['RTGS transfer', 'RTGS'],
      ['POS purchase', 'POS'],
      ['NFSCWD ATM cash', 'ATM'],
      ['SB Int.****0000:Pd', 'INTEREST'],
      ['CGST FOR DEBIT CARD', 'CHARGE'],
    ])('infers %s → %s', (narration, expected) => {
      expect(inferTransactionMode(narration)).toBe(expected);
    });

    it('returns undefined when no known mode keyword is present', () => {
      expect(inferTransactionMode('DD ISSUE GENERIC')).toBeUndefined();
    });

    it('marks ATM/CASH modes as cash', () => {
      const { transactions } = normalizeRows([
        { date: '18-06-2025', narration: 'NFSCWD ATM WDL', debit: '2000.00' },
      ]);
      expect(transactions[0].transactionMode).toBe('ATM');
      expect(transactions[0].isCash).toBe(true);
    });
  });

  describe('end-to-end over the real (sanitized) DCB fixture', () => {
    const rows = parseDcb(dcbDoc as ExtractedDocument);
    const { transactions, invalidRows } = normalizeRows(rows);

    it('normalizes every parsed row without invalids', () => {
      expect(invalidRows).toHaveLength(0);
      expect(transactions).toHaveLength(extractedDocument.aggregates.count);
    });

    it('preserves the reconciliation identity after normalization', () => {
      const debits = transactions
        .filter((t) => t.direction === 'debit')
        .reduce((s, t) => s + t.amount, 0);
      const credits = transactions
        .filter((t) => t.direction === 'credit')
        .reduce((s, t) => s + t.amount, 0);
      expect(credits - debits).toBeCloseTo(extractedDocument.aggregates.closingBalance, 2);
    });
  });
});

describe('Task 7 — Statement_Metadata assembly', () => {
  /**
   * A synthetic header page mirroring the DCB header LAYOUT (label patterns) but
   * with placeholder values — the real fixture intentionally strips header PII,
   * so metadata extraction is exercised against this constructed header instead.
   */
  const headerLine = (text: string, y: number): { y: number; text: string; cells: [] } => ({
    y,
    text,
    cells: [],
  });
  const headerDoc: ExtractedDocument = {
    pages: [
      {
        pageNumber: 1,
        lines: [
          headerLine('STATEMENT OF ACCOUNT DCB BANK', 800),
          headerLine('IFSC : DCBL0000212 Customer Name : GENERIC', 780),
          headerLine('MICR : 492072001 Statement Period : 01-04-2025 To 24-03-2026', 760),
          headerLine('Account Number 21214800000259 - MORTGAGE LINKED SAVING ACCOUNT', 740),
          headerLine('Opening Balance 0.00', 720),
        ],
      },
      { pageNumber: 2, lines: [] },
    ],
    totalTextItems: 5,
    isLikelyScanned: false,
  };

  it('masks an account number to its last 4 characters', () => {
    expect(maskAccountNumber('21214800000259')).toBe('**********0259');
    expect(maskAccountNumber('12')).toBe('**');
  });

  it('extracts IFSC, account (masked), and statement period from a DCB-shaped header', () => {
    const meta = assembleStatementMetadata({
      bankId: 'dcb',
      document: headerDoc,
      sizeBytes: 14468,
      parserVersion: 'dcb@1',
    });
    expect(meta.bankId).toBe('dcb');
    expect(meta.ifsc).toBe('DCBL0000212');
    expect(meta.accountNumberMasked).toMatch(/^\*+0259$/);
    // Full account number must never appear.
    expect(meta.accountNumberMasked).not.toContain('21214800000259');
    expect(meta.statementPeriodStart).toBeInstanceOf(Date);
    expect(meta.statementPeriodEnd).toBeInstanceOf(Date);
    expect(meta.openingBalance).toBe(0);
    expect(meta.sourceType).toBe('pdf');
    expect(meta.file.pageCount).toBe(2);
  });

  it('does not read amounts from the next line of a multi-column balance header', () => {
    const doc: ExtractedDocument = {
      pages: [
        {
          pageNumber: 1,
          lines: [
            headerLine('Opening Balance Total Debit Total Credit Closing Balance', 800),
            headerLine('100.00 20.00 0.00 80.00', 780),
          ],
        },
      ],
      totalTextItems: 2,
      isLikelyScanned: false,
    };

    const meta = assembleStatementMetadata({
      bankId: 'dcb',
      document: doc,
      sizeBytes: 100,
      parserVersion: 'dcb@1',
    });

    expect(meta).not.toHaveProperty('openingBalance');
    expect(meta).not.toHaveProperty('closingBalance');
  });

  it('extracts balances when amounts follow their labels on the same line', () => {
    const doc: ExtractedDocument = {
      pages: [
        {
          pageNumber: 1,
          lines: [
            headerLine('Opening Balance: 100.00', 800),
            headerLine('Closing Balance: 120.00', 780),
          ],
        },
      ],
      totalTextItems: 2,
      isLikelyScanned: false,
    };

    const meta = assembleStatementMetadata({
      bankId: 'dcb',
      document: doc,
      sizeBytes: 100,
      parserVersion: 'dcb@1',
    });

    expect(meta.openingBalance).toBe(100);
    expect(meta.closingBalance).toBe(120);
  });

  it('never carries a full (unmasked) account number field', () => {
    const meta = assembleStatementMetadata({
      bankId: 'dcb',
      document: headerDoc,
      sizeBytes: 14468,
      parserVersion: 'dcb@1',
    });
    expect(meta).not.toHaveProperty('accountNumber');
  });

  it('omits fields the header does not expose (no guessing)', () => {
    const bare: ExtractedDocument = {
      pages: [{ pageNumber: 1, lines: [headerLine('SOME BANK STATEMENT', 800)] }],
      totalTextItems: 1,
      isLikelyScanned: false,
    };
    const meta = assembleStatementMetadata({
      bankId: 'dcb',
      document: bare,
      sizeBytes: 100,
      parserVersion: 'dcb@1',
    });
    expect(meta).not.toHaveProperty('ifsc');
    expect(meta).not.toHaveProperty('accountNumberMasked');
    expect(meta).not.toHaveProperty('statementPeriodStart');
  });
});
