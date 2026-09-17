/**
 * Bank Statement PDF Import — HDFC Bank parser (Task 10b).
 *
 * Parses an ALREADY-SELECTED HDFC statement's ExtractedDocument into
 * RawTransactionRow[]. HDFC-specific knowledge lives here only.
 *
 * LAYOUT (derived from a real HDFC statement, never invented):
 *   - Each transaction row STARTS with a leading `DD/MM/YY` date (x ≈ 34),
 *     followed by Narration (x ≈ 68), a Chq./Ref.No. token (x ≈ 293), a
 *     `DD/MM/YY` Value Date (x ≈ 362), then the amount + Closing Balance.
 *   - Narration is MULTI-LINE: continuation text sits below at x ≈ 68 until the
 *     next date-line begins.
 *   - Money columns, distinguished by each cell's RIGHT edge (right-aligned):
 *       Withdrawal → right edge ≈ 470
 *       Deposit    → right edge ≈ 548
 *       Balance    → right edge ≈ 627  (present on every transaction row)
 *   - Header/footer lines ("Page No .:", the column header, summary totals) do
 *     not start with a `DD/MM/YY` date, so the date-boundary rule excludes them.
 */

import type { ExtractedDocument, ExtractedLine, ExtractedTextCell } from '../../statement/types';
import type { BankParser, RawTransactionRow } from '../types';
import { hdfcDefinition } from './definition';
import { scoreSignals } from '../../statement/detector/signals';

export interface HdfcColumnBands {
  withdrawalRightMax: number;
  depositRightMax: number;
  balanceRightMax: number;
}

export const DEFAULT_HDFC_COLUMN_BANDS: HdfcColumnBands = {
  withdrawalRightMax: 500,
  depositRightMax: 580,
  balanceRightMax: 660,
};

/** Continuation lines sit in the Narration column band. */
const NARRATION_X_MIN = 55;
const NARRATION_X_MAX = 200;

const HDFC_DATE = /^(\d{2}\/\d{2}\/\d{2})\b/;
const HDFC_DATE_G = /\d{2}\/\d{2}\/\d{2}/g;
const MONEY_TOKEN = /^\d{1,3}(?:,\d{2,3})*\.\d{2}$/;
/** A Chq./Ref.No. token: a long run of digits (e.g. 16-digit UPI ref). */
const REF_TOKEN = /^\d{9,}$/;

const rightEdge = (c: ExtractedTextCell): number => c.x + c.width;
const startsWithDate = (l: ExtractedLine): boolean => HDFC_DATE.test(l.text.trim());
const moneyCells = (l: ExtractedLine): ExtractedTextCell[] =>
  l.cells.filter((c) => MONEY_TOKEN.test(c.text.trim()));
const cleanMoney = (raw: string): string => raw.replace(/,/g, '').trim();

const isContinuation = (l: ExtractedLine): boolean => {
  if (startsWithDate(l)) return false;
  const first = l.cells.find((c) => c.text.trim().length > 0);
  if (!first) return false;
  return first.x >= NARRATION_X_MIN && first.x <= NARRATION_X_MAX;
};

/** Narration cells on the date-line: exclude the date(s), ref token, and money. */
const narrationFromDateLine = (line: ExtractedLine): string => {
  const parts: string[] = [];
  for (const cell of line.cells) {
    const t = cell.text.trim();
    if (!t) continue;
    if (HDFC_DATE.test(t)) continue;
    if (MONEY_TOKEN.test(t)) continue;
    if (REF_TOKEN.test(t)) continue;
    parts.push(t);
  }
  return parts.join(' ').trim();
};

/** The Chq./Ref.No. token on the date-line, if present. */
const refFromDateLine = (line: ExtractedLine): string | undefined => {
  const ref = line.cells.find((c) => REF_TOKEN.test(c.text.trim()));
  return ref ? ref.text.trim() : undefined;
};

const classifyAmounts = (
  cells: ExtractedTextCell[],
  bands: HdfcColumnBands
): { debit?: string; credit?: string; balance?: string } => {
  if (cells.length === 0) return {};
  const sorted = [...cells].sort((a, b) => rightEdge(a) - rightEdge(b));
  const balance = cleanMoney(sorted[sorted.length - 1].text);
  const amountCell = sorted.length >= 2 ? sorted[sorted.length - 2] : undefined;
  if (!amountCell) return { balance };
  const r = rightEdge(amountCell);
  if (r <= bands.withdrawalRightMax) return { debit: cleanMoney(amountCell.text), balance };
  if (r <= bands.depositRightMax) return { credit: cleanMoney(amountCell.text), balance };
  return { balance };
};

export const parseHdfc = (
  document: ExtractedDocument,
  bands: HdfcColumnBands = DEFAULT_HDFC_COLUMN_BANDS
): RawTransactionRow[] => {
  const rows: RawTransactionRow[] = [];

  const allLines: Array<{ line: ExtractedLine; page: number }> = [];
  for (const page of document.pages) {
    for (const line of page.lines) allLines.push({ line, page: page.pageNumber });
  }

  for (let i = 0; i < allLines.length; i++) {
    const { line, page } = allLines[i];
    if (!startsWithDate(line)) continue;

    const money = moneyCells(line);
    if (money.length === 0) continue;

    const dates = line.text.trim().match(HDFC_DATE_G);
    const { debit, credit, balance } = classifyAmounts(money, bands);
    const ref = refFromDateLine(line);

    const narrationParts: string[] = [];
    const head = narrationFromDateLine(line);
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
    if (ref) row.referenceNumber = ref;
    if (debit) row.debit = debit;
    if (credit) row.credit = credit;
    if (balance) row.balance = balance;

    rows.push(row);
    i = j - 1;
  }

  return rows;
};

export const hdfcParser: BankParser = {
  bankId: 'hdfc',
  definition: hdfcDefinition,
  detect: (document: ExtractedDocument): number =>
    scoreSignals(document, hdfcDefinition.detectionSignals),
  parse: (document: ExtractedDocument): RawTransactionRow[] => parseHdfc(document),
};
