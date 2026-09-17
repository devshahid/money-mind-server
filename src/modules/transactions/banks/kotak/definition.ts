/**
 * Bank Statement PDF Import — Kotak Mahindra Bank definition (Task 10e).
 *
 * Detection signals from a REAL Kotak statement (feasibility spike), never invented:
 *   - IFSC prefix `KKBK` (e.g. "IFSC Code KKBK0000132").
 *   - Title "Account Statement" / "Savings Account Transactions".
 *   - Column header "Description", "Withdrawal (Dr.)", "Deposit (Cr.)", "Balance",
 *     with the distinctive leading "#" row-number column.
 */

import type { BankDefinition } from '../types';

export const kotakDefinition: BankDefinition = {
  bankId: 'kotak',
  displayName: 'Kotak Mahindra Bank',
  detectionSignals: {
    ifscPrefix: 'KKBK',
    titleKeywords: ['account statement', 'savings account transactions'],
    columnHeaderKeywords: ['description', 'withdrawal (dr.)', 'deposit (cr.)', 'balance'],
  },
};
