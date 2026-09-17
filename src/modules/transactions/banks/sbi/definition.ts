/**
 * Bank Statement PDF Import — State Bank of India definition (Task 10d).
 *
 * DETECTION + DECRYPTION ONLY (Requirement 12). SBI is registered so the system
 * RECOGNISES an SBI PDF and supports its encryption/password flow, but NO
 * transaction parser is registered yet: the only SBI PDF available so far is a
 * profile/summary export (customer profile + account list), NOT a debit/credit
 * transaction ledger. Writing a parser from that would mean inventing rules,
 * which the spec forbids. When a real SBI TRANSACTION statement's extracted
 * structure is available, its parser is added here and wired into the registry.
 *
 * Detection signals derived from the real SBI export (feasibility spike),
 * never invented:
 *   - IFSC prefix `SBIN` (e.g. "IFSC Code SBIN0017732").
 *   - SBI domain markers ("sbi.co.in", "@sbi").
 *
 * A document detected as SBI with no registered parser routes to
 * `unsupported_bank` — the system never fabricates SBI transactions.
 */

import type { BankDefinition } from '../types';

export const sbiDefinition: BankDefinition = {
  bankId: 'sbi',
  displayName: 'State Bank of India',
  detectionSignals: {
    ifscPrefix: 'SBIN',
    titleKeywords: ['sbi.co.in', 'state bank of india'],
    columnHeaderKeywords: [],
  },
};
