/**
 * Bank Statement PDF Import — Kotak Mahindra Bank parser (Task 10e).
 *
 * Parses an ALREADY-SELECTED Kotak statement into RawTransactionRow[]. Kotak
 * knowledge lives here only.
 *
 * LAYOUT (derived from a real Kotak statement, never invented):
 *   - Each transaction row STARTS with a `#` row NUMBER (x ≈ 39): a plain integer
 *     in a strict 1..N sequence — the strongest completeness anchor.
 *   - Followed by a `DD Mmm YYYY` Date (x ≈ 73), a Description (x ≈ 119), a
 *     Chq/Ref. No. token (x ≈ 275), then the amount + Balance.
 *   - Money columns by RIGHT edge: Withdrawal ≈ 418, Deposit ≈ 487, Balance ≈ 556.
 *   - Description is MULTI-LINE: continuation text sits below at x ≈ 119 until the
 *     next `#`-numbered line begins.
 *   - Excluded: the "- - Opening Balance - - - 3,692.36" line (its leading cell
 *     is "-", not an integer) and header/footer lines (no leading integer).
 */

import type { ExtractedDocument, ExtractedLine, ExtractedTextCell } from '../../statement/types';
import type { BankParser, RawTransactionRow } from '../types';
import { kotakDefinition } from './definition';
import { scoreSignals } from '../../statement/detector/signals';

export interface KotakColumnBands {
  /** A row-number cell sits left of this x. */
  seqXMax: number;
  withdrawalRightMax: number;
  depositRightMax: number;
  balanceRightMax: number;
}

export const DEFAULT_KOTAK_COLUMN_BANDS: KotakColumnBands = {
  seqXMax: 55,
  withdrawalRightMax: 450,
  depositRightMax: 515,
  balanceRightMax: 590,
};

const DESCRIPTION_X_MIN = 110;
const DESCRIPTION_X_MAX = 260;

const KOTAK_DATE = /\b\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\b/;
const KOTAK_DATE_ANCHOR = /^\d{1,2}\s+[A-Za-z]{3}\s+\d{4}$/;
const MONEY_TOKEN = /^\d{1,3}(?:,\d{2,3})*\.\d{2}$/;
const INT_TOKEN = /^\d+$/;

const rightEdge = (c: ExtractedTextCell): number => c.x + c.width;
const cleanMoney = (raw: string): string => raw.replace(/,/g, '').trim();
const firstCell = (l: ExtractedLine): ExtractedTextCell | undefined =>
  l.cells.find((c) => c.text.trim().length > 0);

/** A row-start line: leading cell is a plain integer (#) in the sequence column. */
const isRowStart = (line: ExtractedLine, bands: KotakColumnBands): boolean => {
  const first = firstCell(line);
  if (!first) return false;
  return INT_TOKEN.test(first.text.trim()) && first.x <= bands.seqXMax;
};

const isContinuation = (line: ExtractedLine, bands: KotakColumnBands): boolean => {
  if (isRowStart(line, bands)) return false;
  const first = firstCell(line);
  if (!first) return false;
  if (MONEY_TOKEN.test(first.text.trim())) return false;
  return first.x >= DESCRIPTION_X_MIN && first.x <= DESCRIPTION_X_MAX;
};

const classifyAmounts = (
  cells: ExtractedTextCell[],
  bands: KotakColumnBands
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

/** Description cells on the row-start line: exclude the #, date, ref, money. */
const descriptionFromRowLine = (line: ExtractedLine): { narration: string; ref?: string } => {
  const parts: string[] = [];
  let ref: string | undefined;
  for (const cell of line.cells) {
    const t = cell.text.trim();
    if (!t) continue;
    if (INT_TOKEN.test(t) && cell.x < 60) continue; // the # sequence number
    if (KOTAK_DATE_ANCHOR.test(t)) continue;
    if (MONEY_TOKEN.test(t)) continue;
    // Chq/Ref tokens (e.g. IMPS-..., UPI-...) sit in the ref column (x ≈ 275).
    if (cell.x >= 265 && cell.x <= 350) {
      ref = t;
      continue;
    }
    parts.push(t);
  }
  return { narration: parts.join(' ').trim(), ref };
};

export const parseKotak = (
  document: ExtractedDocument,
  bands: KotakColumnBands = DEFAULT_KOTAK_COLUMN_BANDS
): RawTransactionRow[] => {
  const rows: RawTransactionRow[] = [];

  const allLines: Array<{ line: ExtractedLine; page: number }> = [];
  for (const page of document.pages) {
    for (const line of page.lines) allLines.push({ line, page: page.pageNumber });
  }

  for (let i = 0; i < allLines.length; i++) {
    const { line, page } = allLines[i];
    if (!isRowStart(line, bands)) continue;

    const money = line.cells.filter((c) => MONEY_TOKEN.test(c.text.trim()));
    if (money.length < 2) continue; // a row needs an amount + balance

    const dateMatch = line.text.match(KOTAK_DATE);
    const { debit, credit, balance } = classifyAmounts(money, bands);
    const { narration: head, ref } = descriptionFromRowLine(line);

    const parts: string[] = [];
    if (head) parts.push(head);
    let j = i + 1;
    while (j < allLines.length && isContinuation(allLines[j].line, bands)) {
      parts.push(allLines[j].line.text.trim());
      j++;
    }
    const narration = parts.join(' ').replace(/\s+/g, ' ').trim();

    const row: RawTransactionRow = {
      date: dateMatch ? dateMatch[0] : undefined,
      narration,
      sourcePage: page,
    };
    if (ref) row.referenceNumber = ref;
    if (debit) row.debit = debit;
    if (credit) row.credit = credit;
    if (balance) row.balance = balance;

    rows.push(row);
    i = j - 1;
  }

  return rows;
};

export const kotakParser: BankParser = {
  bankId: 'kotak',
  definition: kotakDefinition,
  detect: (document: ExtractedDocument): number =>
    scoreSignals(document, kotakDefinition.detectionSignals),
  parse: (document: ExtractedDocument): RawTransactionRow[] => parseKotak(document),
};
