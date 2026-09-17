/**
 * Bank Statement PDF Import — Standard Chartered definition (Task 10c).
 *
 * Detection signals from a REAL Standard Chartered statement (feasibility spike),
 * never invented:
 *   - IFSC prefix `SCBL` (e.g. "IFSC : SCBL0036091").
 *   - Title "ACCOUNT STATEMENT".
 *   - Column header "Value" "Date" "Description" "Cheque" "Deposit"
 *     "Withdrawal" "Balance".
 */

import type { BankDefinition } from '../types';

export const standardCharteredDefinition: BankDefinition = {
  bankId: 'standard_chartered',
  displayName: 'Standard Chartered',
  detectionSignals: {
    ifscPrefix: 'SCBL',
    titleKeywords: ['account statement'],
    columnHeaderKeywords: ['description', 'deposit', 'withdrawal', 'balance'],
  },
};
