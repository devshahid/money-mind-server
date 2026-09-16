/**
 * Bank Statement PDF Import — Statement_Metadata (Task 1).
 *
 * Statement-level (per-import, once) information. Kept OFF Canonical_Transaction
 * so statement facts are not duplicated on every row (Requirement 11).
 *
 * Types only — no runtime logic.
 */

import type { BankId } from '../../banks/types';

/** How the statement entered the system. PDF import is the only source here. */
export type StatementSourceType = 'pdf';

/** Non-sensitive file-level facts about the uploaded statement. */
export interface StatementFileMetadata {
  /** Number of pages in the PDF. */
  pageCount: number;
  /** File size in bytes. */
  sizeBytes: number;
}

/**
 * Statement-level metadata assembled during normalization and stored on the
 * Statement_Import_Session (never duplicated per transaction).
 *
 * SECURITY: account numbers are ALWAYS masked (e.g. "****0259"); the full
 * account number is never stored (Requirement 11.3).
 */
export interface StatementMetadata {
  /** Stable internal bank identifier. */
  bankId: BankId;
  /** Masked account number (never the full number). */
  accountNumberMasked?: string;
  /** IFSC, when available. */
  ifsc?: string;
  /** Statement period start, when available. */
  statementPeriodStart?: Date;
  /** Statement period end, when available. */
  statementPeriodEnd?: Date;
  /** Opening balance, when the statement exposes it. */
  openingBalance?: number;
  /** Closing balance, when the statement exposes it. */
  closingBalance?: number;
  /** Source of the import (PDF). */
  sourceType: StatementSourceType;
  /** Non-sensitive file metadata. */
  file: StatementFileMetadata;
  /** Version of the parser that produced this result (for diagnostics/regression). */
  parserVersion: string;
}
