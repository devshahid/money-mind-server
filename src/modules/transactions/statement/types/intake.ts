/**
 * Bank Statement PDF Import — intake types (Task 2).
 *
 * The result of the PDF intake & file-validation stage. This is bank-agnostic:
 * it validates and inspects an uploaded PDF and reports one of the shared
 * `StatementParseStatus` outcomes, WITHOUT any bank knowledge.
 *
 * On success (`ok`) it hands the validated in-memory bytes to the next stage
 * (Task 3+: bank detection / extraction). It never persists the bytes and never
 * carries the password.
 *
 * Types only — no runtime logic here.
 */

import type { StatementErrorCode } from './api.contract';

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
 * protected) text-based PDF. The validated bytes are passed to the next stage.
 *
 * SECURITY: `bytes` are in-memory only and are never persisted; the password is
 * NOT included here.
 */
export interface IntakeSuccess {
  ok: true;
  /** Validated, in-memory PDF bytes for the next stage (Task 3+). */
  bytes: Uint8Array;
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
