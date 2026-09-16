/**
 * Bank Statement PDF Import — Statement_Import_Session (Task 1).
 *
 * The short-lived, user-scoped record that holds a previewed, validated batch and
 * is referenced by an Import_Token for confirmation (Requirement 2, 3).
 *
 * SECURITY / INVARIANTS:
 *  - NEVER stores the original PDF, the decrypted PDF, or the Transient_Password.
 *  - User-scoped; every use is authenticated as the owning user.
 *  - Expires after a short TTL; oversized previews fail safely rather than
 *    creating a partial session.
 *
 * This is the CONTRACT (shape) only — the Mongoose model + TTL index are a later
 * task; nothing here modifies the existing TransactionLogs schema.
 */

import type { BankId } from '../../banks/types';
import type { StatementMetadata } from './statement-metadata';
import type { PreviewTransaction } from './preview-transaction';
import type { ValidationReport } from './validation-report';
import type { StatementConfirmResult } from './api.contract';

/**
 * Session status state machine (Requirement 3):
 *   previewed → confirming → confirmed
 *   (and → expired via TTL)
 * The `previewed → confirming` transition is the atomic idempotency guard.
 */
export type ImportSessionStatus = 'previewed' | 'confirming' | 'confirmed' | 'expired';

/**
 * The Import_Token is the opaque, user-scoped identifier of a
 * Statement_Import_Session (its id). Aliased for contract clarity.
 */
export type ImportToken = string;

/**
 * The previewed batch held server-side for confirmation.
 */
export interface StatementImportSession {
  /** Session id; also serves as the Import_Token. */
  id: string;
  /** Owning user (all access is scoped to this user). */
  userId: string;
  /** Session status (idempotency state machine). */
  status: ImportSessionStatus;
  /** Detected bank. */
  bankId: BankId;
  /** Statement-level metadata (no per-transaction duplication). */
  statementMetadata: StatementMetadata;
  /** The previewed rows (so confirmation does not re-parse). */
  previewTransactions: PreviewTransaction[];
  /** The validation result for this batch. */
  validationReport: ValidationReport;
  /** Creation timestamp. */
  createdAt: Date;
  /** Expiry timestamp (short TTL). */
  expiresAt: Date;
  /** Set once confirmation completes. */
  confirmedAt?: Date;
  /** Stored original confirmation result (returned on idempotent replay). */
  confirmationResult?: StatementConfirmResult;
}
