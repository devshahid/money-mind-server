/**
 * Bank Statement PDF Import — shared API contract (Task 1).
 *
 * Source of truth for the parse `status` union and the `errorCode` set.
 * These MUST match the design's Status/HTTP/errorCode table and the frontend spec
 * (money-mind-client/.kiro/specs/bank-statement-pdf-import).
 *
 * Types only — no runtime logic, no endpoints, no persistence here.
 */

/**
 * The single machine-readable outcome of the parse operation.
 * Exactly one of these is returned per parse call.
 */
export type StatementParseStatus =
  | 'password_required'
  | 'password_incorrect'
  | 'unsupported_file'
  | 'file_too_large'
  | 'unsupported_scanned'
  | 'unsupported_bank'
  | 'ambiguous_bank'
  | 'extraction_failed'
  | 'parse_failed'
  | 'validation_failed'
  | 'preview_ready';

/**
 * Machine-readable error codes accompanying non-success outcomes
 * (project convention: UPPER_SNAKE_CASE). Authoritative list.
 */
export type StatementErrorCode =
  | 'PASSWORD_REQUIRED'
  | 'INVALID_PASSWORD'
  | 'UNSUPPORTED_FILE'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_SCANNED'
  | 'UNSUPPORTED_BANK'
  | 'AMBIGUOUS_BANK'
  | 'EXTRACTION_FAILED'
  | 'PARSE_FAILED'
  | 'VALIDATION_FAILED'
  | 'IMPORT_IN_PROGRESS'
  | 'IMPORT_SESSION_EXPIRED'
  | 'IMPORT_SESSION_NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'INTERNAL_ERROR';

/**
 * Per-row decision at confirmation, keyed by Preview_Transaction.rowId.
 * Omitted rows default per Requirement 15A (import unique / skip duplicate).
 */
export type RowDecision = 'skip' | 'import';

/** The `rowDecisions` map on the confirm request. */
export type RowDecisions = Record<string, RowDecision>;

/**
 * Response of the confirm operation. Mirrors the existing upload-endpoint
 * semantics (inserted/skipped counts + a per-batch uploadKey), so PDF import
 * converges on the same persistence pipeline.
 */
export interface StatementConfirmResult {
  inserted: number;
  skipped: number;
  uploadKey: string | null;
}
