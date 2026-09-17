/**
 * Shared transaction dedup hash — Task 8.
 *
 * Locks the hash format (stored on TransactionLogs.hashMap and compared across
 * every existing user record) so a refactor or a new source cannot silently
 * change it. Reproduces the original inline algorithm independently and asserts
 * equality.
 */

import { createTransactionHash } from '../utils/hashMap';
import type { ITransactionPayload } from '../models/transaction-logs.model';

/** Independent re-implementation of the ORIGINAL inline algorithm (pre-extraction). */
const legacyHash = (log: ITransactionPayload): string => {
  const norm = (v: unknown) =>
    (v ?? '')
      .toString()
      .trim()
      .replace(/[^a-z0-9]/gi, '')
      .toLowerCase();
  return `${norm(log.date)}-${norm(log.narration)}-${norm(log.refNumber)}-${norm(
    log.depositAmount
  )}-${norm(log.withdrawlAmount)}`;
};

const payload = (over: Partial<ITransactionPayload>): ITransactionPayload => ({
  closingBalance: 0,
  date: '',
  depositAmount: '',
  narration: '',
  refNumber: '',
  valueDate: '',
  withdrawlAmount: '',
  isCash: false,
  ...over,
});

describe('Task 8 — shared transaction dedup hash', () => {
  it('matches the legacy inline algorithm for a debit row', () => {
    const p = payload({
      date: '18-06-2025',
      narration: 'DEBIT CARD FEES',
      withdrawlAmount: '199.00',
      refNumber: 'REF-123',
    });
    expect(createTransactionHash(p)).toBe(legacyHash(p));
  });

  it('matches the legacy inline algorithm for a credit row', () => {
    const p = payload({ date: '04-08-2025', narration: 'UPI REC', depositAmount: '23,000.00' });
    expect(createTransactionHash(p)).toBe(legacyHash(p));
  });

  it('produces the documented field order and normalization', () => {
    const p = payload({
      date: '18-06-2025',
      narration: 'ACME  Corp!!',
      refNumber: 'r/1',
      depositAmount: '1,000.00',
      withdrawlAmount: '',
    });
    // date-narration-refNumber-deposit-withdrawal, alnum-only, lowercased.
    expect(createTransactionHash(p)).toBe('18062025-acmecorp-r1-100000-');
  });

  it('treats missing optional fields as empty segments', () => {
    const p = payload({ date: '01-01-2025', narration: 'x', withdrawlAmount: '5.00' });
    expect(createTransactionHash(p)).toBe('01012025-x--' + '-' + '500');
  });

  it('is stable/deterministic for identical input', () => {
    const p = payload({ date: '01-01-2025', narration: 'same', withdrawlAmount: '5.00' });
    expect(createTransactionHash(p)).toBe(createTransactionHash({ ...p }));
  });
});
