/**
 * Bank Statement PDF Import — Bank_Parser_Registry (Task 5).
 *
 * The SINGLE place a supported bank is registered. Maps `bankId` → its
 * `BankDefinition` and (once built) its `BankParser`. The Bank_Detector reads
 * the definitions to score/select a bank; the orchestrator later looks up the
 * matching parser by the selected `bankId`.
 *
 * A registry entry's `parser` is OPTIONAL so a bank can be registered for
 * DETECTION before its parser exists (Requirement 9.2 — a bank is added
 * incrementally: definition first, then parser + fixtures). A bank that is
 * detected but has no registered parser is surfaced as `unsupported_bank` by the
 * orchestrator (it never fabricates transactions).
 */

import type { BankDefinition, BankId, BankParser } from './types';
import { dcbDefinition } from './dcb/definition';
import { dcbParser } from './dcb/parser';
import { idfcFirstDefinition } from './idfc_first/definition';
import { idfcFirstParser } from './idfc_first/parser';
import { hdfcDefinition } from './hdfc/definition';
import { hdfcParser } from './hdfc/parser';
import { standardCharteredDefinition } from './standard_chartered/definition';
import { standardCharteredParser } from './standard_chartered/parser';
import { sbiDefinition } from './sbi/definition';
import { kotakDefinition } from './kotak/definition';
import { kotakParser } from './kotak/parser';

/** One entry in the registry: identity/config + an optional parser. */
export interface BankRegistryEntry {
  definition: BankDefinition;
  /** Present once the bank's parser is implemented (Task 6+). */
  parser?: BankParser;
}

/**
 * The registered banks. Add a bank by adding its entry here (definition now,
 * parser when ready). DCB is the first registered bank (Task 5/6).
 */
const REGISTRY: Readonly<Record<BankId, BankRegistryEntry>> = {
  dcb: { definition: dcbDefinition, parser: dcbParser },
  idfc_first: { definition: idfcFirstDefinition, parser: idfcFirstParser },
  hdfc: { definition: hdfcDefinition, parser: hdfcParser },
  standard_chartered: {
    definition: standardCharteredDefinition,
    parser: standardCharteredParser,
  },
  // SBI: detection + decryption only — no parser yet (Requirement 12). A detected
  // SBI PDF routes to `unsupported_bank` until a real transaction statement's
  // structure is available; the system never fabricates SBI transactions.
  sbi: { definition: sbiDefinition },
  kotak: { definition: kotakDefinition, parser: kotakParser },
} as unknown as Readonly<Record<BankId, BankRegistryEntry>>;

/** All registered entries (definitions the detector scores against). */
export const getRegistryEntries = (): BankRegistryEntry[] => Object.values(REGISTRY);

/** All registered bank definitions. */
export const getBankDefinitions = (): BankDefinition[] =>
  getRegistryEntries().map((e) => e.definition);

/** Look up a single registry entry by bankId (undefined if not registered). */
export const getRegistryEntry = (bankId: BankId): BankRegistryEntry | undefined =>
  (REGISTRY as Partial<Record<BankId, BankRegistryEntry>>)[bankId];

/** The parser for a bank, if one is registered. */
export const getBankParser = (bankId: BankId): BankParser | undefined =>
  getRegistryEntry(bankId)?.parser;

/** Whether a bank is registered at all (has a definition). */
export const isBankRegistered = (bankId: BankId): boolean => getRegistryEntry(bankId) !== undefined;
