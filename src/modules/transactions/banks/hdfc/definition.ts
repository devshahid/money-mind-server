/**
 * Bank Statement PDF Import — HDFC Bank definition (Task 10b).
 *
 * Detection signals from a REAL HDFC statement (feasibility spike), never invented:
 *   - IFSC prefix `HDFC` (e.g. "RTGS/NEFT IFSC: HDFC0003692").
 *   - Title "Statement of account" and the HDFC-specific "Page No .:" marker.
 *   - Column header "Narration", "Chq./Ref.No.", "Withdrawal Amt.",
 *     "Deposit Amt.", "Closing Balance".
 */

import type { BankDefinition } from '../types';

export const hdfcDefinition: BankDefinition = {
  bankId: 'hdfc',
  displayName: 'HDFC Bank',
  detectionSignals: {
    ifscPrefix: 'HDFC',
    titleKeywords: ['statement of account', 'page no'],
    columnHeaderKeywords: ['narration', 'withdrawal amt', 'deposit amt', 'closing balance'],
  },
};
