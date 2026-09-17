/**
 * Bank Statement PDF Import — DCB Bank definition (Task 5).
 *
 * Detection signals derived from a REAL DCB statement (feasibility spike output),
 * never invented:
 *   - IFSC prefix `DCBL` (e.g. "IFSC : DCBL0000212").
 *   - Title/header line "STATEMENT OF ACCOUNT DCB BANK".
 *   - Transaction table column header
 *     "Date* Transaction Details Cheque Withdrawals Deposits Balance".
 *
 * This file is the SINGLE place DCB identity/config lives; the detector and the
 * (later) DCB parser both read from here. No parsing logic in the definition.
 */

import type { BankDefinition } from '../types';

export const dcbDefinition: BankDefinition = {
  bankId: 'dcb',
  displayName: 'DCB Bank',
  detectionSignals: {
    ifscPrefix: 'DCBL',
    titleKeywords: ['statement of account', 'dcb bank'],
    columnHeaderKeywords: ['transaction details', 'withdrawals', 'deposits', 'balance'],
  },
};
