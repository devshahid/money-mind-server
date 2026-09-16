/**
 * Bank Statement PDF Import — parse outcome / Preview_Result (Task 1).
 *
 * The discriminated shape returned by the parse operation (Requirement 15.1).
 * Exactly one `status` per response. Only `preview_ready` carries the preview
 * payload and an Import_Token; all other outcomes carry an `errorCode`.
 *
 * Types only — no runtime logic, no HTTP handling here.
 */

import type { BankId } from '../../banks/types';
import type { StatementMetadata } from './statement-metadata';
import type { PreviewTransaction } from './preview-transaction';
import type { ValidationReport } from './validation-report';
import type { ImportToken } from './statement-import-session';

/**
 * Frozen 1:1 mapping from each non-success parse `status` to its ONLY valid
 * `errorCode`, matching the API contract table in requirements.md/design.md.
 *
 * This is the single source of truth for the parse status↔errorCode relationship;
 * `StatementParseError` is derived from it so invalid combinations
 * (e.g. `password_required` + `INVALID_PASSWORD`) are rejected at compile time.
 *
 * Note: the session-only codes (IMPORT_IN_PROGRESS, IMPORT_SESSION_EXPIRED,
 * IMPORT_SESSION_NOT_FOUND, UNAUTHORIZED, INTERNAL_ERROR) belong to the confirm
 * path, not the parse outcome, so they are intentionally NOT part of this map.
 */
export interface ParseStatusErrorCodeMap {
  password_required: 'PASSWORD_REQUIRED';
  password_incorrect: 'INVALID_PASSWORD';
  unsupported_file: 'UNSUPPORTED_FILE';
  file_too_large: 'FILE_TOO_LARGE';
  unsupported_scanned: 'UNSUPPORTED_SCANNED';
  unsupported_bank: 'UNSUPPORTED_BANK';
  ambiguous_bank: 'AMBIGUOUS_BANK';
  extraction_failed: 'EXTRACTION_FAILED';
  parse_failed: 'PARSE_FAILED';
  validation_failed: 'VALIDATION_FAILED';
}

/** The set of non-success parse statuses (all keys of the mapping). */
export type StatementParseErrorStatus = keyof ParseStatusErrorCodeMap;

/**
 * Common fields shared by every non-success parse outcome.
 */
interface StatementParseErrorBase {
  /** User-safe message (never contains password/PDF bytes/coordinates). */
  message: string;
  /** Present when the failure is a validation failure. */
  validationReport?: ValidationReport;
  /** Present for `unsupported_bank` / `ambiguous_bank` to aid the user. */
  candidates?: Array<{ bankId: BankId; confidence: number }>;
}

/**
 * Non-success parse outcome as a discriminated union over `status`, where each
 * status carries ONLY its matching `errorCode`. This makes status/errorCode
 * mismatches a compile-time error.
 */
export type StatementParseError = {
  [S in StatementParseErrorStatus]: StatementParseErrorBase & {
    status: S;
    errorCode: ParseStatusErrorCodeMap[S];
  };
}[StatementParseErrorStatus];

/** Successful parse: a preview ready for user review + confirmation. */
export interface StatementPreviewReady {
  status: 'preview_ready';
  bankId: BankId;
  importToken: ImportToken;
  statementMetadata: StatementMetadata;
  previewTransactions: PreviewTransaction[];
  validationReport: ValidationReport;
}

/** The parse operation resolves to exactly one of these. */
export type StatementParseResult = StatementPreviewReady | StatementParseError;
