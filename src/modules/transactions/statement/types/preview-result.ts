/**
 * Bank Statement PDF Import — parse outcome / Preview_Result (Task 1).
 *
 * The discriminated shape returned by the parse operation (Requirement 13.1).
 * Exactly one `status` per response. Only `preview_ready` carries the preview
 * payload; all other outcomes carry an `errorCode`. The release is STATELESS:
 * the preview is returned in the response body and no Import_Token is issued
 * (there is no server-side session).
 *
 * Types only — no runtime logic, no HTTP handling here.
 */

import type { BankId } from '../../banks/types';
import type { StatementMetadata } from './statement-metadata';
import type { PreviewTransaction } from './preview-transaction';
import type { ValidationReport } from './validation-report';

/**
 * Frozen 1:1 mapping from each non-success parse `status` to its ONLY valid
 * `errorCode`, matching the API contract table in requirements.md/design.md.
 *
 * This is the single source of truth for the parse status↔errorCode relationship;
 * `StatementParseError` is derived from it so invalid combinations
 * (e.g. `password_required` + `INVALID_PASSWORD`) are rejected at compile time.
 *
 * Note: `UNAUTHORIZED` and `INTERNAL_ERROR` are transport/auth-level codes, not
 * parse outcomes, so they are intentionally NOT part of this map.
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

/**
 * Successful parse: a preview ready for user review + confirmation.
 *
 * Stateless — the full preview travels in this response body; there is no
 * import token. The client holds these rows and re-sends the selected ones to
 * the confirm endpoint (StatementConfirmRequest).
 */
export interface StatementPreviewReady {
  status: 'preview_ready';
  bankId: BankId;
  statementMetadata: StatementMetadata;
  previewTransactions: PreviewTransaction[];
  validationReport: ValidationReport;
}

/** The parse operation resolves to exactly one of these. */
export type StatementParseResult = StatementPreviewReady | StatementParseError;
