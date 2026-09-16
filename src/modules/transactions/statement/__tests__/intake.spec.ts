/**
 * Task 2 — PDF Intake & File Validation tests.
 *
 * Covers: valid unprotected PDF, encrypted PDF (password-required / correct /
 * incorrect), non-PDF, oversized, malformed, and scanned/image-only. Also
 * asserts the transient password never appears in logs or error output.
 *
 * All fixtures are synthetic (see pdfFixtures.ts); no real statements or
 * passwords are used.
 */

import { validateAndInspectUpload, UploadedFile, DEFAULT_MAX_SIZE_BYTES } from '../pipeline/intake';
import {
  makeTextPdf,
  makeScannedPdf,
  makeMalformedPdf,
  makeNonPdf,
  makeEncryptedPdf,
  TEST_PDF_PASSWORD,
} from './pdfFixtures';

const asUpload = (buffer: Buffer, mimeType = 'application/pdf'): UploadedFile => ({
  buffer,
  mimeType,
  originalName: 'statement.pdf',
});

describe('Task 2 — PDF intake & file validation', () => {
  describe('type / signature / size validation (cheap checks first)', () => {
    it('rejects a missing file as unsupported_file', async () => {
      const result = await validateAndInspectUpload(undefined);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe('unsupported_file');
        expect(result.errorCode).toBe('UNSUPPORTED_FILE');
      }
    });

    it('rejects a non-PDF upload (wrong magic bytes) as unsupported_file', async () => {
      const result = await validateAndInspectUpload(asUpload(makeNonPdf(), 'application/pdf'));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe('unsupported_file');
        expect(result.errorCode).toBe('UNSUPPORTED_FILE');
      }
    });

    it('rejects a wrong MIME type even if bytes were a PDF', async () => {
      const result = await validateAndInspectUpload(
        asUpload(makeTextPdf(), 'application/vnd.ms-excel')
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.status).toBe('unsupported_file');
    });

    it('rejects an oversized upload as file_too_large before parsing', async () => {
      const big = Buffer.concat([makeTextPdf(), Buffer.alloc(DEFAULT_MAX_SIZE_BYTES + 1)]);
      const result = await validateAndInspectUpload(asUpload(big));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe('file_too_large');
        expect(result.errorCode).toBe('FILE_TOO_LARGE');
      }
    });
  });

  describe('valid PDF', () => {
    it('accepts a valid unprotected text PDF and returns validated bytes', async () => {
      const result = await validateAndInspectUpload(asUpload(makeTextPdf()));
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.bytes.byteLength).toBeGreaterThan(0);
        expect(result.info.encrypted).toBe(false);
        expect(result.info.pageCount).toBe(1);
      }
    });
  });

  describe('malformed / scanned', () => {
    it('classifies malformed PDF bytes as extraction_failed', async () => {
      const result = await validateAndInspectUpload(asUpload(makeMalformedPdf()));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe('extraction_failed');
        expect(result.errorCode).toBe('EXTRACTION_FAILED');
      }
    });

    it('classifies a text-less (scanned/image-only) PDF as unsupported_scanned', async () => {
      const result = await validateAndInspectUpload(asUpload(makeScannedPdf()));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe('unsupported_scanned');
        expect(result.errorCode).toBe('UNSUPPORTED_SCANNED');
      }
    });
  });

  describe('password-protected PDF', () => {
    it('returns password_required when no password is supplied', async () => {
      const result = await validateAndInspectUpload(asUpload(makeEncryptedPdf()));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe('password_required');
        expect(result.errorCode).toBe('PASSWORD_REQUIRED');
      }
    });

    it('returns password_incorrect when the wrong password is supplied', async () => {
      const result = await validateAndInspectUpload(
        asUpload(makeEncryptedPdf()),
        'definitely-wrong'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe('password_incorrect');
        expect(result.errorCode).toBe('INVALID_PASSWORD');
      }
    });

    it('accepts the encrypted PDF when the correct password is supplied', async () => {
      const result = await validateAndInspectUpload(
        asUpload(makeEncryptedPdf()),
        TEST_PDF_PASSWORD
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.info.encrypted).toBe(true);
        expect(result.info.pageCount).toBe(1);
      }
    });
  });

  describe('password confidentiality', () => {
    it('never includes the password in any result field (incorrect-password path)', async () => {
      const result = await validateAndInspectUpload(
        asUpload(makeEncryptedPdf()),
        TEST_PDF_PASSWORD + '-x'
      );
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain(TEST_PDF_PASSWORD);
    });

    it('never writes the password to console during processing', async () => {
      const spies = [
        jest.spyOn(console, 'log').mockImplementation(() => undefined),
        jest.spyOn(console, 'info').mockImplementation(() => undefined),
        jest.spyOn(console, 'warn').mockImplementation(() => undefined),
        jest.spyOn(console, 'error').mockImplementation(() => undefined),
      ];
      try {
        await validateAndInspectUpload(asUpload(makeEncryptedPdf()), TEST_PDF_PASSWORD);
        const allOutput = spies
          .flatMap((s) => s.mock.calls)
          .flat()
          .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
          .join(' ');
        expect(allOutput).not.toContain(TEST_PDF_PASSWORD);
      } finally {
        spies.forEach((s) => s.mockRestore());
      }
    });
  });

  describe('safe handling of bytes', () => {
    it('returns a copy of the bytes (not the caller Buffer instance)', async () => {
      const upload = asUpload(makeTextPdf());
      const result = await validateAndInspectUpload(upload);
      expect(result.ok).toBe(true);
      if (result.ok) {
        // A distinct Uint8Array view, not the original Buffer object.
        expect(result.bytes).not.toBe(upload.buffer);
      }
    });
  });
});
