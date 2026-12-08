/**
 * Bank Statement PDF Import — stateless ingestion service (Task 9).
 *
 * Orchestrates the parse pipeline and the confirm persistence. STATELESS: parse
 * returns the preview in the response and stores nothing; confirm re-sends the
 * reviewed rows, which are persisted through the EXISTING TransactionLogsService
 * (per-user Hash_Dedup makes retries safe). No session, no token, no state
 * machine (Requirement 2).
 *
 * Pipeline: intake/validate → extract → detect → parse → normalize → validate
 * → build preview. The password is held only for the duration of parse and is
 * never persisted, logged, or returned.
 */

import { Types } from 'mongoose';
import { validateAndInspectUpload, UploadedFile } from './pipeline/intake';
import { extractDocument } from './pipeline/pdfExtractor';
import { detectBank, BankDetectorConfig, DEFAULT_DETECTOR_CONFIG } from './detector/bankDetector';
import { getBankParser } from '../banks/registry';
import { normalizeRows } from './normalizer/toCanonical';
import { assembleStatementMetadata } from './normalizer/statementMetadata';
import { toTransactionPayloads } from './normalizer/toPayload';
import {
  validateTransactions,
  ExistingHashLookup,
  ValidatorConfig,
  DEFAULT_VALIDATOR_CONFIG,
} from './validator/validateTransactions';
import type { StatementParseResult, StatementParseErrorStatus } from './types/preview-result';
import type { ParseStatusErrorCodeMap } from './types/preview-result';
import type { BankId } from '../banks/types';
import type { CanonicalTransaction } from './types/canonical-transaction';
import type { ExtractedDocument } from './types/extracted-document';
import type { StatementConfirmResult } from './types/api.contract';
import type { ValidationReport } from './types/validation-report';
import { TransactionLogsService } from '../transaction.service';
import { TransactionLogs } from '../models/transaction-logs.model';
import { createTransactionHash } from '../utils/hashMap';
import { toTransactionPayload } from './normalizer/toPayload';

/** The 1:1 status→errorCode map used to build error results (matches the contract). */
const STATUS_ERROR_CODE: ParseStatusErrorCodeMap = {
  password_required: 'PASSWORD_REQUIRED',
  password_incorrect: 'INVALID_PASSWORD',
  unsupported_file: 'UNSUPPORTED_FILE',
  file_too_large: 'FILE_TOO_LARGE',
  unsupported_scanned: 'UNSUPPORTED_SCANNED',
  unsupported_bank: 'UNSUPPORTED_BANK',
  ambiguous_bank: 'AMBIGUOUS_BANK',
  extraction_failed: 'EXTRACTION_FAILED',
  parse_failed: 'PARSE_FAILED',
  validation_failed: 'VALIDATION_FAILED',
};

const parseError = (
  status: StatementParseErrorStatus,
  message: string,
  extra?: {
    candidates?: Array<{ bankId: BankId; confidence: number }>;
    validationReport?: ValidationReport;
  }
): StatementParseResult =>
  ({
    status,
    errorCode: STATUS_ERROR_CODE[status],
    message,
    ...(extra?.candidates ? { candidates: extra.candidates } : {}),
    ...(extra?.validationReport ? { validationReport: extra.validationReport } : {}),
  }) as StatementParseResult;

/** Options for a single parse operation. */
export interface ParseOptions {
  bankHint?: BankId;
  detector?: BankDetectorConfig;
  validator?: ValidatorConfig;
}

export class StatementIngestionService {
  private readonly userId: Types.ObjectId;

  constructor(userId: Types.ObjectId) {
    this.userId = userId;
  }

  /** Dedup lookup wired to the user's existing TransactionLogs (Hash_Dedup source). */
  private existingHashLookup: ExistingHashLookup = async (hashes: string[]) => {
    if (hashes.length === 0) return new Set<string>();
    const existing = await TransactionLogs.find({
      userId: this.userId,
      hashMap: { $in: hashes },
    }).select('hashMap');
    return new Set(existing.map((e) => e.hashMap));
  };

  /**
   * Run the full parse pipeline over an uploaded PDF and produce a preview
   * (or a typed non-success outcome). Persists nothing.
   */
  async parseStatement(
    file: UploadedFile | undefined,
    password: string | undefined,
    options: ParseOptions = {}
  ): Promise<StatementParseResult> {
    // 1. Intake: type/size/magic + encryption/password/scanned classification.
    const intake = await validateAndInspectUpload(file, password);
    if (!intake.ok) {
      return parseError(intake.status, intake.message);
    }

    // 2. Generic extraction (bank-agnostic). Frees PDF bytes after building doc.
    const extraction = await extractDocument(intake.bytes, password);
    if (!extraction.ok) {
      const status = extraction.outcome === 'malformed' ? 'extraction_failed' : 'extraction_failed';
      return parseError(status, 'The PDF could not be read.');
    }
    const document = extraction.document;
    if (document.isLikelyScanned) {
      return parseError('unsupported_scanned', 'Scanned/image-only PDFs are not supported.');
    }

    return this.buildPreviewFromDocument(document, intake.info.sizeBytes, options);
  }

  /**
   * The post-extraction pipeline: detect → parse → normalize → validate → build
   * preview. Split out from `parseStatement` so the bank-specific wiring can be
   * integration-tested directly from an ExtractedDocument fixture (without a PDF).
   */
  async buildPreviewFromDocument(
    document: ExtractedDocument,
    sizeBytes: number,
    options: ParseOptions = {}
  ): Promise<StatementParseResult> {
    // 3. Detect the bank (sole detector).
    const detectorConfig = {
      ...(options.detector ?? DEFAULT_DETECTOR_CONFIG),
      bankHint: options.bankHint,
    };
    const detection = detectBank(document, detectorConfig);
    if (detection.outcome === 'unsupported_bank') {
      return parseError('unsupported_bank', 'This bank is not supported yet.', {
        candidates: detection.candidates,
      });
    }
    if (detection.outcome === 'ambiguous_bank') {
      return parseError('ambiguous_bank', 'The bank could not be determined unambiguously.', {
        candidates: detection.candidates,
      });
    }
    const bankId = detection.bankId;

    // 4. Look up the selected bank's parser (a bank may be detected but have no
    //    parser registered → unsupported_bank; never fabricate transactions).
    const parser = getBankParser(bankId);
    if (!parser) {
      return parseError('unsupported_bank', 'Parsing for this bank is not available yet.');
    }

    // 5. Parse → raw rows.
    let rawRows;
    try {
      rawRows = parser.parse(document);
    } catch {
      return parseError('parse_failed', 'The statement could not be interpreted.');
    }
    if (rawRows.length === 0) {
      return parseError('parse_failed', 'No transactions could be identified in the statement.');
    }

    // 6. Normalize → canonical + statement metadata.
    const { transactions, invalidRows } = normalizeRows(rawRows);
    const statementMetadata = assembleStatementMetadata({
      bankId,
      document,
      sizeBytes,
      parserVersion: `${bankId}@1`,
    });

    // 7. Validate + classify + build preview (dedup marked against the user).
    const validation = await validateTransactions({
      transactions,
      invalidRows,
      balances: {
        openingBalance: statementMetadata.openingBalance,
        closingBalance: statementMetadata.closingBalance,
      },
      findExistingHashes: this.existingHashLookup,
      config: options.validator ?? DEFAULT_VALIDATOR_CONFIG,
    });

    if (validation.classification === 'failed' || !validation.previewTransactions) {
      return parseError('validation_failed', 'The statement could not be validated.', {
        validationReport: validation.report,
      });
    }

    return {
      status: 'preview_ready',
      bankId,
      statementMetadata,
      previewTransactions: validation.previewTransactions,
      validationReport: validation.report,
    };
  }

  /**
   * Persist the user-confirmed transactions via the EXISTING pipeline. Stateless:
   * the client re-sends the chosen rows; Hash_Dedup makes retries safe.
   */
  async confirmImport(
    bankName: string,
    transactions: CanonicalTransaction[]
  ): Promise<StatementConfirmResult> {
    const payloads = toTransactionPayloads(transactions);
    const service = new TransactionLogsService(this.userId);
    const result = await service.uploadLogsFromFile(payloads, bankName);
    return result;
  }

  /**
   * Compute the dedup hash of a canonical transaction (exposed for tests/diagnostics).
   */
  static hashOf(transaction: CanonicalTransaction): string {
    return createTransactionHash(toTransactionPayload(transaction));
  }
}
