# Requirements Document — Bank Statement PDF Import (Backend)

## Introduction

Money Mind currently ingests bank transactions only from a pre-formatted Excel/CSV file that the **user** parses in the browser (SheetJS) before posting already-parsed JSON rows to the backend. Users must manually download a statement PDF, unlock it, convert it to Excel, strip headers/footers/irrelevant content, reshape it into Money Mind's expected columns, and upload it. This is tedious and does not scale across banks.

This feature lets users upload the **original bank statement PDF** directly. The backend detects encryption, accepts a transient password when required, extracts text with coordinates (bank-agnostic), detects the issuing bank, applies a bank-specific parser to reconstruct transactions, normalizes them into a single **Canonical_Transaction**, validates them, and returns a **preview** tied to a short-lived **import session**. The user reviews the preview and confirms, after which transactions flow through the **existing** transaction persistence, deduplication, and (separate, user-triggered) AI categorization pipeline.

This document specifies the **backend** repository (`money-mind-server`). It is the **source of truth** for the shared **Canonical_Transaction model**, the **Preview_Transaction model**, the **Statement_Import_Session lifecycle**, the **API contract**, the **status values**, and the **error codes** that the frontend spec (`money-mind-client/.kiro/specs/bank-statement-pdf-import/`) consumes. The existing Excel/JSON upload path (`POST /api/v1/transaction-logs/upload-data-from-file`) MUST remain functional and unchanged.

Scope is grounded in a completed feasibility spike (isolated under `money-mind-server/spike/pdf-extraction/`, outside `src/`) that proved: coordinate-aware extraction via `pdfjs-dist` works for all six analyzed banks; in-memory password decryption works; OCR is not needed for the analyzed digital PDFs; deterministic extraction is viable; Gemini is not required as the primary parser.

## Glossary

- **Statement_PDF**: An uploaded bank statement file in PDF format.
- **PDF_Extractor**: The generic, bank-agnostic component that opens a PDF, detects encryption, decrypts with a supplied password, and extracts pages/lines/text with per-glyph coordinates. It has NO knowledge of banks, transaction modes, or column semantics.
- **Extracted_Document**: The generic, bank-agnostic representation produced by the PDF_Extractor: ordered pages, each with text lines, each line carrying positioned text cells (`text`, `x`, `y`, `width`, `height`). Raw extraction internals live here — never on Canonical_Transaction.
- **Bank_Definition**: The static description of a supported bank: its `bankId`, display name, detection signals, and date/column configuration. Lives in the Bank_Parser_Registry.
- **Bank_Detector**: The single component responsible for selecting a bank. It scores the Bank_Definitions in the registry against an Extracted_Document and returns ranked candidates. Detection is NOT performed by parsers.
- **Bank_Parser**: A bank-specific adapter that parses an Extracted_Document **for an already-selected bank** into `Raw_Transaction_Row[]`. It does NOT perform detection and does NOT access raw PDF bytes or PDF library internals.
- **Bank_Parser_Registry**: The registry mapping `bankId` → { Bank_Definition, Bank_Parser }. The single place a new bank is registered.
- **bankId**: A stable, controlled internal identifier for a bank (snake_case). Supported values in this feature: `kotak`, `dcb`, `idfc_first`, `hdfc`, `standard_chartered`, and `sbi` (decryption-only; see Requirement 12). The display name (e.g. "IDFC FIRST Bank") is separate from `bankId`.
- **Raw_Transaction_Row**: A Bank_Parser output row containing recovered fields (date, valueDate, narration, referenceNumber, chequeNumber, debit, credit, balance) before canonical normalization. May carry parser diagnostics/provenance.
- **Transaction_Normalizer**: Converts `Raw_Transaction_Row[]` (+ Statement_Metadata) into `Canonical_Transaction[]`.
- **Canonical_Transaction**: The single internal representation of one transaction that PDF import produces and that (in a future migration) Excel could also produce. Focused on per-transaction business data only. Defined in Requirement 13.
- **Statement_Metadata**: Statement-level (not per-transaction) information: `bankId`, masked account number, IFSC, statement period, opening/closing balance (when available), source type, file metadata, parser version. Defined in Requirement 11.
- **Transaction_Validator**: Checks `Canonical_Transaction[]` and produces a Validation_Report with a document-level classification and per-row flags. Distinguishes hard failures from warnings (Requirement 14).
- **Validation_Report**: Structured result: document-level `classification` (`ok` | `warnings` | `failed`), `reconciliationAvailable` boolean, per-row flags (duplicate, warning), and human-readable reasons. Contains no sensitive raw statement dump.
- **Preview_Transaction**: A preview/session-level wrapper around a Canonical_Transaction, adding a session-scoped `rowId`, `duplicateStatus`, and `validationStatus`. Defined in Requirement 1.
- **Statement_Import_Session**: The short-lived, user-scoped server-side record that holds a previewed, validated batch (Statement_Metadata + Preview_Transaction[] + Validation_Report) and is referenced by an Import_Token for confirmation. Defined in Requirement 2. NEVER stores the password or the PDF.
- **Import_Token**: The opaque, user-scoped identifier of a Statement_Import_Session used to confirm import without re-uploading or re-parsing.
- **Transient_Password**: A password supplied by the user for a single processing operation, held only in memory for the duration of that operation, never persisted, logged, put in a session, or sent to any third party.
- **Existing_Upload_Endpoint**: The current `POST /api/v1/transaction-logs/upload-data-from-file` (`{ rows, bankName }`) → `TransactionLogsService.uploadLogsFromFile`.
- **Existing_Transaction_Model**: The Mongoose `TransactionLogs` document + input DTO `ITransactionPayload`.
- **Hash_Dedup**: The existing per-user duplicate detection in `TransactionLogsService` (`date-narration-refNumber-deposit-withdrawal`, normalized).
- **Gemini_Provider**: The existing per-user LLM abstraction (`resolveLLM`). Out of scope as a primary parser; future fallback only.

## Status Values (shared contract)

The parse operation resolves to exactly one `status`. These strings are the shared contract with the frontend:
`password_required`, `password_incorrect`, `unsupported_file`, `file_too_large`, `unsupported_scanned`, `unsupported_bank`, `ambiguous_bank`, `extraction_failed`, `parse_failed`, `validation_failed`, `preview_ready`.

## Error Codes (shared contract)

Machine-readable `errorCode` values accompanying non-success outcomes (project convention: UPPER_SNAKE_CASE):
`PASSWORD_REQUIRED`, `INVALID_PASSWORD`, `UNSUPPORTED_FILE`, `FILE_TOO_LARGE`, `UNSUPPORTED_SCANNED`, `UNSUPPORTED_BANK`, `AMBIGUOUS_BANK`, `EXTRACTION_FAILED`, `PARSE_FAILED`, `VALIDATION_FAILED`, `IMPORT_IN_PROGRESS`, `IMPORT_SESSION_EXPIRED`, `IMPORT_SESSION_NOT_FOUND`, `UNAUTHORIZED`, `INTERNAL_ERROR`.

## Requirements

### Requirement 1: Preview Transaction Identity (rowId)

**User Story:** As the frontend, I want a stable identifier for each previewed transaction, so that I can make per-row duplicate/import decisions that the backend can resolve exactly.

#### Acceptance Criteria

1. THE backend SHALL represent each previewed transaction as a Preview_Transaction of the shape `{ rowId: string, transaction: Canonical_Transaction, duplicateStatus: 'unique' | 'duplicate', validationStatus: 'ok' | 'warning' }`.
2. THE `rowId` SHALL be generated by the backend, SHALL be unique within a single Statement_Import_Session, and SHALL be stable for the entire lifetime of that session (identical between the preview response and confirmation).
3. THE Canonical_Transaction SHALL NOT contain `rowId` or any database identifier; `rowId` SHALL exist only on the Preview_Transaction (session scope).
4. WHEN the frontend submits per-row decisions at confirmation, it SHALL reference transactions by `rowId`, and THE backend SHALL resolve each `rowId` to its Preview_Transaction within the session.
5. THE `rowId` SHALL NOT be persisted onto the Existing_Transaction_Model; it is a session-only construct discarded after confirmation.
6. WHEN a Kotak statement is previewed, THE backend SHALL produce exactly one Preview_Transaction per successfully identified transaction row, each with a stable `rowId`.
7. **Validation-status invariant.** `Preview_Transaction.validationStatus` SHALL take only the values `'ok'` or `'warning'` — there is NO row-level `'failed'`. This holds because a document-level HARD validation failure (Validation_Report `classification = 'failed'`) causes parse to return `validation_failed` with NO usable Import_Token and NO session created for confirmation (Requirements 3.6, 14.9); therefore a Preview_Transaction is only ever created for documents classified `ok` or `warnings`, and is never presented for confirmation with a failed status. Row-level `'failed'` SHALL NOT be introduced unless a future requirement genuinely needs per-row hard failure within an otherwise-importable document.

### Requirement 2: Statement Import Session and Import Token Lifecycle

**User Story:** As a user, I want my previewed import to be held safely for a short time, so that I can confirm it without re-uploading, while my sensitive data is not retained.

#### Acceptance Criteria

1. WHEN a parse operation reaches `preview_ready`, THE backend SHALL create a Statement_Import_Session containing at least: `id`, `userId`, `status`, `bankId`, `statementMetadata`, `previewTransactions`, `validationReport`, `createdAt`, `expiresAt`; and after confirmation `confirmedAt` and `confirmationResult`.
2. THE Statement_Import_Session SHALL be owned by and scoped to the authenticated `userId`; any access by a different user SHALL be rejected with `UNAUTHORIZED`.
3. THE Import_Token SHALL identify exactly one Statement_Import_Session and SHALL be authenticated as the owning user on every use.
4. THE Statement_Import_Session SHALL expire after a short, configurable TTL (implementation-time configuration; default on the order of minutes) enforced via `expiresAt`.
5. WHEN an expired or non-existent session is referenced, THE backend SHALL respond with `IMPORT_SESSION_EXPIRED` or `IMPORT_SESSION_NOT_FOUND` respectively and SHALL NOT import.
6. THE Statement_Import_Session SHALL store the previewed Preview_Transaction[] (so confirmation does not re-parse); it SHALL NOT store the original PDF, the decrypted PDF, or the Transient_Password.
7. THE backend SHALL NOT store the Transient_Password in the session, the Import_Token, logs, analytics, or any persisted import state.
8. THE backend SHALL clean up sessions after expiry (e.g. via a TTL index) and MAY mark a session terminal after successful confirmation.
9. **Session size / large previews.** THE Statement_Import_Session stores `previewTransactions[]` in a single MongoDB document, which is bounded by MongoDB's 16 MB per-document limit. For the known statement sizes this is comfortable (the largest analyzed sample, IDFC ~842 rows, is well under this limit as compact preview objects). THE backend SHALL enforce an implementation-time-configurable maximum preview transaction count (default to be set during implementation, chosen to keep the session document safely under the 16 MB limit). WHEN a statement exceeds that maximum, THE backend SHALL fail safely by returning a non-`preview_ready` status (`validation_failed` with a "statement too large for preview" reason) and SHALL NOT create a partial session or import a partial batch. THIS SHALL NOT introduce asynchronous processing.

### Requirement 3: Confirmation Idempotency

**User Story:** As a user, I want confirming twice (or a retried request, or a retry after a crash) to never double-import, so that my ledger stays correct.

#### Acceptance Criteria

1. WHEN a confirm request is received for a session in status `previewed`, THE backend SHALL atomically transition the session `previewed → confirming` using a single conditional MongoDB update (`findOneAndUpdate({ _id, userId, status:'previewed' }, { $set:{ status:'confirming' } })`); only the request that wins this conditional update SHALL proceed to persist. This atomic guard is the idempotency/concurrency mechanism (no distributed transaction is introduced).
2. WHEN the winning request proceeds, THE backend SHALL persist the selected transactions exactly once via the existing `TransactionLogsService`, then transition `confirming → confirmed` and store the `confirmationResult` (`{ inserted, skipped, uploadKey }`).
3. WHEN a confirm request finds the session already in status `confirming` (a concurrent request lost the atomic guard, or a previous attempt is mid-flight), THE backend SHALL NOT start a second persistence and SHALL respond `409` `IMPORT_IN_PROGRESS`.
4. WHEN a confirm request finds the session already in status `confirmed`, THE backend SHALL NOT persist again and SHALL return the stored original `confirmationResult` with `200`.
5. **Crash safety.** WHEN persistence succeeded but the process failed before the session was marked `confirmed` (session left in `confirming`), THEN a subsequent confirm with the same Import_Token SHALL NOT create duplicate transactions, because the existing per-user `Hash_Dedup` on `TransactionLogs` rejects the already-inserted rows on any re-persist; the recovery path SHALL reconcile the session to `confirmed` and return a `confirmationResult` consistent with what was actually persisted (re-derived from dedup counts). Idempotency thus relies on TWO layers: the atomic session status guard (prevents concurrent double-run) AND `Hash_Dedup` (prevents duplicate rows even if a crash bypasses the guard).
6. WHEN a confirm request references a session whose validation `classification` is `failed`, THE backend SHALL reject it with `VALIDATION_FAILED` (no usable Import_Token is issued for `failed`; see Requirement 14.9).
7. WHEN a confirm request references an expired session, THE backend SHALL respond `IMPORT_SESSION_EXPIRED` and SHALL NOT import.
8. WHEN a confirm request presents an invalid/unknown token, THE backend SHALL respond `IMPORT_SESSION_NOT_FOUND`.
9. WHEN a confirm request presents a token owned by another user, THE backend SHALL respond `UNAUTHORIZED` and SHALL NOT reveal session contents.
10. Idempotency SHALL be keyed on the Statement_Import_Session (not on the request body), so retries of the same Import_Token are safe regardless of network duplication or process crash.

### Requirement 4: PDF Upload Intake and File Validation

**User Story:** As an authenticated user, I want to upload a bank statement PDF directly, so that I do not have to convert it to Excel first.

#### Acceptance Criteria

1. THE backend SHALL expose an authenticated endpoint that accepts a single PDF file upload for the current user (Requirement 15).
2. WHEN the uploaded file's content type is not `application/pdf` OR its leading bytes are not `%PDF-`, THE backend SHALL reject it with status `unsupported_file` / `UNSUPPORTED_FILE` and SHALL NOT attempt extraction.
3. WHEN the uploaded file exceeds the configured maximum size (implementation-time configuration; default aligned with the existing 10 MB body limit), THE backend SHALL reject it with status `file_too_large` / `FILE_TOO_LARGE`.
4. THE backend SHALL require a valid authenticated user (`authHandler.userAccess`) on every PDF import endpoint.
5. THE PDF import endpoints SHALL be additive and SHALL NOT alter the Existing_Upload_Endpoint's behavior or contract.

### Requirement 5: Encryption Detection and Password Flow

**User Story:** As a user with a protected statement, I want to be asked for a password only when needed and told clearly if it is wrong, so that I can import securely.

#### Acceptance Criteria

1. WHEN a Statement_PDF is opened without a password and is encrypted, THE PDF_Extractor SHALL detect the encryption before attempting extraction.
2. WHEN encryption is detected and no Transient_Password was supplied (parse attempt 1: PDF only), THE backend SHALL return status `password_required` / `PASSWORD_REQUIRED`.
3. WHEN the user re-submits the same PDF with a Transient_Password (parse attempt 2: PDF + password) and the password is correct, THE backend SHALL proceed to extraction.
4. WHEN the supplied Transient_Password is incorrect, THE backend SHALL return status `password_incorrect` / `INVALID_PASSWORD` and SHALL allow re-entry.
5. THE encryption/password states (`password_required` vs `password_incorrect`) SHALL be distinct and machine-readable.
6. THE backend SHALL NOT persist the original PDF solely to avoid re-upload on the password retry; the standard flow is re-upload with the password on attempt 2.

### Requirement 6: Password Confidentiality

**User Story:** As a user, I want my statement password never stored or exposed, so that my credentials stay safe.

#### Acceptance Criteria

1. THE backend SHALL hold the Transient_Password only in memory for the duration of a single parse operation.
2. THE backend SHALL NOT persist the Transient_Password to any database, file, cache, environment variable, S3 object, Statement_Import_Session, or Import_Token.
3. THE backend SHALL NOT write the Transient_Password to any application log, CloudWatch entry, analytics event, error/telemetry payload, stack trace, or API response.
4. THE request logger SHALL redact the PDF import password field (extending the existing `SENSITIVE_BODY_FIELDS` redaction in `src/app.ts`).
5. THE backend SHALL NOT transmit the Transient_Password (or raw PDF bytes) to the Gemini_Provider or any third-party service.
6. WHEN decryption succeeds, THE backend SHALL process the decrypted document transiently in memory and SHALL NOT write a decrypted copy to durable storage; IF a temporary decrypted artifact is unavoidable, THEN THE backend SHALL delete it before the request completes, including on error paths.

### Requirement 7: Generic Coordinate-Aware Extraction

**User Story:** As the system, I want a bank-agnostic extraction layer, so that adding a new bank does not require changing PDF processing.

#### Acceptance Criteria

1. THE PDF_Extractor SHALL produce an Extracted_Document with ordered pages, ordered text lines per page, and per-line positioned cells (`text`, `x`, `y`, `width`, `height`).
2. THE PDF_Extractor SHALL preserve page boundaries (each line attributable to its page number) and SHALL group items into lines by vertical coordinate and order cells within a line by horizontal coordinate.
3. THE PDF_Extractor SHALL contain NO bank-specific logic and SHALL NOT reference any bank's `bankId`, transaction modes (UPI/IMPS/NEFT/RTGS/ATM/POS), cheque semantics, or column names.
4. WHEN a page yields zero text items, THE PDF_Extractor SHALL flag the document as potentially scanned.
5. WHEN every page yields zero text items, THE backend SHALL return status `unsupported_scanned` / `UNSUPPORTED_SCANNED` (OCR is out of scope).
6. WHEN extraction throws (corrupt/incomplete PDF), THE backend SHALL return status `extraction_failed` / `EXTRACTION_FAILED`.

### Requirement 8: Bank Detection (single responsibility)

**User Story:** As a user, I want the system to reliably identify my bank, so that the correct parser runs — or to be told clearly when it cannot.

#### Acceptance Criteria

1. THE Bank_Detector SHALL be the single component that selects a bank; Bank_Parsers SHALL NOT perform detection.
2. THE Bank_Detector SHALL evaluate the Bank_Definitions registered in the Bank_Parser_Registry against the Extracted_Document and return a ranked list of `{ bankId, confidence }` with confidence in [0,1].
3. THE Bank_Detector SHALL derive confidence from signals including at least: IFSC prefix, statement title/header text, and known column-header signature; and MAY use PDF producer metadata as a low-weight corroborating signal.
4. WHEN no candidate meets the minimum acceptance confidence, THE backend SHALL return status `unsupported_bank` / `UNSUPPORTED_BANK` and SHALL NOT select a parser.
5. WHEN two or more candidates are within a small margin of each other and both above threshold (ambiguous), THE backend SHALL return status `ambiguous_bank` / `AMBIGUOUS_BANK` and SHALL NOT silently pick one.
6. THE minimum acceptance confidence and the ambiguity margin SHALL be implementation-time configuration, explicitly marked as such, tuned against fixtures.
7. A user-provided bank hint MAY be used as a tie-breaker but SHALL NOT override a high-confidence automatic detection without surfacing the discrepancy.

### Requirement 9: Bank Parser Contract and Realistic Extensibility

**User Story:** As a developer, I want to add most new banks by adding an adapter, so that the common case does not require core changes.

#### Acceptance Criteria

1. THE backend SHALL define a single `Bank_Parser` contract (parse an already-selected bank's Extracted_Document → `Raw_Transaction_Row[]`) and a Bank_Parser_Registry keyed by `bankId`.
2. A new bank SHALL normally be implementable by adding: a Bank_Definition (detection signals + date/column config), a Bank_Parser, fixtures, and a registry registration.
3. Core changes (to PDF_Extractor, Bank_Detector algorithm, Transaction_Normalizer, Transaction_Validator, persistence, or API) SHALL be required ONLY when a new bank introduces a capability not supported by the existing generic contracts; this SHALL be treated as the exception, not the norm. The spec SHALL NOT claim core changes are never required.
4. A Bank_Parser SHALL consume only the Extracted_Document and its own Bank_Definition config, SHALL NOT access raw PDF bytes/paths/library internals, and SHALL NOT persist data or call the transaction database.

### Requirement 10: Parser Failure vs Validation Failure

**User Story:** As a developer debugging a new bank, I want parser failures and validation failures distinguished, so that I know whether the document could not be interpreted or the interpreted result is untrustworthy.

#### Acceptance Criteria

1. WHEN extraction succeeds but the selected Bank_Parser cannot reliably interpret the document (e.g. cannot determine transaction boundaries or required columns), THE backend SHALL return status `parse_failed` / `PARSE_FAILED` with diagnostics.
2. WHEN the Bank_Parser produces transactions but the Transaction_Validator classifies the result as untrustworthy, THE backend SHALL return status `validation_failed` / `VALIDATION_FAILED` with the Validation_Report.
3. `parse_failed` and `validation_failed` SHALL be distinct statuses/error codes with distinct diagnostics.

### Requirement 11: Statement Metadata (separate from transactions)

**User Story:** As the system, I want statement-level facts stored once per import, so that I do not duplicate them on every transaction.

#### Acceptance Criteria

1. THE backend SHALL define a Statement_Metadata structure containing: `bankId`, `accountNumberMasked` (masked, never full), `ifsc` (when available), `statementPeriodStart`/`statementPeriodEnd` (when available), `openingBalance`/`closingBalance` (when available), `sourceType` (`pdf`), file metadata (e.g. page count, size), and `parserVersion`.
2. THE Statement_Metadata SHALL live on the Statement_Import_Session (and MAY inform validation) and SHALL NOT be duplicated onto each Canonical_Transaction.
3. THE backend SHALL NOT store full (unmasked) account numbers anywhere; account numbers SHALL be masked before storage.
4. Statement-level balances (opening/closing) SHALL be represented in Statement_Metadata, not repeated per transaction (the per-transaction running `closingBalance`, where a bank provides it, MAY remain on the transaction for reconciliation).

### Requirement 12: SBI — Password/Decryption Only (Transaction Parsing Blocked)

**User Story:** As the team, I want SBI decryption supported but SBI transaction parsing explicitly deferred, so that we never ship invented parsing rules.

#### Acceptance Criteria

1. THE backend SHALL support encryption detection and Transient_Password decryption for SBI PDFs using the same generic mechanism as all banks (Requirements 5–6).
2. THE backend SHALL NOT include SBI transaction-parsing rules until a genuine SBI **transaction** statement (a debit/credit ledger, not an account summary/profile export) is available and analyzed. The feasibility spike confirmed the available SBI file is a summary/profile export, not a ledger.
3. WHEN an SBI PDF is detected and no SBI Bank_Parser is registered, THE backend SHALL return status `unsupported_bank` / `UNSUPPORTED_BANK` and SHALL NOT fabricate transactions.
4. THE spec and implementation SHALL treat SBI transaction normalization as explicitly blocked, documented as a known limitation, and SHALL NOT mark SBI transaction parsing as a completed requirement.

### Requirement 13: Canonical Transaction Model

**User Story:** As the system, I want one focused per-transaction representation, so that I do not carry statement-level or extraction-level noise into persistence.

#### Acceptance Criteria

1. THE Canonical_Transaction SHALL contain the MANDATORY fields: `transactionDate` (valid date), `narration` (non-empty string), `amount` (positive number), `direction` (`credit` | `debit`).
2. THE Canonical_Transaction MAY contain the OPTIONAL fields, populated only when the source provides them: `valueDate`, `referenceNumber`, `chequeNumber`, `runningBalance` (the per-row closing balance where the bank prints one), `transactionMode` (`UPI` | `NEFT` | `RTGS` | `IMPS` | `ATM` | `POS` | `CHARGE` | `INTEREST` | `REVERSAL` | `CASH` | `OTHER`), and `isCash`.
3. THE Canonical_Transaction SHALL NOT contain: `rowId` or any DB id (Requirement 1), statement-level fields (`bankId`, account number, IFSC, statement period, opening/closing balance — these live in Statement_Metadata), or PDF-extraction internals (`rawText`, glyph coordinates, page layout — Requirement 18).
4. THE Canonical_Transaction SHALL be convertible into the Existing_Transaction_Model input (`ITransactionPayload`) for confirmation WITHOUT requiring any change to the Existing_Transaction_Model in the initial release: `direction` maps to `depositAmount`/`withdrawlAmount` + `isCredit`, `transactionDate`→`date`, plus `narration`, `isCash`, `referenceNumber`→`refNumber`, `valueDate`, `runningBalance`→`closingBalance`; `bankName` (display) comes from Statement_Metadata at confirmation.
5. WHERE a Canonical_Transaction optional field has no corresponding persisted field on the Existing_Transaction_Model today (e.g. `transactionMode`), THAT field SHALL simply not be persisted in the initial release; persisting it is a separate, future, additive task (Requirement 16) and SHALL NOT block M1.

### Requirement 14: Validation — Hard Failure vs Warning, and Conditional Reconciliation

**User Story:** As a user, I want mis-parsed statements caught, but I do not want imports blocked merely because a bank omits balances.

#### Acceptance Criteria

1. THE Transaction_Validator SHALL classify each document as `ok`, `warnings`, or `failed`.
2. THE following SHALL be HARD FAILURES (classification `failed`, import blocked): transaction boundaries cannot be determined; a mandatory field (`transactionDate`, `amount`, `direction`) is missing/unparseable on a row; a row has both debit and credit when the bank format does not permit it; malformed rows; evidence of major missing transaction rows; the parser could not reliably determine required columns; a serious reconciliation failure (defined in 14.6); corrupted/incomplete extraction.
3. THE following SHALL be WARNINGS (classification `warnings`, import allowed ONLY after explicit user review): an optional `referenceNumber` missing; `valueDate` unavailable; running balance not exposed by the statement; other non-critical metadata unavailable; minor/isolated reconciliation discrepancy within a defined tolerance boundary.
4. A reconciliation mismatch SHALL NOT automatically be a warning; its severity SHALL be determined by rules in 14.6.
5. THE Transaction_Validator SHALL expose `reconciliationAvailable: boolean` on the Validation_Report.
6. **Conditional reconciliation:**
   - WHEN sufficient balance information is available (running balance and/or opening+closing balances), THE Transaction_Validator SHALL set `reconciliationAvailable = true` and SHALL verify `previousBalance ± amount ≈ currentBalance` per row and/or `openingBalance + Σcredits − Σdebits ≈ closingBalance` within a defined rounding tolerance. A single/large systemic break SHALL be a HARD FAILURE; an isolated minor discrepancy within tolerance MAY be a WARNING.
   - WHEN the statement does not provide sufficient balance information, THE Transaction_Validator SHALL set `reconciliationAvailable = false` and SHALL NOT fail the import for lack of reconciliation; it SHALL instead rely on structural/completeness validations (field validity, boundary integrity, and completeness anchors such as Kotak's `#` sequence).
7. THE Transaction_Validator SHALL detect header/footer contamination rows not excluded by the parser and SHALL mark them.
8. THE Transaction_Validator SHALL mark duplicates against the user's existing transactions using Hash_Dedup (`duplicateStatus` on the Preview_Transaction).
9. WHEN classification is `failed`, THE backend SHALL NOT create a Statement_Import_Session with a usable Import_Token for confirmation (parse returns `validation_failed`).
10. THE backend SHALL NEVER persist a previewed batch without an explicit user confirmation step (Requirement 15), regardless of classification.

### Requirement 15: API Contract (Parse and Confirm)

**User Story:** As the frontend, I want a precise contract with HTTP semantics and error codes, so that integration is reliable.

#### Acceptance Criteria

1. THE backend SHALL provide a **parse** operation (multipart PDF + optional `password` + optional `bankHint`) that resolves to exactly one shared `status` (see Status Values). On `preview_ready` it SHALL return `{ bankId, importToken, statementMetadata, previewTransactions: Preview_Transaction[], validationReport }`.
2. THE backend SHALL provide a **confirm** operation (`{ importToken, rowDecisions?: { [rowId]: 'skip' | 'import' } }`) that persists the selected transactions via the existing `TransactionLogsService` and returns `{ inserted, skipped, uploadKey }`, consistent with Existing_Upload_Endpoint semantics and idempotency (Requirement 3).
3. THE parse operation SHALL NOT persist any transaction; only confirm SHALL persist.
4. **HTTP semantics** — EXACT, using only the HTTP status codes the project defines in `src/constant/index.ts` `statusCode` (`200`, `400`, `401`, `404`, `409`; uncaught → `500` via `app.ts`). No 403/410/413/415/422. This mapping is authoritative and SHALL be identical in the frontend spec:
   - `preview_ready` → 200; confirm success → 200.
   - `password_required` → 200, body `{ status:'password_required', errorCode:'PASSWORD_REQUIRED' }` (a normal branch of the flow, not a request error).
   - `password_incorrect` → 400 `INVALID_PASSWORD`.
   - `unsupported_file` → 400 `UNSUPPORTED_FILE`; `file_too_large` → 400 `FILE_TOO_LARGE`.
   - `unsupported_scanned` → 400 `UNSUPPORTED_SCANNED`; `unsupported_bank` → 400 `UNSUPPORTED_BANK`; `ambiguous_bank` → 400 `AMBIGUOUS_BANK`.
   - `extraction_failed` → 400 `EXTRACTION_FAILED`; `parse_failed` → 400 `PARSE_FAILED`; `validation_failed` → 400 `VALIDATION_FAILED` (with report).
   - confirm while the session is already `confirming` → 409 `IMPORT_IN_PROGRESS`.
   - expired session (confirm) → 404 `IMPORT_SESSION_EXPIRED`; unknown/invalid session → 404 `IMPORT_SESSION_NOT_FOUND`; foreign token / unauthenticated → 401 `UNAUTHORIZED`.
   - unexpected error → 500 `INTERNAL_ERROR`.
5. Every non-success response SHALL include a machine-readable `errorCode` (see Error Codes) and a user-safe message; responses SHALL NEVER include the Transient_Password, raw PDF bytes, or glyph-level coordinate dumps.
6. THE confirm operation SHALL be idempotent per Import_Token (Requirement 3) and user-scoped (Requirement 2).
7. THE parse operation SHALL complete synchronously within the platform request timeout for typical statements (Requirement 21); async processing is future/conditional (Requirement 21) and SHALL NOT be part of the initial contract unless proven necessary.

### Requirement 15A: rowDecisions Semantics

**User Story:** As a user, I want precise control over which previewed rows import, so that duplicates and selections behave predictably.

`rowDecisions?: { [rowId]: 'skip' | 'import' }` selects, per Preview_Transaction, whether that row is imported. The default for a row not named in `rowDecisions` depends on its `duplicateStatus`. The following table is exhaustive and authoritative (mirrored in the frontend spec):

#### Acceptance Criteria

1. **(A) `rowDecisions` omitted entirely:** THE backend SHALL apply defaults per row: every `unique` row is imported; every `duplicate` row is skipped. (Mirrors the existing Excel/JSON import, where `Hash_Dedup` silently skips duplicates.)
2. **(B) `rowDecisions` partially specified:** THE backend SHALL apply the explicit decision to named rows and the Acceptance-Criterion-1 defaults to every unnamed row.
3. **(C) unknown `rowId` (not present in this session's previewTransactions):** THE backend SHALL reject the confirm request with `400` `VALIDATION_FAILED` (bad request payload) and SHALL NOT import, so the client cannot silently mis-target rows.
4. **(D) `rowId` from another session/user:** identical to (C) — the `rowId` is not in this session, so it is unknown here; foreign SESSIONS (tokens) are handled by Requirement 3.9 `UNAUTHORIZED`, but a stray foreign `rowId` inside a validly-owned session is treated as unknown → `VALIDATION_FAILED`.
5. **(E) `duplicateStatus='duplicate'` + decision `import`:** THE backend SHALL attempt to import the row. Because the existing `Hash_Dedup` runs at persistence and rejects rows matching the user's existing transactions, a true duplicate SHALL still be skipped by dedup and counted in `skipped`; the initial release SHALL NOT implement overwrite of an existing transaction (documented limitation — matches current Excel behavior, which skips rather than overwrites).
6. **(F) `duplicateStatus='duplicate'` + decision `skip`:** THE backend SHALL NOT import the row; it is counted in `skipped`.
7. **(G) `unique` + decision `skip`:** THE backend SHALL NOT import the row; it is counted in `skipped`.
8. **(H) `unique` + decision `import`:** THE backend SHALL import the row (subject to `Hash_Dedup` at persistence, which for a genuinely unique row is a no-op).
9. THE returned `{ inserted, skipped }` counts SHALL reflect the actual persistence outcome after `Hash_Dedup` (so `inserted` counts rows truly written, `skipped` counts rows not written due to user skip OR dedup).

### Requirement 16: Existing Transaction Model and Excel Untouched in Initial Release

**User Story:** As an existing user, I want my current Excel import and data model unchanged, so that this feature introduces no regression.

#### Acceptance Criteria

1. THE initial release SHALL NOT modify the `TransactionLogs` schema/model solely to store PDF-derived metadata; the PDF path SHALL map Canonical_Transaction onto the existing `ITransactionPayload` fields the pipeline already persists.
2. IF an essential requirement genuinely cannot be met by the existing persistence model, THEN the exact gap SHALL be documented and raised as a separate, explicitly-reviewable future task — the model SHALL NOT be modified automatically in M1.
3. THE Existing_Upload_Endpoint and its request/response contract SHALL remain functional and unchanged.
4. THE initial release SHALL NOT refactor or re-route the existing client-side Excel importer; Excel→Canonical convergence is a separate, future migration (documented, not implemented now).
5. Both import paths SHALL continue to converge on the same persistence, Hash_Dedup, and categorization pipeline (Excel via its current path; PDF via confirm→`TransactionLogsService`).

### Requirement 17: Storage and File Handling

**User Story:** As a security-conscious user, I want my statement handled transiently, so that my financial data is not needlessly stored.

#### Acceptance Criteria

1. THE backend SHALL process the uploaded PDF transiently in memory by default and SHALL NOT persist the original PDF.
2. THE backend SHALL NOT store decrypted PDFs in durable storage; IF any temporary artifact is written (incl. Lambda `/tmp`), THEN it SHALL be access-restricted and deleted before the request completes, including on error paths.
3. IF original-PDF retention is ever introduced, THEN the spec SHALL document purpose, encryption at rest, user-scoped access control, retention period, and deletion policy; absent such a documented requirement, the PDF SHALL NOT be retained.
4. THE Statement_Import_Session SHALL store only the previewed Preview_Transaction[] + Statement_Metadata + Validation_Report (no PDF, no password), subject to TTL cleanup.
5. THE backend SHALL validate content type and size before processing (Requirement 4) to reduce malicious/malformed upload risk.

### Requirement 18: Security, Privacy, and Logging

**User Story:** As a user, I want my statement contents kept confidential, so that sensitive data is not leaked via logs or third parties.

#### Acceptance Criteria

1. THE backend SHALL NOT log full statement contents, narrations, amounts, balances, account numbers, or the Transient_Password to application logs or CloudWatch.
2. THE backend SHALL log only non-sensitive operational metadata (page counts, row counts, timing, `bankId`, validation classification).
3. WHERE account numbers appear, THE backend SHALL mask them before any storage or logging.
4. THE backend SHALL scope every PDF import operation and Import_Token to the authenticated user and reject cross-user access.
5. THE Canonical_Transaction SHALL NOT contain `rawText` or extraction internals (kept in Extracted_Document / diagnostics only).
6. THE backend SHALL NOT transmit statement contents, raw PDF bytes, or the Transient_Password to the Gemini_Provider or any third-party service in the initial implementation.

### Requirement 19: Gemini is Future-Only

**User Story:** As the team, I want a defined but unbuilt AI extension point, so that we ship deterministic-first and add AI later safely.

#### Acceptance Criteria

1. THE initial implementation SHALL use deterministic extraction + bank parsers as the sole transaction source and SHALL NOT call the Gemini_Provider during PDF import.
2. THE design SHALL define an extension point where, in a future phase, low-confidence/ambiguous rows MAY be routed to the Gemini_Provider for repair, followed by strict re-validation and user review.
3. THE Gemini fallback SHALL NOT be implemented unless explicitly included in an approved scope.
4. IF/when implemented, THEN it SHALL reuse `resolveLLM`, send only minimal masked ambiguous rows (never whole statements or passwords), and existing AI logging SHALL be verified not to expose financial statement content.

### Requirement 20: Testing, Financial Integrity, and Fixtures

**User Story:** As a developer, I want deterministic, financially-verified, regression-safe tests, so that adding Bank #7 cannot silently break Bank #1.

#### Acceptance Criteria

1. THE backend SHALL have unit tests for: extraction line/coordinate grouping, bank detection scoring, date parsing (all supported formats incl. Standard Chartered `Mmm DD` + year inference), coordinate column mapping, transaction-boundary detection, debit/credit assignment, narration merging, normalization, and validation (hard-fail vs warning, conditional reconciliation).
2. THE backend SHALL have per-bank golden tests that assert **financial integrity**, not just JSON shape: where the data is available for a fixture, tests SHALL assert expected transaction count, total debits, total credits, opening balance, closing balance, final running balance, and per-row dates/direction/amounts/key references; and SHALL assert `openingBalance + Σcredits − Σdebits ≈ closingBalance` when reconciliation is available.
3. Expected financial values SHALL come from the actual statement data (feasibility work), NOT invented; where values cannot be safely committed, they SHALL be maintained as private/local fixtures (14.? / Requirement 20.5).
4. **Fixture strategy — two levels:** (a) **committed deterministic fixtures** = sanitized `extracted-document.json` + `expected-transactions.json` per bank for parser regression; (b) **private/manual real PDF fixtures** kept OUT of git for local/integration/release validation. The spec SHALL document how a developer runs the private tests without exposing financial data, and MAY later add sanitized sample PDFs as an optional improvement.
5. Real financial PDFs SHALL NOT be committed to git unless sanitized and approved; NO Transient_Password SHALL appear in any test, fixture, or CI configuration.
6. THE regression suite SHALL run every supported bank's golden comparison on each change, so a regression in one bank is caught regardless of which bank changed.
7. SBI tests SHALL cover password/decryption feasibility and assert the `unsupported_bank` outcome; an SBI transaction golden fixture SHALL be added ONLY when a real SBI transaction statement is available.

### Requirement 21: Performance, Sync-First, and Lambda Compatibility

**User Story:** As an operator, I want the feature to run within Lambda limits using simple synchronous processing where practical.

#### Acceptance Criteria

1. THE selected PDF technology (`pdfjs-dist`) SHALL run on AWS Lambda `nodejs20.x` with no native binary required for extraction; the rendering-only `canvas` dependency SHALL be excluded from the deployment.
2. THE deployed extraction footprint SHALL remain within Lambda package limits after esbuild bundling/tree-shaking; extraction SHALL operate on in-memory bytes and SHALL NOT require `/tmp` for the digital PDFs in scope.
3. THE initial release SHALL use SYNCHRONOUS parse→preview (Upload → Process → Preview) and SHALL NOT introduce queue/job/async infrastructure unless production measurement proves the largest statements risk exceeding the Lambda timeout.
4. Asynchronous processing SHALL be documented as future/conditional architecture only; it SHALL NOT be part of M1 unless proven necessary by measurement.
5. Performance expectations SHALL use the spike measurements as an indicative baseline (not a guarantee): sub-second extraction for small statements; low hundreds of milliseconds extraction for the largest analyzed sample (73-page IDFC ≈ 150 ms in the spike). Production Lambda timings SHALL be validated during implementation.

## Out of Scope (initial release)

- OCR for scanned/image PDFs (no analyzed PDF requires it).
- Gemini as primary or fallback parser (deterministic only; fallback is future, separately approved).
- SBI transaction parsing rules (blocked until a real SBI transaction statement is available).
- `TransactionLogs` schema expansion for PDF metadata (deferred; separate additive task).
- Excel→Canonical convergence / any change to the existing Excel importer (future migration).
- Asynchronous/queue processing (future/conditional).
