/**
 * Bank Statement PDF Import — Bank_Detector (Task 5).
 *
 * The SOLE component that selects a bank (Requirement 8). It scores every
 * registered `BankDefinition`'s signals against an `ExtractedDocument`, ranks the
 * candidates, and decides one of:
 *   - `selected`        — one clear winner above the min confidence.
 *   - `ambiguous_bank`  — top two candidates too close to call.
 *   - `unsupported_bank`— no candidate reaches the min confidence.
 *
 * Bank parsers do NOT detect; a parser only runs after this detector selects its
 * bank. Thresholds/weights are implementation-time configuration (Requirement 8.6).
 */

import type { ExtractedDocument } from '../types/extracted-document';
import type { BankDefinition, BankId } from '../../banks/types';
import { getBankDefinitions } from '../../banks/registry';
import {
  DEFAULT_DETECTION_THRESHOLDS,
  DEFAULT_DETECTION_WEIGHTS,
  DEFAULT_SCAN_PAGE_LIMIT,
  DetectionThresholds,
  DetectionWeights,
  scoreSignals,
} from './signals';

/** A scored detection candidate. */
export interface BankCandidate {
  bankId: BankId;
  /** Confidence in [0,1]. */
  confidence: number;
}

/** The detector's decision. */
export type BankDetectionOutcome =
  | { outcome: 'selected'; bankId: BankId; confidence: number; candidates: BankCandidate[] }
  | { outcome: 'ambiguous_bank'; candidates: BankCandidate[] }
  | { outcome: 'unsupported_bank'; candidates: BankCandidate[] };

/** Detector configuration (thresholds, weights, scan depth). */
export interface BankDetectorConfig {
  thresholds: DetectionThresholds;
  weights: DetectionWeights;
  scanPageLimit: number;
  /** Optional user-provided hint (bankId) used ONLY as a tie-breaker (Req 8.7). */
  bankHint?: BankId;
}

export const DEFAULT_DETECTOR_CONFIG: BankDetectorConfig = {
  thresholds: DEFAULT_DETECTION_THRESHOLDS,
  weights: DEFAULT_DETECTION_WEIGHTS,
  scanPageLimit: DEFAULT_SCAN_PAGE_LIMIT,
};

/**
 * Score every candidate definition against the document, ranked high→low.
 * Exported for testing/diagnostics; the orchestrator uses `detectBank`.
 */
export const rankCandidates = (
  document: ExtractedDocument,
  definitions: BankDefinition[],
  config: BankDetectorConfig = DEFAULT_DETECTOR_CONFIG
): BankCandidate[] =>
  definitions
    .map((def) => ({
      bankId: def.bankId,
      confidence: scoreSignals(
        document,
        def.detectionSignals,
        config.weights,
        config.scanPageLimit
      ),
    }))
    .sort((a, b) => b.confidence - a.confidence);

/**
 * Detect the issuing bank of an extracted document.
 *
 * @param document    the bank-agnostic extraction result
 * @param config      thresholds/weights/hint (defaults tuned against fixtures)
 * @param definitions the candidate definitions (defaults to the registry)
 */
export const detectBank = (
  document: ExtractedDocument,
  config: BankDetectorConfig = DEFAULT_DETECTOR_CONFIG,
  definitions: BankDefinition[] = getBankDefinitions()
): BankDetectionOutcome => {
  const candidates = rankCandidates(document, definitions, config);

  if (candidates.length === 0 || candidates[0].confidence < config.thresholds.minConfidence) {
    return { outcome: 'unsupported_bank', candidates };
  }

  const top = candidates[0];
  const runnerUp = candidates[1];

  const isAmbiguous =
    runnerUp !== undefined &&
    runnerUp.confidence >= config.thresholds.minConfidence &&
    top.confidence - runnerUp.confidence < config.thresholds.ambiguityMargin;

  if (isAmbiguous) {
    // A user hint may break a genuine tie, but only among the tied leaders and
    // never to override a clear winner (Requirement 8.7).
    if (
      config.bankHint &&
      (top.bankId === config.bankHint || runnerUp.bankId === config.bankHint)
    ) {
      const hinted = top.bankId === config.bankHint ? top : runnerUp;
      return {
        outcome: 'selected',
        bankId: hinted.bankId,
        confidence: hinted.confidence,
        candidates,
      };
    }
    return { outcome: 'ambiguous_bank', candidates };
  }

  return { outcome: 'selected', bankId: top.bankId, confidence: top.confidence, candidates };
};
