/**
 * Bank Statement PDF Import — Statement_Metadata assembly (Task 7).
 *
 * Extracts statement-level facts (IFSC, account number, statement period,
 * opening/closing balance) from an ExtractedDocument's header text and returns a
 * `StatementMetadata` (Requirement 10, 11). These live ONCE per import — never
 * duplicated onto each CanonicalTransaction.
 *
 * SECURITY: the account number is ALWAYS masked before it leaves this module
 * (Requirement 10.3 / 11.3); the full number is never stored or returned.
 *
 * The extraction uses generic, label-based patterns (e.g. "IFSC : XXXX",
 * "Statement Period : ... To ...") that are common across Indian bank
 * statements; per-bank quirks can be layered on later without changing the
 * canonical/metadata contracts.
 */

import type { ExtractedDocument } from '../types/extracted-document';
import type { StatementMetadata } from '../types/statement-metadata';
import type { BankId } from '../../banks/types';
import { common } from '../../../../utils/common';

/** Inputs the assembler needs beyond the document itself. */
export interface StatementMetadataInput {
  bankId: BankId;
  document: ExtractedDocument;
  /** File size in bytes (from intake). */
  sizeBytes: number;
  /** Parser version string, for diagnostics/regression. */
  parserVersion: string;
  /**
   * How many leading pages to scan for header facts. Statement identity/period
   * live on the first page(s); default keeps it cheap on large statements.
   */
  headerScanPages?: number;
}

const DEFAULT_HEADER_SCAN_PAGES = 2;

/** Join the header lines of the first N pages into one searchable blob. */
const headerText = (document: ExtractedDocument, pages: number): string => {
  const scanned = document.pages.slice(0, Math.max(1, pages));
  const lines: string[] = [];
  for (const page of scanned) {
    for (const line of page.lines) {
      if (line.text) lines.push(line.text);
    }
  }
  return lines.join('\n');
};

/**
 * Mask an account number, revealing only the last 4 characters:
 *   "21214800000259" → "**********0259". A short number is fully masked.
 */
export const maskAccountNumber = (raw: string): string => {
  const cleaned = raw.replace(/\s+/g, '');
  if (cleaned.length <= 4) return '*'.repeat(cleaned.length);
  return '*'.repeat(cleaned.length - 4) + cleaned.slice(-4);
};

/** Parse an Indian-grouped money token to a number, or null. */
const parseMoney = (token: string | undefined): number | undefined => {
  if (!token) return undefined;
  const n = Number(token.replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : undefined;
};

/** First capture group of the first matching pattern, trimmed. */
const firstMatch = (text: string, patterns: RegExp[]): string | undefined => {
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) return m[1].trim();
  }
  return undefined;
};

/**
 * Assemble StatementMetadata from the extracted document.
 *
 * Every field except `bankId`, `sourceType`, `file`, and `parserVersion` is
 * optional and populated only when found in the header (Requirement 10.1).
 */
export const assembleStatementMetadata = (input: StatementMetadataInput): StatementMetadata => {
  const { bankId, document, sizeBytes, parserVersion } = input;
  const text = headerText(document, input.headerScanPages ?? DEFAULT_HEADER_SCAN_PAGES);

  const ifsc = firstMatch(text, [/\bIFSC\s*[:#]?\s*([A-Z]{4}0[A-Z0-9]{6})\b/i]);

  // Account number: prefer an explicit "Account Number <digits>" label; the raw
  // number is masked immediately and the unmasked value is never retained.
  const accountRaw = firstMatch(text, [
    /Account\s*Number\s*[:#]?\s*([0-9]{6,})/i,
    /A\/?C\s*(?:No\.?|Number)\s*[:#]?\s*([0-9]{6,})/i,
  ]);

  const periodStartRaw = firstMatch(text, [
    /Statement\s*Period\s*[:#]?\s*([0-9]{2}[-/][0-9]{2}[-/][0-9]{2,4})/i,
  ]);
  const periodEndRaw = firstMatch(text, [
    /Statement\s*Period\s*[:#]?\s*[0-9]{2}[-/][0-9]{2}[-/][0-9]{2,4}\s*(?:To|-|–|—)\s*([0-9]{2}[-/][0-9]{2}[-/][0-9]{2,4})/i,
  ]);

  // Require the amount on the SAME line, immediately after the label. Using
  // `[^\S\n]*` (same-line whitespace, not newlines) prevents a bare multi-column
  // header like "Opening Balance Total Debit Total Credit Closing Balance"
  // from matching the value on a following line (which would mis-read the
  // closing balance as the opening value). `[^\S\n]+` after the label ensures
  // "Opening Balance" is not immediately followed by another word ("Total"),
  // so a header row is not treated as a labelled value.
  const openingRaw = firstMatch(text, [
    /Opening[^\S\n]+Balance[^\S\n]*[:#]?[^\S\n]*([0-9][0-9,]*\.[0-9]{2})/i,
  ]);
  const closingRaw = firstMatch(text, [
    /Closing[^\S\n]+Balance[^\S\n]*[:#]?[^\S\n]*([0-9][0-9,]*\.[0-9]{2})/i,
  ]);

  const metadata: StatementMetadata = {
    bankId,
    sourceType: 'pdf',
    file: { pageCount: document.pages.length, sizeBytes },
    parserVersion,
  };

  if (accountRaw) metadata.accountNumberMasked = maskAccountNumber(accountRaw);
  if (ifsc) metadata.ifsc = ifsc.toUpperCase();

  const start = periodStartRaw ? common.parseFlexibleDate(periodStartRaw) : null;
  const end = periodEndRaw ? common.parseFlexibleDate(periodEndRaw) : null;
  if (start) metadata.statementPeriodStart = start;
  if (end) metadata.statementPeriodEnd = end;

  const opening = parseMoney(openingRaw);
  const closing = parseMoney(closingRaw);
  if (opening !== undefined) metadata.openingBalance = opening;
  if (closing !== undefined) metadata.closingBalance = closing;

  return metadata;
};
