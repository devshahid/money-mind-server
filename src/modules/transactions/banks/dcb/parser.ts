/**
 * Bank Statement PDF Import — DCB Bank parser (Task 6).
 *
 * Parses an ALREADY-SELECTED DCB statement's ExtractedDocument into
 * RawTransactionRow[]. All DCB-specific knowledge lives here; the parser
 * consumes only the ExtractedDocument (+ its own definition) — no PDF bytes, no
 * DB, no detection (Requirement 9.4).
 *
 * LAYOUT (derived from a real DCB statement, never invented):
 *   - Leading transaction date `DD-MM-YYYY` starts each row; all DCB rows are
 *     single-line (no continuation rows interleaved between transactions).
 *   - Columns, distinguished by each money cell's RIGHT edge (amounts are
 *     right-aligned, so the right edge is stable while the left edge drifts):
 *       Withdrawals  → right edge ≈ 360–410
 *       Deposits     → right edge ≈ 440–491
 *       Balance      → right edge ≈ 510–578  (present on every transaction row)
 *   - Each transaction row carries the running Balance plus exactly ONE of
 *     Withdrawal or Deposit; direction is decided by which band that amount
 *     falls in.
 *   - Excluded non-transaction lines: the repeated page header
 *     "STATEMENT OF ACCOUNT DCB BANK", "Opening Balance ...", account-detail
 *     lines, and the footer ("**END OF STATEMENT**", "IMPORTANT INFORMATION",
 *     page numbers, bank address, etc.). These never start with a leading date,
 *     so the date-boundary rule already excludes them; the money-band rule is a
 *     second guard.
 */

import type { ExtractedDocument, ExtractedLine, ExtractedTextCell } from '../../statement/types';
import type { BankParser, RawTransactionRow } from '../types';
import { dcbDefinition } from './definition';
import { scoreSignals } from '../../statement/detector/signals';

/**
 * Column x-band right-edge boundaries in PDF user-space units, from the real
 * statement. A money cell is classified by where its right edge (x + width)
 * falls. Implementation-time configuration (tunable against fixtures).
 */
export interface DcbColumnBands {
  /** Upper bound of the withdrawal column's right edge. */
  withdrawalRightMax: number;
  /** Upper bound of the deposit column's right edge. */
  depositRightMax: number;
  /** Upper bound of the balance column's right edge. */
  balanceRightMax: number;
}

export const DEFAULT_DCB_COLUMN_BANDS: DcbColumnBands = {
  withdrawalRightMax: 420,
  depositRightMax: 505,
  balanceRightMax: 590,
};

/** A leading DCB transaction date: DD-MM-YYYY. */
const DCB_DATE = /^(\d{2}-\d{2}-\d{4})\b/;

/** A money token like 1,26,258.40 or 199.00 (Indian grouping, 2 decimals). */
const MONEY_TOKEN = /^\d{1,3}(?:,\d{2,3})*\.\d{2}$/;

/** Right edge of a cell. */
const rightEdge = (cell: ExtractedTextCell): number => cell.x + cell.width;

/** Is this the leading date cell of a transaction row? */
const startsWithDate = (line: ExtractedLine): boolean => DCB_DATE.test(line.text.trim());

/** Extract the money cells on a line, in left-to-right order. */
const moneyCells = (line: ExtractedLine): ExtractedTextCell[] =>
  line.cells.filter((c) => MONEY_TOKEN.test(c.text.trim()));

/** Normalize an Indian-grouped money string to a plain numeric string (keep as string per RawTransactionRow contract). */
const cleanMoney = (raw: string): string => raw.replace(/,/g, '').trim();

/**
 * Build the narration for a row: all non-date, non-money cells joined, trimmed.
 * DCB rows are single-line, so this is just the descriptive middle of the line.
 */
const buildNarration = (line: ExtractedLine): string => {
  const parts: string[] = [];
  for (const cell of line.cells) {
    const t = cell.text.trim();
    if (!t) continue;
    if (DCB_DATE.test(t)) continue;
    if (MONEY_TOKEN.test(t)) continue;
    parts.push(t);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
};

/**
 * Classify the money cells of a transaction row into { debit, credit, balance }
 * by right-edge band. The rightmost money cell is the running balance; the other
 * is a withdrawal or a deposit depending on its band.
 */
const classifyAmounts = (
  cells: ExtractedTextCell[],
  bands: DcbColumnBands
): { debit?: string; credit?: string; balance?: string } => {
  if (cells.length === 0) return {};

  // Sort by right edge ascending; the last is the balance (rightmost column).
  const sorted = [...cells].sort((a, b) => rightEdge(a) - rightEdge(b));
  const balanceCell = sorted[sorted.length - 1];
  const balance = cleanMoney(balanceCell.text);

  // The remaining money cell (if any) is the transaction amount.
  const amountCell = sorted.length >= 2 ? sorted[sorted.length - 2] : undefined;
  if (!amountCell) return { balance };

  const r = rightEdge(amountCell);
  if (r <= bands.withdrawalRightMax) {
    return { debit: cleanMoney(amountCell.text), balance };
  }
  if (r <= bands.depositRightMax) {
    return { credit: cleanMoney(amountCell.text), balance };
  }
  // An amount sitting in the balance band alongside the balance is unexpected;
  // leave it unclassified so the validator flags the row rather than guessing.
  return { balance };
};

/**
 * Parse a DCB ExtractedDocument into raw transaction rows.
 */
export const parseDcb = (
  document: ExtractedDocument,
  bands: DcbColumnBands = DEFAULT_DCB_COLUMN_BANDS
): RawTransactionRow[] => {
  const rows: RawTransactionRow[] = [];

  for (const page of document.pages) {
    for (const line of page.lines) {
      if (!startsWithDate(line)) continue; // boundary + header/footer/opening guard

      const dateMatch = line.text.trim().match(DCB_DATE);
      if (!dateMatch) continue;

      const money = moneyCells(line);
      // A genuine transaction row has at least the balance; rows with no money
      // token are not transactions (defensive — date-led non-txn lines are rare).
      if (money.length === 0) continue;

      const { debit, credit, balance } = classifyAmounts(money, bands);
      const narration = buildNarration(line);

      const row: RawTransactionRow = {
        date: dateMatch[1],
        narration,
        sourcePage: page.pageNumber,
      };
      if (debit) row.debit = debit;
      if (credit) row.credit = credit;
      if (balance) row.balance = balance;

      rows.push(row);
    }
  }

  return rows;
};

/** The DCB BankParser implementation registered in the Bank_Parser_Registry. */
export const dcbParser: BankParser = {
  bankId: 'dcb',
  definition: dcbDefinition,
  detect: (document: ExtractedDocument): number =>
    scoreSignals(document, dcbDefinition.detectionSignals),
  parse: (document: ExtractedDocument): RawTransactionRow[] => parseDcb(document),
};
