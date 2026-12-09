import { getBankDefinitions } from './registry';
import type { BankId } from './types';

const LEGACY_BANK_IDS: Record<string, BankId> = {
  dcb: 'dcb',
  hdfc: 'hdfc',
  idfc: 'idfc_first',
  sbi: 'sbi',
};

const DISPLAY_NAMES_BY_ID = new Map<BankId, string>();
const DISPLAY_NAMES_BY_KEY = new Map<string, string>();

for (const definition of getBankDefinitions()) {
  DISPLAY_NAMES_BY_ID.set(definition.bankId, definition.displayName);
  const key = definition.displayName.trim().replace(/\s+/g, ' ').toLowerCase();
  DISPLAY_NAMES_BY_KEY.set(key, definition.displayName);
}

/** Canonicalize known bank aliases while preserving custom bank names. */
export const normalizeBankName = (bankName: string): string => {
  const trimmed = bankName.trim().replace(/\s+/g, ' ');
  const key = trimmed.toLowerCase();
  const legacyBankId = LEGACY_BANK_IDS[key];

  if (legacyBankId) return DISPLAY_NAMES_BY_ID.get(legacyBankId) ?? trimmed;
  return DISPLAY_NAMES_BY_KEY.get(key) ?? trimmed;
};
