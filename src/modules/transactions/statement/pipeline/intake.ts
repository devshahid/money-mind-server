/**
 * Bank Statement PDF Import — intake & file validation (Task 2).
 *
 * Bank-agnostic. Validates an uploaded PDF cheaply BEFORE any expensive parsing:
 *   1. file present
 *   2. size bound (reject oversized before processing)
 *   3. content type + %PDF- magic bytes (validate content, not the filename)
 * Then extracts the PDF once to classify encryption / incorrect-password /
 * malformed / scanned and returns its positioned text for the next stage.
 *
 * Never persists the bytes, never logs/persists the password, and never sends
 * anything to an external service.
 */

import type { IntakeResult } from '../types/intake';
import { extractDocument } from './pdfExtractor';

/** Configurable intake limits (implementation-time configuration). */
export interface IntakeConfig {
  /** Maximum accepted file size in bytes. */
  maxSizeBytes: number;
}

/** Default max size: 10 MB, aligned with the existing express.json body limit. */
export const DEFAULT_MAX_SIZE_BYTES = 10 * 1024 * 1024;

export const DEFAULT_INTAKE_CONFIG: IntakeConfig = {
  maxSizeBytes: DEFAULT_MAX_SIZE_BYTES,
};

const PDF_MIME = 'application/pdf';
/** %PDF- */
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];

/** An uploaded file as handed to intake (decoupled from the upload mechanism). */
export interface UploadedFile {
  /** Raw uploaded bytes (in memory). */
  buffer: Buffer;
  /** Reported MIME type (from the multipart part); validated, not trusted alone. */
  mimeType?: string;
  /** Original filename (used only for logging/UX, never for validation). */
  originalName?: string;
}

function hasPdfMagic(buffer: Buffer): boolean {
  if (buffer.length < PDF_MAGIC.length) return false;
  for (let i = 0; i < PDF_MAGIC.length; i++) {
    if (buffer[i] !== PDF_MAGIC[i]) return false;
  }
  return true;
}

/**
 * Validate and inspect an uploaded PDF.
 *
 * @param file      the uploaded file (in-memory bytes + reported metadata)
 * @param password  optional transient password (used only to open a protected PDF)
 * @param config    intake limits
 */
export async function validateAndInspectUpload(
  file: UploadedFile | undefined,
  password?: string,
  config: IntakeConfig = DEFAULT_INTAKE_CONFIG
): Promise<IntakeResult> {
  // 1. File presence + basic shape.
  if (!file || !file.buffer || file.buffer.length === 0) {
    return {
      ok: false,
      status: 'unsupported_file',
      errorCode: 'UNSUPPORTED_FILE',
      message: 'No PDF file was provided.',
    };
  }

  const sizeBytes = file.buffer.length;

  // 2. Size bound — reject BEFORE any expensive processing.
  if (sizeBytes > config.maxSizeBytes) {
    return {
      ok: false,
      status: 'file_too_large',
      errorCode: 'FILE_TOO_LARGE',
      message: `File exceeds the maximum allowed size of ${config.maxSizeBytes} bytes.`,
    };
  }

  // 3. Content validation — MIME (when provided) AND %PDF- magic bytes.
  //    We validate content, not the filename/extension.
  const mimeOk = !file.mimeType || file.mimeType === PDF_MIME;
  if (!mimeOk || !hasPdfMagic(file.buffer)) {
    return {
      ok: false,
      status: 'unsupported_file',
      errorCode: 'UNSUPPORTED_FILE',
      message: 'Unsupported file. Please upload a valid PDF.',
    };
  }

  // 4. Extract and inspect the PDF in one pass.
  const extraction = await extractDocument(file.buffer, password);

  if (extraction.ok) {
    if (extraction.document.isLikelyScanned) {
      return {
        ok: false,
        status: 'unsupported_scanned',
        errorCode: 'UNSUPPORTED_SCANNED',
        message: 'Scanned/image-only PDFs are not supported.',
      };
    }
    return {
      ok: true,
      document: extraction.document,
      info: {
        sizeBytes,
        pageCount: extraction.document.pages.length,
        encrypted: extraction.encrypted,
      },
    };
  }

  switch (extraction.outcome) {
    case 'password_required':
      return {
        ok: false,
        status: 'password_required',
        errorCode: 'PASSWORD_REQUIRED',
        message: 'This statement is password protected. Please provide the password.',
      };
    case 'password_incorrect':
      return {
        ok: false,
        status: 'password_incorrect',
        errorCode: 'INVALID_PASSWORD',
        message: 'The password provided is incorrect.',
      };
    case 'malformed':
      return {
        ok: false,
        status: 'extraction_failed',
        errorCode: 'EXTRACTION_FAILED',
        message: 'The PDF could not be read. It may be corrupted or incomplete.',
      };
  }
}
