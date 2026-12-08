/**
 * Bank Statement PDF Import — intake types (Task 2).
 *
 * The result of the PDF intake & file-validation stage. This is bank-agnostic:
 * it validates and inspects an uploaded PDF and reports one of the shared
 * `StatementParseStatus` outcomes, WITHOUT any bank knowledge.
 *
 * On success (`ok`) it hands the extracted document to bank detection. It never
 * persists the bytes and never carries the password.
 *
 * Types only — no runtime logic here.
 */

import type { StatementErrorCode } from './api.contract';
import type { ExtractedDocument } from './extracted-document';

/** Intake outcomes that map onto the frozen parse status/errorCode contract. */
export type IntakeFailureStatus =
  | 'unsupported_file'
  | 'file_too_large'
  | 'extraction_failed'
  | 'password_required'
  | 'password_incorrect'
  | 'unsupported_scanned';

/** Non-sensitive facts learned about the PDF during intake. */
export interface IntakeFileInfo {
  /** Byte length of the uploaded file. */
  sizeBytes: number;
  /** Page count, when the PDF could be opened. */
  pageCount?: number;
  /** True when the PDF is encrypted (password protected). */
  encrypted: boolean;
}

/**
 * Successful intake: the file is a valid, readable (and decrypted, if it was
 * protected) text-based PDF. The extracted document is passed to the next stage.
 * Neither PDF bytes nor the password are included here.
 */
export interface IntakeSuccess {
  ok: true;
  /** Text extracted during inspection, so the PDF need not be opened again. */
  document: ExtractedDocument;
  info: IntakeFileInfo;
}

/**
 * Failed intake: one of the shared failure statuses plus its matching errorCode
 * and a user-safe message. Never contains the password or raw PDF bytes.
 */
export interface IntakeFailure {
  ok: false;
  status: IntakeFailureStatus;
  errorCode: StatementErrorCode;
  /** User-safe message; never contains the password or file contents. */
  message: string;
}

/** The intake stage resolves to exactly one of these. */
export type IntakeResult = IntakeSuccess | IntakeFailure;
