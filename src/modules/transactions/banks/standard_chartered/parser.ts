/**
 * Bank Statement PDF Import — Standard Chartered parser (Task 10c) — the hardest.
 *
 * Parses an ALREADY-SELECTED Standard Chartered statement into RawTransactionRow[].
 * SC-specific knowledge lives here only.
 *
 * LAYOUT (derived from a real SC statement, never invented):
 *   - Dates are `Mmm DD` with NO year (e.g. "Feb 02"). The year is INFERRED from
 *     the statement period ("STATEMENT DATE : 01 Feb 2026 To 02 Jun 2026"),
 *     handling a Dec→Jan rollover: months >= the start month use the start year,
 *     months that wrap past December use the following year.
 *   - Two date cells: Transaction Date (x ≈ 39) and Value Date (x ≈ 81). SC
 *     BLANKS the transaction date on a same-day row (only the value date at
 *     x ≈ 81 is printed); such a row inherits the previous row's transaction date
 *     — these are DISTINCT transactions, not continuations.
 *   - Description (x ≈ 119) spans multiple continuation lines below.
 *   - Money columns by RIGHT edge: Deposit ≈ 431, Withdrawal ≈ 503, Balance ≈ 563.
 *   - Excluded: per-page "Balance Brought Forward ..." (running carry, not a txn)
 *     and the final "Total ..." line.
 */

import type { ExtractedDocument, ExtractedLine, ExtractedTextCell } from '../../statement/types';
import type { BankParser, RawTransactionRow } from '../types';
import { standardCharteredDefinition } from './definition';
import { scoreSignals } from '../../statement/detector/signals';

export interface ScColumnBands {
  /** Transaction-date cell left-x upper bound (cells left of this are the primary date). */
  primaryDateXMax: number;
  depositRightMax: number;
  withdrawalRightMax: number;
  balanceRightMax: number;
}

export const DEFAULT_SC_COLUMN_BANDS: ScColumnBands = {
  primaryDateXMax: 70,
  depositRightMax: 460,
  withdrawalRightMax: 520,
  balanceRightMax: 590,
};

const DESCRIPTION_X_MIN = 110;
const DESCRIPTION_X_MAX = 200;

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/** A `Mmm DD` date token (e.g. "Feb 02"). */
const SC_DATE = /^([A-Za-z]{3})\s+(\d{1,2})$/;
const MONEY_TOKEN = /^-?\d{1,3}(?:,\d{2,3})*\.\d{2}$/;

const rightEdge = (c: ExtractedTextCell): number => c.x + c.width;
const cleanMoney = (raw: string): string => raw.replace(/,/g, '').trim();

/** Statement period, used for year inference. */
interface StatementPeriod {
  startMonth: number;
  startYear: number;
  endYear: number;
}

/** Extract the statement period from the header ("... : 01 Feb 2026 To 02 Jun 2026"). */
const extractPeriod = (document: ExtractedDocument): StatementPeriod | undefined => {
  const header = document.pages[0]?.lines.map((l) => l.text).join('\n') ?? '';
  const m = header.match(
    /(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})\s+To\s+(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/i
  );
  if (!m) return undefined;
  const startMonth = MONTHS[m[2].toLowerCase()];
  const startYear = Number(m[3]);
  const endYear = Number(m[6]);
  if (!startMonth) return undefined;
  return { startMonth, startYear, endYear };
};

/**
 * Resolve a `Mmm DD` token to a `DD-MMM-YYYY` string (an accepted
 * parseFlexibleDate format), inferring the year from the statement period with
 * Dec→Jan rollover: months at/after the start month belong to the start year;
 * months that have wrapped past the period start use the end year.
 */
const resolveDate = (
  monthAbbr: string,
  day: string,
  period?: StatementPeriod
): string | undefined => {
  const month = MONTHS[monthAbbr.toLowerCase()];
  if (!month) return undefined;
  const dd = day.padStart(2, '0');
  const mmm = monthAbbr[0].toUpperCase() + monthAbbr.slice(1, 3).toLowerCase();
  if (!period) {
    // No period context: emit without a reliable year is unsafe → skip inference.
    return undefined;
  }
  const year = month >= period.startMonth ? period.startYear : period.endYear;
  return `${dd}-${mmm}-${year}`;
};

const isMoney = (t: string): boolean => MONEY_TOKEN.test(t.trim());
const isScDate = (t: string): boolean => SC_DATE.test(t.trim());

/** True when a line is a transaction row (has a value-date cell, a description, and ≥2 money cells). */
const isTransactionLine = (line: ExtractedLine): boolean => {
  const text = line.text.trim();
  if (/^Balance Brought Forward/i.test(text) || /^Total\b/i.test(text)) return false;
  const hasDate = line.cells.some((c) => isScDate(c.text));
  const hasDesc = line.cells.some(
    (c) =>
      c.x >= DESCRIPTION_X_MIN && c.x <= DESCRIPTION_X_MAX && c.text.trim() && !isScDate(c.text)
  );
  const moneyCount = line.cells.filter((c) => isMoney(c.text)).length;
  return hasDate && hasDesc && moneyCount >= 2;
};

/** A continuation (description) line: no date, first cell in the description band. */
const isContinuation = (line: ExtractedLine): boolean => {
  const text = line.text.trim();
  if (/^Balance Brought Forward/i.test(text) || /^Total\b/i.test(text)) return false;
  if (line.cells.some((c) => isScDate(c.text))) return false;
  if (line.cells.some((c) => isMoney(c.text))) return false;
  const first = line.cells.find((c) => c.text.trim().length > 0);
  if (!first) return false;
  return first.x >= DESCRIPTION_X_MIN && first.x <= DESCRIPTION_X_MAX;
};

const classifyAmounts = (
  cells: ExtractedTextCell[],
  bands: ScColumnBands
): { debit?: string; credit?: string; balance?: string } => {
  if (cells.length === 0) return {};
  const sorted = [...cells].sort((a, b) => rightEdge(a) - rightEdge(b));
  const balance = cleanMoney(sorted[sorted.length - 1].text);
  const amountCell = sorted.length >= 2 ? sorted[sorted.length - 2] : undefined;
  if (!amountCell) return { balance };
  const r = rightEdge(amountCell);
  if (r <= bands.depositRightMax) return { credit: cleanMoney(amountCell.text), balance };
  if (r <= bands.withdrawalRightMax) return { debit: cleanMoney(amountCell.text), balance };
  return { balance };
};

/**
 * Resolve the row's transaction date: prefer a primary-date cell (x below
 * primaryDateXMax); when blank, fall back to the last-seen transaction date
 * (SC same-day row). Returns the raw `Mmm DD` token.
 */
const rowPrimaryDateToken = (line: ExtractedLine, bands: ScColumnBands): string | undefined => {
  const dateCells = line.cells.filter((c) => isScDate(c.text));
  const primary = dateCells.find((c) => c.x <= bands.primaryDateXMax);
  return primary ? primary.text.trim() : undefined;
};

export const parseStandardChartered = (
  document: ExtractedDocument,
  bands: ScColumnBands = DEFAULT_SC_COLUMN_BANDS
): RawTransactionRow[] => {
  const period = extractPeriod(document);
  const rows: RawTransactionRow[] = [];

  const allLines: Array<{ line: ExtractedLine; page: number }> = [];
  for (const page of document.pages) {
    for (const line of page.lines) allLines.push({ line, page: page.pageNumber });
  }

  let lastPrimaryToken: string | undefined;

  for (let i = 0; i < allLines.length; i++) {
    const { line, page } = allLines[i];
    if (!isTransactionLine(line)) continue;

    // Primary (transaction) date: explicit, else inherit the previous row's.
    const primaryToken = rowPrimaryDateToken(line, bands) ?? lastPrimaryToken;
    if (primaryToken) lastPrimaryToken = primaryToken;

    const dateMatch = primaryToken?.match(SC_DATE);
    const date = dateMatch ? resolveDate(dateMatch[1], dateMatch[2], period) : undefined;

    const money = line.cells.filter((c) => isMoney(c.text));
    const { debit, credit, balance } = classifyAmounts(money, bands);

    // Description: cells in the description band on this line + continuation lines.
    const headParts = line.cells
      .filter(
        (c) =>
          c.x >= DESCRIPTION_X_MIN &&
          c.x <= DESCRIPTION_X_MAX &&
          c.text.trim() &&
          !isScDate(c.text) &&
          !isMoney(c.text)
      )
      .map((c) => c.text.trim());
    const parts: string[] = [...headParts];
    let j = i + 1;
    while (j < allLines.length && isContinuation(allLines[j].line)) {
      parts.push(allLines[j].line.text.trim());
      j++;
    }
    const narration = parts.join(' ').replace(/\s+/g, ' ').trim();

    const row: RawTransactionRow = { date, narration, sourcePage: page };
    if (debit) row.debit = debit;
    if (credit) row.credit = credit;
    if (balance) row.balance = balance;

    rows.push(row);
    i = j - 1;
  }

  return rows;
};

export const standardCharteredParser: BankParser = {
  bankId: 'standard_chartered',
  definition: standardCharteredDefinition,
  detect: (document: ExtractedDocument): number =>
    scoreSignals(document, standardCharteredDefinition.detectionSignals),
  parse: (document: ExtractedDocument): RawTransactionRow[] => parseStandardChartered(document),
};
