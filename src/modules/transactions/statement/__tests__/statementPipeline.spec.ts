/**
 * Bank Statement PDF Import — Task 9 end-to-end pipeline test.
 *
 * Exercises the post-extraction wiring (detect → parse → normalize → validate →
 * build preview) over the REAL sanitized DCB ExtractedDocument fixture. The
 * intake/extraction boundary is covered by task 2/4 tests; here we prove the
 * bank-specific pipeline produces a correct, importable preview.
 *
 * No DB: the dedup lookup is overridden with an in-memory stub, so this is a
 * fast unit-level test (kept out of the DB-backed integration suite).
 */

import { Types } from 'mongoose';
import { StatementIngestionService } from '../statement.service';
import type { ExtractedDocument, StatementPreviewReady } from '../types';
import dcbDoc from '../../banks/dcb/__fixtures__/extracted-document.json';
import golden from '../../banks/dcb/__fixtures__/expected-transactions.json';
import { DEFAULT_VALIDATOR_CONFIG } from '../validator/validateTransactions';
import * as pdfDocument from '../pipeline/pdfDocument';
import { makeEncryptedPdf, makeTextPdf, TEST_PDF_PASSWORD } from './pdfFixtures';

const makeService = (existing: Set<string> = new Set()) => {
  const service = new StatementIngestionService(new Types.ObjectId());
  // Override the DB-backed dedup lookup with an in-memory stub.
  (
    service as unknown as { existingHashLookup: (h: string[]) => Promise<Set<string>> }
  ).existingHashLookup = async (hashes: string[]) => new Set(hashes.filter((h) => existing.has(h)));
  return service;
};

describe('Task 9 — statement pipeline (DCB end-to-end)', () => {
  it.each([
    ['unprotected', makeTextPdf, undefined],
    ['password protected', makeEncryptedPdf, TEST_PDF_PASSWORD],
  ])('opens a %s PDF only once per parse', async (_label, fixture, password) => {
    const open = jest.spyOn(pdfDocument, 'openPdfDocument');
    try {
      const service = makeService();
      const result = await service.parseStatement(
        { buffer: fixture(), mimeType: 'application/pdf' },
        password
      );
      expect(result.status).toBe('unsupported_bank');
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      open.mockRestore();
    }
  });

  it('produces preview_ready with the correct bank, metadata, and row count', async () => {
    const service = makeService();
    const result = await service.buildPreviewFromDocument(dcbDoc as ExtractedDocument, 14468);

    expect(result.status).toBe('preview_ready');
    const preview = result as StatementPreviewReady;
    expect(preview.bankId).toBe('dcb');
    expect(preview.statementMetadata.ifsc).toBe('DCBL0000212');
    expect(preview.statementMetadata.bankId).toBe('dcb');
    expect(preview.previewTransactions).toHaveLength(golden.aggregates.count);
    expect(preview.validationReport.classification).toMatch(/ok|warnings/);
  });

  it('every preview row has a stable rowId and a canonical transaction', async () => {
    const service = makeService();
    const preview = (await service.buildPreviewFromDocument(
      dcbDoc as ExtractedDocument,
      14468
    )) as StatementPreviewReady;

    preview.previewTransactions.forEach((row, i) => {
      expect(row.rowId).toBe(`r${i}`);
      expect(row.transaction.amount).toBeGreaterThan(0);
      expect(['debit', 'credit']).toContain(row.transaction.direction);
      // Canonical rows never carry statement-level or preview-only fields.
      expect(row.transaction).not.toHaveProperty('rowId');
      expect(row.transaction).not.toHaveProperty('bankId');
    });
  });

  it('preserves the reconciliation identity across the full pipeline', async () => {
    const service = makeService();
    const preview = (await service.buildPreviewFromDocument(
      dcbDoc as ExtractedDocument,
      14468
    )) as StatementPreviewReady;

    const txns = preview.previewTransactions.map((p) => p.transaction);
    const debits = txns.filter((t) => t.direction === 'debit').reduce((s, t) => s + t.amount, 0);
    const credits = txns.filter((t) => t.direction === 'credit').reduce((s, t) => s + t.amount, 0);
    expect(credits - debits).toBeCloseTo(golden.aggregates.closingBalance, 2);
  });

  it('marks a row as duplicate when its dedup hash already exists for the user', async () => {
    // Pre-seed the "existing" set with the first row's hash.
    const seed = makeService();
    const firstPreview = (await seed.buildPreviewFromDocument(
      dcbDoc as ExtractedDocument,
      14468
    )) as StatementPreviewReady;
    const firstHash = StatementIngestionService.hashOf(
      firstPreview.previewTransactions[0].transaction
    );

    const service = makeService(new Set([firstHash]));
    const preview = (await service.buildPreviewFromDocument(
      dcbDoc as ExtractedDocument,
      14468
    )) as StatementPreviewReady;

    expect(preview.previewTransactions[0].duplicateStatus).toBe('duplicate');
    expect(preview.previewTransactions[1].duplicateStatus).toBe('unique');
  });

  it('returns the validation report without a preview when validation fails', async () => {
    const service = makeService();
    const result = await service.buildPreviewFromDocument(dcbDoc as ExtractedDocument, 14468, {
      validator: { ...DEFAULT_VALIDATOR_CONFIG, maxPreviewTransactions: 1 },
    });

    expect(result.status).toBe('validation_failed');
    expect(result).toHaveProperty('validationReport', {
      classification: 'failed',
      reconciliationAvailable: false,
      reasons: ['statement_too_large_for_preview'],
      perRow: {},
    });
    expect(result).not.toHaveProperty('previewTransactions');
  });

  it('returns unsupported_bank for a document that matches no registered bank', async () => {
    const service = makeService();
    const foreignDoc: ExtractedDocument = {
      pages: [
        {
          pageNumber: 1,
          lines: [
            { y: 100, text: 'MONTHLY SUBSCRIPTION INVOICE', cells: [] },
            { y: 88, text: 'Total due 499.00', cells: [] },
          ],
        },
      ],
      totalTextItems: 2,
      isLikelyScanned: false,
    };
    const result = await service.buildPreviewFromDocument(foreignDoc, 1000);
    expect(result.status).toBe('unsupported_bank');
  });
});
