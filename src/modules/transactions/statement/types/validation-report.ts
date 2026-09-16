/**
 * Bank Statement PDF Import — Validation_Report (Task 1).
 *
 * Output of the Transaction_Validator (Requirement 14). Distinguishes a
 * document-level HARD failure (`failed` ⇒ no usable Import_Token, no preview for
 * confirmation) from `warnings` (importable only after explicit user review) and
 * `ok`.
 *
 * Types only — no validation logic here (that is a later task).
 */

/**
 * Document-level classification.
 *  - `ok`       — safe to import.
 *  - `warnings` — importable ONLY after explicit user review.
 *  - `failed`   — HARD failure; MUST NOT be imported and no Import_Token is issued.
 */
export type ValidationClassification = 'ok' | 'warnings' | 'failed';

/**
 * Per-row validation status.
 *
 * INVARIANT (Requirement 1.7): there is NO row-level `failed`. A document-level
 * HARD failure yields parse status `validation_failed` with no session/token, so
 * a Preview_Transaction is only ever created for `ok`/`warnings` documents and is
 * never presented for confirmation with a failed row status.
 */
export type RowValidationStatus = 'ok' | 'warning';

/** Per-row validation detail, keyed externally by Preview_Transaction.rowId. */
export interface RowValidationDetail {
  validationStatus: RowValidationStatus;
  /** User-safe, non-sensitive flags (e.g. 'duplicate', 'reconciliation_warning'). */
  flags: string[];
}

/**
 * The validation result for a parsed statement.
 */
export interface ValidationReport {
  /** Document-level classification. */
  classification: ValidationClassification;
  /**
   * Whether balance reconciliation was possible (running and/or opening+closing
   * balances available). When false, reconciliation is NOT used to fail the
   * import; structural/completeness checks are used instead (Requirement 14.5–14.6).
   */
  reconciliationAvailable: boolean;
  /** User-safe, non-sensitive human-readable reasons. */
  reasons: string[];
  /** Per-row detail keyed by Preview_Transaction.rowId. */
  perRow: Record<string, RowValidationDetail>;
}
