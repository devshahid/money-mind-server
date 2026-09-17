/**
 * Bank Statement PDF Import — shared API contract (Task 1).
 *
 * Source of truth for the parse `status` union and the `errorCode` set.
 * These MUST match the design's Status/HTTP/errorCode table and the frontend spec
 * (money-mind-client/.kiro/specs/bank-statement-pdf-import).
 *
 * ARCHITECTURE: stateless preview. Parse returns the preview in the response body
 * and stores nothing; confirm re-sends the reviewed rows, which are persisted via
 * the existing TransactionLogsService. There is NO server-side import session,
 * import token, or `previewed → confirming → confirmed` state machine in this
 * release (that is a documented future/conditional enhancement — Requirement 16).
 * The session-only error codes are intentionally NOT part of the error set below.
 *
 * Types only — no runtime logic, no endpoints, no persistence here.
 */

import type { CanonicalTransaction } from './canonical-transaction';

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
  | 'UNAUTHORIZED'
  | 'INTERNAL_ERROR';

/**
 * Confirm request payload (stateless).
 *
 * The client re-sends exactly the rows the user chose to import (deselected rows
 * are simply omitted — Requirement 13A). The backend maps each CanonicalTransaction
 * onto the existing ITransactionPayload and persists via TransactionLogsService;
 * per-user Hash_Dedup makes retries/double-submits safe. `bankName` is the display
 * name derived from the parse response's StatementMetadata.
 */
export interface StatementConfirmRequest {
  /** Bank display name (from StatementMetadata) passed to the existing pipeline. */
  bankName: string;
  /** The transactions the user chose to import. */
  transactions: CanonicalTransaction[];
}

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
