/**
 * Bank Statement PDF Import — IDFC FIRST Bank definition (Task 10a).
 *
 * Detection signals derived from a REAL IDFC FIRST statement (feasibility spike),
 * never invented:
 *   - IFSC prefix `IDFB` (e.g. "IFSC : IDFB0060304").
 *   - Title "STATEMENT OF ACCOUNT".
 *   - Column header tokens "Value Date", "Particulars", "Debit", "Credit",
 *     "Balance" (the header is split across lines but these tokens are present).
 */

import type { BankDefinition } from '../types';

export const idfcFirstDefinition: BankDefinition = {
  bankId: 'idfc_first',
  displayName: 'IDFC FIRST Bank',
  detectionSignals: {
    ifscPrefix: 'IDFB',
    titleKeywords: ['statement of account'],
    columnHeaderKeywords: ['value date', 'particulars', 'debit', 'credit', 'balance'],
  },
};
