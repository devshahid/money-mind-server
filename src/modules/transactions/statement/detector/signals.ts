/**
 * Bank Statement PDF Import — detection signal scoring (Task 5).
 *
 * Bank-agnostic scoring helpers used by the Bank_Detector to score a
 * `BankDefinition`'s `detectionSignals` against an `ExtractedDocument`.
 *
 * This module knows NOTHING about any specific bank — it only knows how to look
 * for an IFSC prefix, title keywords, and column-header keywords in extracted
 * text and turn matches into a confidence contribution. All per-bank specifics
 * live in that bank's `BankDefinition` (Requirement 8, 9).
 *
 * Thresholds and weights here are implementation-time configuration
 * (Requirement 8.6), tuned against fixtures.
 */

import type { ExtractedDocument } from '../types/extracted-document';
import type { BankDetectionSignals } from '../../banks/types';

/**
 * Weight each signal contributes to the [0,1] confidence score. The weights sum
 * to 1 so a bank matching every signal scores 1.0. IFSC is weighted highest
 * because an IFSC prefix is the strongest, least-ambiguous bank fingerprint.
 */
export interface DetectionWeights {
  ifscPrefix: number;
  titleKeywords: number;
  columnHeaderKeywords: number;
}

export const DEFAULT_DETECTION_WEIGHTS: DetectionWeights = {
  ifscPrefix: 0.5,
  titleKeywords: 0.3,
  columnHeaderKeywords: 0.2,
};

/** Tunable thresholds for accept / ambiguity decisions (implementation-time config). */
export interface DetectionThresholds {
  /** Minimum confidence the top candidate must reach to be accepted. */
  minConfidence: number;
  /**
   * If the top two candidates are both above `minConfidence` and within this
   * margin of each other, detection is ambiguous (do not silently pick one).
   */
  ambiguityMargin: number;
}

export const DEFAULT_DETECTION_THRESHOLDS: DetectionThresholds = {
  minConfidence: 0.4,
  ambiguityMargin: 0.15,
};

/**
 * How much of the document to scan for signals. Bank identity always appears in
 * the header/first page, so scanning the first N pages is enough and keeps
 * detection cheap on large (70+ page) statements.
 */
export const DEFAULT_SCAN_PAGE_LIMIT = 2;

/**
 * Build a single lowercased text blob from the first `pageLimit` pages of the
 * document. IFSC codes are matched case-insensitively, so lowercasing is safe.
 */
export const buildSearchText = (
  document: ExtractedDocument,
  pageLimit: number = DEFAULT_SCAN_PAGE_LIMIT
): string => {
  const pages = document.pages.slice(0, Math.max(1, pageLimit));
  const parts: string[] = [];
  for (const page of pages) {
    for (const line of page.lines) {
      if (line.text) parts.push(line.text);
    }
  }
  return parts.join('\n').toLowerCase();
};

/** True when the IFSC prefix appears immediately before a run of IFSC characters. */
const hasIfscPrefix = (searchText: string, ifscPrefix: string): boolean => {
  const prefix = ifscPrefix.toLowerCase();
  // Indian IFSC = 4-letter bank code + '0' + 6 alphanumerics. Match the prefix
  // followed by the '0' + code tail, so a stray occurrence of the letters in
  // ordinary text does not count as a match.
  const pattern = new RegExp(`\\b${prefix}0[a-z0-9]{6}\\b`);
  return pattern.test(searchText);
};

/** Fraction of the provided keywords present in the search text (0..1). */
const keywordCoverage = (searchText: string, keywords: string[] | undefined): number => {
  if (!keywords || keywords.length === 0) return 0;
  let hits = 0;
  for (const kw of keywords) {
    if (kw && searchText.includes(kw.toLowerCase())) hits += 1;
  }
  return hits / keywords.length;
};

/**
 * Score a bank's detection signals against the document, returning a confidence
 * in [0,1]. Each configured signal contributes its weighted coverage; signals a
 * definition does not declare contribute nothing (and do not penalise).
 *
 * Pure and read-only over the document.
 */
export const scoreSignals = (
  document: ExtractedDocument,
  signals: BankDetectionSignals,
  weights: DetectionWeights = DEFAULT_DETECTION_WEIGHTS,
  pageLimit: number = DEFAULT_SCAN_PAGE_LIMIT
): number => {
  const searchText = buildSearchText(document, pageLimit);
  if (searchText.length === 0) return 0;

  let score = 0;
  if (signals.ifscPrefix) {
    score += weights.ifscPrefix * (hasIfscPrefix(searchText, signals.ifscPrefix) ? 1 : 0);
  }
  score += weights.titleKeywords * keywordCoverage(searchText, signals.titleKeywords);
  score += weights.columnHeaderKeywords * keywordCoverage(searchText, signals.columnHeaderKeywords);

  // Clamp defensively; weights are expected to sum to ≤ 1.
  return Math.min(1, Math.max(0, score));
};
