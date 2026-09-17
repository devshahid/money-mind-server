/**
 * Bank Statement PDF Import — Task 1 contract tests.
 *
 * Task 1 is "types only". These tests therefore verify:
 *  1. The contracts compile and interoperate (type-level), and
 *  2. A trivial normalizer STUB can round-trip a RawTransactionRow → CanonicalTransaction
 *     → PreviewTransaction using ONLY the frozen types (no later-task logic).
 *
 * No PDF parsing, no bank parser, no persistence, no DB — those are later tasks.
 */

import type {
  CanonicalTransaction,
  PreviewTransaction,
  StatementMetadata,
  StatementConfirmRequest,
  ValidationReport,
  StatementParseResult,
  StatementParseError,
  StatementParseStatus,
  StatementErrorCode,
  ExtractedDocument,
} from '../types';
import type { BankParser, BankId, RawTransactionRow } from '../../banks/types';

describe('Bank Statement PDF Import — Task 1 shared contracts', () => {
  describe('status + errorCode contract', () => {
    it('exposes exactly the 11 parse statuses from the design table', () => {
      const statuses: StatementParseStatus[] = [
        'password_required',
        'password_incorrect',
        'unsupported_file',
        'file_too_large',
        'unsupported_scanned',
        'unsupported_bank',
        'ambiguous_bank',
        'extraction_failed',
        'parse_failed',
        'validation_failed',
        'preview_ready',
      ];
      // Uniqueness + count guard (documents the frozen set).
      expect(new Set(statuses).size).toBe(11);
    });

    it('exposes exactly the 12 error codes from the design table (no session codes)', () => {
      const codes: StatementErrorCode[] = [
        'PASSWORD_REQUIRED',
        'INVALID_PASSWORD',
        'UNSUPPORTED_FILE',
        'FILE_TOO_LARGE',
        'UNSUPPORTED_SCANNED',
        'UNSUPPORTED_BANK',
        'AMBIGUOUS_BANK',
        'EXTRACTION_FAILED',
        'PARSE_FAILED',
        'VALIDATION_FAILED',
        'UNAUTHORIZED',
        'INTERNAL_ERROR',
      ];
      expect(new Set(codes).size).toBe(12);
    });
  });

  describe('normalizer STUB round-trip (types only)', () => {
    // A local, trivial stub — NOT the real normalizer (that is a later task).
    const stubNormalize = (raw: RawTransactionRow): CanonicalTransaction => ({
      transactionDate: new Date('2026-01-17T00:00:00.000Z'),
      narration: raw.narration ?? '',
      amount: Number((raw.debit ?? raw.credit ?? '0').replace(/[^0-9.]/g, '')),
      direction: raw.debit ? 'debit' : 'credit',
      ...(raw.referenceNumber ? { referenceNumber: raw.referenceNumber } : {}),
      ...(raw.balance ? { runningBalance: Number(raw.balance.replace(/[^0-9.]/g, '')) } : {}),
    });

    it('maps a raw row to a canonical transaction and wraps it in a preview row', () => {
      const raw: RawTransactionRow = {
        date: '17 Jan 2026',
        narration: 'UPI/RAMLAL DHIWAR/395648194926/Sent using Payt',
        debit: '358.00',
        balance: '3,762.89',
        referenceNumber: 'UPI-601796483649',
        sourcePage: 1,
      };

      const canonical = stubNormalize(raw);
      expect(canonical.direction).toBe('debit');
      expect(canonical.amount).toBeCloseTo(358.0);
      expect(canonical.runningBalance).toBeCloseTo(3762.89);
      // Contract invariant: no rowId / statement-level / extraction fields on canonical.
      expect(canonical).not.toHaveProperty('rowId');
      expect(canonical).not.toHaveProperty('bankId');
      expect(canonical).not.toHaveProperty('rawText');
      expect(canonical).not.toHaveProperty('accountNumber');

      const preview: PreviewTransaction = {
        rowId: 'r1',
        transaction: canonical,
        duplicateStatus: 'unique',
        validationStatus: 'ok',
      };
      // rowId lives ONLY on the preview wrapper.
      expect(preview.rowId).toBe('r1');
      expect(preview.transaction).toBe(canonical);
    });
  });

  describe('confirm request re-sends chosen rows (stateless)', () => {
    it('carries a bankName and the selected canonical transactions', () => {
      const confirm: StatementConfirmRequest = {
        bankName: 'DCB Bank',
        transactions: [
          {
            transactionDate: new Date('2026-01-17T00:00:00.000Z'),
            narration: 'UPI/RAMLAL',
            amount: 358,
            direction: 'debit',
          },
        ],
      };
      expect(confirm.bankName).toBe('DCB Bank');
      expect(confirm.transactions).toHaveLength(1);
      // Stateless: the confirm payload carries the rows themselves, not a token.
      expect(confirm).not.toHaveProperty('importToken');
      expect(confirm).not.toHaveProperty('rowDecisions');
    });
  });

  describe('statement metadata holds statement-level data', () => {
    const metadata: StatementMetadata = {
      bankId: 'dcb',
      accountNumberMasked: '****7462',
      ifsc: 'DCBL0000132',
      sourceType: 'pdf',
      file: { pageCount: 11, sizeBytes: 200934 },
      parserVersion: 'dcb@1',
    };

    it('keeps account numbers masked and never carries a full number field', () => {
      expect(metadata.accountNumberMasked).toMatch(/^\*+\d+$/);
      expect(metadata).not.toHaveProperty('accountNumber');
    });

    it('builds a validation report with per-row flags', () => {
      const report: ValidationReport = {
        classification: 'ok',
        reconciliationAvailable: true,
        reasons: [],
        perRow: { r1: { validationStatus: 'ok', flags: [] } },
      };
      expect(report.classification).toBe('ok');
      expect(report.perRow.r1.validationStatus).toBe('ok');
    });
  });

  describe('extraction + bank contracts stay decoupled', () => {
    it('lets a bank parser stub consume only an ExtractedDocument', () => {
      const doc: ExtractedDocument = {
        pages: [
          {
            pageNumber: 1,
            lines: [{ y: 438.14, text: '1 17 Jan 2026 ...', cells: [] }],
          },
        ],
        totalTextItems: 1,
        isLikelyScanned: false,
      };

      const bankId: BankId = 'kotak';
      const parserStub: BankParser = {
        bankId,
        definition: {
          bankId,
          displayName: 'Kotak Mahindra Bank',
          detectionSignals: { ifscPrefix: 'KKBK', titleKeywords: ['Account Statement'] },
        },
        detect: (d: ExtractedDocument) => (d.pages.length > 0 ? 0.9 : 0),
        parse: (): RawTransactionRow[] => [],
      };

      // Contract: detect() scores from the document only; parse() returns raw rows.
      // The parser is typed to receive ONLY an ExtractedDocument (no bytes/paths),
      // enforced at compile time by the BankParser interface above.
      expect(parserStub.detect(doc)).toBeGreaterThan(0);
      expect(parserStub.detect({ ...doc, pages: [] })).toBe(0);
      expect(parserStub.parse(doc)).toEqual([]);
    });
  });

  describe('parse result discriminated union', () => {
    it('models a preview_ready result and a validation_failed result', () => {
      const ok: StatementParseResult = {
        status: 'preview_ready',
        bankId: 'dcb',
        statementMetadata: {
          bankId: 'dcb',
          sourceType: 'pdf',
          file: { pageCount: 1, sizeBytes: 10 },
          parserVersion: 'dcb@1',
        },
        previewTransactions: [],
        validationReport: {
          classification: 'ok',
          reconciliationAvailable: false,
          reasons: [],
          perRow: {},
        },
      };
      const failed: StatementParseResult = {
        status: 'validation_failed',
        errorCode: 'VALIDATION_FAILED',
        message: 'Statement could not be validated.',
      };
      expect(ok.status).toBe('preview_ready');
      expect(failed.status).toBe('validation_failed');
      // Narrow via the discriminant to reach the preview-branch fields.
      if (ok.status === 'preview_ready') {
        expect(ok.previewTransactions).toEqual([]);
        // Stateless: no import token on the successful parse result.
        expect(ok).not.toHaveProperty('importToken');
      }
      expect(failed).toHaveProperty('errorCode', 'VALIDATION_FAILED');
    });

    it('binds each error status to exactly its errorCode (frozen mapping)', () => {
      // Each entry is typed as StatementParseError, so the compiler enforces that
      // the status carries ONLY its matching errorCode. Building this array at all
      // is the type-level proof; the runtime assertions document the mapping.
      const cases: StatementParseError[] = [
        { status: 'password_required', errorCode: 'PASSWORD_REQUIRED', message: 'm' },
        { status: 'password_incorrect', errorCode: 'INVALID_PASSWORD', message: 'm' },
        { status: 'unsupported_file', errorCode: 'UNSUPPORTED_FILE', message: 'm' },
        { status: 'file_too_large', errorCode: 'FILE_TOO_LARGE', message: 'm' },
        { status: 'unsupported_scanned', errorCode: 'UNSUPPORTED_SCANNED', message: 'm' },
        { status: 'unsupported_bank', errorCode: 'UNSUPPORTED_BANK', message: 'm' },
        { status: 'ambiguous_bank', errorCode: 'AMBIGUOUS_BANK', message: 'm' },
        { status: 'extraction_failed', errorCode: 'EXTRACTION_FAILED', message: 'm' },
        { status: 'parse_failed', errorCode: 'PARSE_FAILED', message: 'm' },
        { status: 'validation_failed', errorCode: 'VALIDATION_FAILED', message: 'm' },
      ];

      const expected: Record<string, string> = {
        password_required: 'PASSWORD_REQUIRED',
        password_incorrect: 'INVALID_PASSWORD',
        unsupported_file: 'UNSUPPORTED_FILE',
        file_too_large: 'FILE_TOO_LARGE',
        unsupported_scanned: 'UNSUPPORTED_SCANNED',
        unsupported_bank: 'UNSUPPORTED_BANK',
        ambiguous_bank: 'AMBIGUOUS_BANK',
        extraction_failed: 'EXTRACTION_FAILED',
        parse_failed: 'PARSE_FAILED',
        validation_failed: 'VALIDATION_FAILED',
      };

      expect(cases).toHaveLength(10);
      for (const c of cases) {
        expect(c.errorCode).toBe(expected[c.status]);
      }
    });

    it('rejects a mismatched status/errorCode combination at compile time', () => {
      // @ts-expect-error — password_required must not carry INVALID_PASSWORD.
      const bad: StatementParseError = {
        status: 'password_required',
        errorCode: 'INVALID_PASSWORD',
        message: 'should not compile',
      };
      // Runtime shape is still an object; the guarantee under test is the
      // compile-time rejection above (verified by tsc --noEmit).
      expect(bad.status).toBe('password_required');
    });
  });
});
