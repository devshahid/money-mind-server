/**
 * Bank Statement PDF Import — IDFC FIRST Bank parser (Task 10a).
 *
 * Parses an ALREADY-SELECTED IDFC FIRST statement's ExtractedDocument into
 * RawTransactionRow[]. IDFC-specific knowledge lives here only.
 *
 * LAYOUT (derived from a real 73-page IDFC statement, never invented):
 *   - Each transaction row STARTS with a leading `DD-Mmm-YYYY` transaction date
 *     (x ≈ 35), followed by a `DD-Mmm-YYYY` value date (x ≈ 114), a Particulars
 *     cell (x ≈ 193), and the amount + balance money cells.
 *   - Particulars are MULTI-LINE: the descriptive text continues on the lines
 *     BELOW the date-line (also at x ≈ 193) until the next date-line begins.
 *     The full narration = date-line particulars + those continuation lines.
 *   - Money columns, distinguished by each cell's RIGHT edge (right-aligned):
 *       Debit   → right edge ≈ 419
 *       Credit  → right edge ≈ 498
 *       Balance → right edge ≈ 577  (present on every transaction row)
 *   - Footer/header lines (e.g. "REGISTERED OFFICE ...", page summaries) do not
 *     start with a date and their continuation text sits at other x positions,
 *     so the date-boundary rule excludes them.
 */

import type { ExtractedDocument, ExtractedLine, ExtractedTextCell } from '../../statement/types';
import type { BankParser, RawTransactionRow } from '../types';
import { idfcFirstDefinition } from './definition';
import { scoreSignals } from '../../statement/detector/signals';

/** Column x-band right-edge boundaries (PDF units), from the real statement. */
export interface IdfcColumnBands {
  debitRightMax: number;
  creditRightMax: number;
  balanceRightMax: number;
}

export const DEFAULT_IDFC_COLUMN_BANDS: IdfcColumnBands = {
  debitRightMax: 430,
  creditRightMax: 520,
  balanceRightMax: 590,
};

/** Continuation lines belong to the Particulars column (x roughly here). */
const PARTICULARS_X_MIN = 150;
const PARTICULARS_X_MAX = 360;

const IDFC_DATE = /^(\d{2}-[A-Za-z]{3}-\d{4})\b/;
const MONEY_TOKEN = /^\d{1,3}(?:,\d{2,3})*\.\d{2}$/;

const rightEdge = (cell: ExtractedTextCell): number => cell.x + cell.width;
const startsWithDate = (line: ExtractedLine): boolean => IDFC_DATE.test(line.text.trim());
const moneyCells = (line: ExtractedLine): ExtractedTextCell[] =>
  line.cells.filter((c) => MONEY_TOKEN.test(c.text.trim()));
const cleanMoney = (raw: string): string => raw.replace(/,/g, '').trim();

/** Non-money, non-date cells of the date-line that sit in the Particulars band. */
const particularsFromDateLine = (line: ExtractedLine): string => {
  const parts: string[] = [];
  for (const cell of line.cells) {
    const t = cell.text.trim();
    if (!t) continue;
    if (IDFC_DATE.test(t)) continue;
    if (MONEY_TOKEN.test(t)) continue;
    parts.push(t);
  }
  return parts.join(' ').trim();
};

/** Is a line a Particulars continuation line (indented into the particulars band, no leading date)? */
const isContinuation = (line: ExtractedLine): boolean => {
  if (startsWithDate(line)) return false;
  if (line.cells.length === 0) return false;
  const first = line.cells.find((c) => c.text.trim().length > 0);
  if (!first) return false;
  return first.x >= PARTICULARS_X_MIN && first.x <= PARTICULARS_X_MAX;
};

/** Classify money cells into { debit, credit, balance } by right-edge band. */
const classifyAmounts = (
  cells: ExtractedTextCell[],
  bands: IdfcColumnBands
): { debit?: string; credit?: string; balance?: string } => {
  if (cells.length === 0) return {};
  const sorted = [...cells].sort((a, b) => rightEdge(a) - rightEdge(b));
  const balance = cleanMoney(sorted[sorted.length - 1].text);
  const amountCell = sorted.length >= 2 ? sorted[sorted.length - 2] : undefined;
  if (!amountCell) return { balance };
  const r = rightEdge(amountCell);
  if (r <= bands.debitRightMax) return { debit: cleanMoney(amountCell.text), balance };
  if (r <= bands.creditRightMax) return { credit: cleanMoney(amountCell.text), balance };
  return { balance };
};

/**
 * Parse an IDFC FIRST ExtractedDocument into raw transaction rows, merging the
 * multi-line Particulars for each row.
 */
export const parseIdfcFirst = (
  document: ExtractedDocument,
  bands: IdfcColumnBands = DEFAULT_IDFC_COLUMN_BANDS
): RawTransactionRow[] => {
  const rows: RawTransactionRow[] = [];

  // Flatten to a page-ordered list of lines, remembering the page of each.
  const allLines: Array<{ line: ExtractedLine; page: number }> = [];
  for (const page of document.pages) {
    for (const line of page.lines) allLines.push({ line, page: page.pageNumber });
  }

  for (let i = 0; i < allLines.length; i++) {
    const { line, page } = allLines[i];
    if (!startsWithDate(line)) continue;

    const dates = line.text.trim().match(new RegExp(IDFC_DATE.source, 'g'));
    const money = moneyCells(line);
    if (money.length === 0) continue; // a date-led line without money is not a txn

    const { debit, credit, balance } = classifyAmounts(money, bands);

    // Merge Particulars: date-line particulars + following continuation lines.
    const narrationParts: string[] = [];
    const head = particularsFromDateLine(line);
    if (head) narrationParts.push(head);
    let j = i + 1;
    while (j < allLines.length && isContinuation(allLines[j].line)) {
      narrationParts.push(allLines[j].line.text.trim());
      j++;
    }
    const narration = narrationParts.join(' ').replace(/\s+/g, ' ').trim();

    const row: RawTransactionRow = {
      date: dates ? dates[0] : undefined,
      narration,
      sourcePage: page,
    };
    if (dates && dates[1]) row.valueDate = dates[1];
    if (debit) row.debit = debit;
    if (credit) row.credit = credit;
    if (balance) row.balance = balance;

    rows.push(row);
    // Skip the continuation lines we just consumed.
    i = j - 1;
  }

  return rows;
};

export const idfcFirstParser: BankParser = {
  bankId: 'idfc_first',
  definition: idfcFirstDefinition,
  detect: (document: ExtractedDocument): number =>
    scoreSignals(document, idfcFirstDefinition.detectionSignals),
  parse: (document: ExtractedDocument): RawTransactionRow[] => parseIdfcFirst(document),
};
