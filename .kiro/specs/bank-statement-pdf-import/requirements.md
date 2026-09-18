# Requirements Document — Bank Statement PDF Import (Backend)

## Introduction

Money Mind currently ingests bank transactions only from a pre-formatted Excel/CSV file that the **user** parses in the browser (SheetJS) before posting already-parsed JSON rows to the backend. Users must manually download a statement PDF, unlock it, convert it to Excel, strip headers/footers/irrelevant content, reshape it into Money Mind's expected columns, and upload it. This is tedious and does not scale across banks.

This feature lets users upload the **original bank statement PDF** directly. The backend detects encryption, accepts an **optional** password (used only when the file is actually encrypted), extracts text with coordinates (bank-agnostic), detects the issuing bank, applies a bank-specific parser to reconstruct transactions, normalizes them into a single **Canonical_Transaction**, validates them, and returns a **preview in the response body**. The user reviews the preview in the browser and confirms; the selected rows are then sent back and flow through the **existing** transaction persistence, deduplication, and (separate, user-triggered) AI categorization pipeline.

### Architecture decision: stateless preview (no server-side session)

This spec adopts a **stateless preview** model. The parse operation returns the parsed transactions directly in the HTTP response and stores nothing server-side. Confirmation re-sends the reviewed rows, which are persisted through the existing upload service. This mirrors how the current Excel import already works (the browser holds parsed rows and posts them back), and it deliberately **does not** introduce a server-side import-session collection, an import token, a `previewed → confirming → confirmed` state machine, or crash-recovery reconciliation. That stateful machinery is documented as a **future/conditional** enhancement (Requirement 16), to be added only if concurrency, audit, or reliability needs justify it. Idempotency and duplicate-safety in the initial release come entirely from the existing per-user `Hash_Dedup` at persistence.

This document specifies the **backend** repository (`money-mind-server`). It is the **source of truth** for the shared **Canonical_Transaction model**, the **Preview_Transaction model**, the **API contract**, the **status values**, and the **error codes** that the frontend spec (`money-mind-client/.kiro/specs/bank-statement-pdf-import/`) consumes. The existing Excel/JSON upload path (`POST /api/v1/transaction-logs/upload-data-from-file`) MUST remain functional and unchanged.

Scope is grounded in a completed feasibility spike (isolated under `money-mind-server/spike/pdf-extraction/`, outside `src/`) that proved: coordinate-aware extraction via `pdfjs-dist` works for the analyzed banks; in-memory password decryption works; OCR is not needed for the analyzed digital PDFs; deterministic extraction is viable; Gemini is not required as the primary parser.

## Glossary

- **Statement_PDF**: An uploaded bank statement file in PDF format.
- **PDF_Extractor**: The generic, bank-agnostic component that opens a PDF, detects encryption, decrypts with a supplied password, and extracts pages/lines/text with per-glyph coordinates. It has NO knowledge of banks, transaction modes, or column semantics.
- **Extracted_Document**: The generic, bank-agnostic representation produced by the PDF_Extractor: ordered pages, each with text lines, each line carrying positioned text cells (`text`, `x`, `y`, `width`, `height`). Raw extraction internals live here — never on Canonical_Transaction.
- **Bank_Definition**: The static description of a supported bank: its `bankId`, display name, detection signals, and date/column configuration. Lives in the Bank_Parser_Registry.
- **Bank_Detector**: The single component responsible for selecting a bank. It scores the Bank_Definitions in the registry against an Extracted_Document and returns ranked candidates. Detection is NOT performed by parsers.
- **Bank_Parser**: A bank-specific adapter that parses an Extracted_Document **for an already-selected bank** into `Raw_Transaction_Row[]`. It does NOT perform detection and does NOT access raw PDF bytes or PDF library internals.
- **Bank_Parser_Registry**: The registry mapping `bankId` → { Bank_Definition, Bank_Parser }. The single place a new bank is registered.
- **bankId**: A stable, controlled internal identifier for a bank (snake_case). Supported values in this feature: `kotak`, `dcb`, `idfc_first`, `hdfc`, `standard_chartered`, `sbi`. The display name (e.g. "IDFC FIRST Bank") is separate from `bankId`.
- **Raw_Transaction_Row**: A Bank_Parser output row containing recovered fields (date, valueDate, narration, referenceNumber, chequeNumber, debit, credit, balance) before canonical normalization. May carry parser diagnostics/provenance.
- **Transaction_Normalizer**: Converts `Raw_Transaction_Row[]` (+ Statement_Metadata) into `Canonical_Transaction[]`.
- **Canonical_Transaction**: The single internal representation of one transaction that PDF import produces and that (in a future migration) Excel could also produce. Focused on per-transaction business data only. Defined in Requirement 11.
- **Statement_Metadata**: Statement-level (not per-transaction) information: `bankId`, masked account number, IFSC, statement period, opening/closing balance (when available), source type, file metadata, parser version. Defined in Requirement 10.
- **Transaction_Validator**: Checks `Canonical_Transaction[]` and produces a Validation_Report with a document-level classification and per-row flags. Distinguishes hard failures from warnings (Requirement 12).
- **Validation_Report**: Structured result: document-level `classification` (`ok` | `warnings` | `failed`), `reconciliationAvailable` boolean, per-row flags (duplicate, warning), and human-readable reasons. Contains no sensitive raw statement dump.
- **Preview_Transaction**: A preview wrapper around a Canonical_Transaction, adding a response-scoped `rowId`, `duplicateStatus`, and `validationStatus`. Defined in Requirement 1.
- **Optional_Password**: A password supplied by the user as an optional field. It is used ONLY if the uploaded PDF is encrypted; if the PDF is not encrypted, the field is ignored. It is held only in memory for the duration of a single parse operation and is never persisted, logged, or sent to any third party.
- **Existing_Upload_Endpoint**: The current `POST /api/v1/transaction-logs/upload-data-from-file` (`{ rows, bankName }`) → `TransactionLogsService.uploadLogsFromFile`.
- **Existing_Transaction_Model**: The Mongoose `TransactionLogs` document + input DTO `ITransactionPayload`.
- **Hash_Dedup**: The existing per-user duplicate detection in `TransactionLogsService` (`date-narration-refNumber-deposit-withdrawal`, normalized).
- **Gemini_Provider**: The existing per-user LLM abstraction (`resolveLLM`). Out of scope as a primary parser; future fallback only.

## Status Values (shared contract)

The parse operation resolves to exactly one `status`. These strings are the shared contract with the frontend:
`password_required`, `password_incorrect`, `unsupported_file`, `file_too_large`, `unsupported_scanned`, `unsupported_bank`, `ambiguous_bank`, `extraction_failed`, `parse_failed`, `validation_failed`, `preview_ready`.

## Error Codes (shared contract)

Machine-readable `errorCode` values accompanying non-success outcomes (project convention: UPPER_SNAKE_CASE):
`PASSWORD_REQUIRED`, `INVALID_PASSWORD`, `UNSUPPORTED_FILE`, `FILE_TOO_LARGE`, `UNSUPPORTED_SCANNED`, `UNSUPPORTED_BANK`, `AMBIGUOUS_BANK`, `EXTRACTION_FAILED`, `PARSE_FAILED`, `VALIDATION_FAILED`, `UNAUTHORIZED`, `INTERNAL_ERROR`.

(Note: the session-lifecycle error codes `IMPORT_IN_PROGRESS`, `IMPORT_SESSION_EXPIRED`, and `IMPORT_SESSION_NOT_FOUND` are intentionally **not** in this release — there is no server-side session. They are reserved for the future stateful enhancement, Requirement 16.)

## Requirements

### Requirement 1: Preview Transaction Identity (rowId)

**User Story:** As the frontend, I want a stable identifier for each previewed transaction, so that I can make per-row import decisions and re-send the reviewed rows for confirmation.

#### Acceptance Criteria

1. THE backend SHALL represent each previewed transaction as a Preview_Transaction of the shape `{ rowId: string, transaction: Canonical_Transaction, duplicateStatus: 'unique' | 'duplicate', validationStatus: 'ok' | 'warning' }`.
2. THE `rowId` SHALL be generated by the backend and SHALL be unique within a single parse response (e.g. sequential `r{index}` or a short opaque id).
3. THE Canonical_Transaction SHALL NOT contain `rowId` or any database identifier; `rowId` SHALL exist only on the Preview_Transaction.
4. THE `rowId` is a preview-only construct meaningful within a single parse→review→confirm cycle on the client; the backend SHALL NOT persist `rowId` onto the Existing_Transaction_Model.
5. Because the initial release is stateless, THE backend SHALL NOT rely on `rowId` to look up server-side state at confirmation; the client re-sends the reviewed transaction rows themselves (Requirement 14). `rowId` primarily serves the client's own review UI.
6. WHEN a statement is previewed, THE backend SHALL produce exactly one Preview_Transaction per successfully identified transaction row, each with a unique `rowId`.
7. **Validation-status invariant.** `Preview_Transaction.validationStatus` SHALL take only the values `'ok'` or `'warning'` — there is NO row-level `'failed'`. A document-level HARD validation failure (Validation_Report `classification = 'failed'`) causes parse to return `validation_failed` with NO preview returned; therefore a Preview_Transaction is only ever created for documents classified `ok` or `warnings`.

### Requirement 2: Stateless Parse and Confirm (no server-side session)

**User Story:** As a user, I want to upload a PDF, review the parsed transactions, and confirm the import without the server retaining my statement, so that my sensitive data is not stored.

#### Acceptance Criteria

1. THE parse operation SHALL be **stateless**: it SHALL return the preview (Preview_Transaction[] + Statement_Metadata + Validation_Report) in the HTTP response body and SHALL NOT persist any server-side session, token, PDF, decrypted PDF, or password.
2. THE confirm operation SHALL accept the reviewed transaction rows from the client and SHALL persist them via the existing `TransactionLogsService`; it SHALL NOT require a server-side lookup of previously-parsed state.
3. Duplicate-safety and idempotency in this release SHALL rely on the existing per-user `Hash_Dedup` at persistence: re-sending the same rows results in the duplicates being skipped, not re-inserted.
4. THE backend SHALL scope both parse and confirm to the authenticated user (`authHandler.userAccess`).
5. **No server-side import session, import token, `previewed/confirming/confirmed` state machine, or crash-recovery reconciliation SHALL be introduced in this release.** Those are documented as a future/conditional enhancement (Requirement 16).
6. **Preview size cap.** THE parse operation SHALL enforce an implementation-time-configurable maximum previewed transaction count and maximum response size. WHEN a statement exceeds the cap, THE backend SHALL return `validation_failed` with a clear "statement too large for preview" reason and SHALL NOT return a partial preview. This SHALL NOT introduce asynchronous processing.

### Requirement 3: Confirmation and Duplicate Safety

**User Story:** As a user, I want confirming (or accidentally re-submitting) to never double-import, so that my ledger stays correct.

#### Acceptance Criteria

1. WHEN a confirm request is received, THE backend SHALL map the selected Canonical_Transaction rows onto `ITransactionPayload` and persist them via the existing `TransactionLogsService.uploadLogsFromFile`, which applies per-user `Hash_Dedup`.
2. WHEN the same rows are confirmed twice (network retry, double-click, re-submit), THE backend SHALL NOT create duplicate transactions: `Hash_Dedup` rejects rows matching the user's existing transactions and they are counted in `skipped`.
3. THE confirm response SHALL return `{ inserted, skipped, uploadKey }` consistent with the Existing_Upload_Endpoint semantics.
4. THE initial release SHALL NOT implement overwrite of an existing transaction; a duplicate is skipped, matching current Excel behavior (documented limitation).
5. Confirmation SHALL be user-scoped; rows are always persisted under the authenticated user.

### Requirement 4: PDF Upload Intake and File Validation

**User Story:** As an authenticated user, I want to upload a bank statement PDF directly, so that I do not have to convert it to Excel first.

#### Acceptance Criteria

1. THE backend SHALL expose an authenticated endpoint that accepts a single PDF file upload for the current user (Requirement 13).
2. WHEN the uploaded file's content type is not `application/pdf` OR its leading bytes are not `%PDF-`, THE backend SHALL reject it with status `unsupported_file` / `UNSUPPORTED_FILE` and SHALL NOT attempt extraction.
3. WHEN the uploaded file exceeds the configured maximum size (implementation-time configuration; default aligned with the existing 10 MB body limit), THE backend SHALL reject it with status `file_too_large` / `FILE_TOO_LARGE`.
4. THE backend SHALL require a valid authenticated user (`authHandler.userAccess`) on every PDF import endpoint.
5. THE PDF import endpoints SHALL be additive and SHALL NOT alter the Existing_Upload_Endpoint's behavior or contract.

### Requirement 5: Encryption Detection and Optional Password

**User Story:** As a user, I want to provide a password only as an optional field, so that encrypted statements work and non-encrypted statements need nothing extra.

#### Acceptance Criteria

1. THE parse operation SHALL accept `password` as an **optional** field. WHEN the uploaded PDF is not encrypted, THE backend SHALL ignore the `password` field entirely and proceed to extraction.
2. WHEN a Statement_PDF is encrypted and no password (or an empty password) was supplied, THE backend SHALL return status `password_required` / `PASSWORD_REQUIRED` so the frontend can prompt.
3. WHEN a Statement_PDF is encrypted and the supplied password is correct, THE backend SHALL decrypt it in memory and proceed to extraction.
4. WHEN a Statement_PDF is encrypted and the supplied password is incorrect, THE backend SHALL return status `password_incorrect` / `INVALID_PASSWORD` and SHALL allow re-entry.
5. THE encryption/password states (`password_required` vs `password_incorrect`) SHALL be distinct and machine-readable.
6. Because the release is stateless, the standard flow on `password_required` / `password_incorrect` is that the frontend re-submits the same PDF **with** the password; the backend SHALL NOT persist the original PDF to avoid re-upload.

### Requirement 6: Password Confidentiality

**User Story:** As a user, I want my statement password never stored or exposed, so that my credentials stay safe.

#### Acceptance Criteria

1. THE backend SHALL hold the Optional_Password only in memory for the duration of a single parse operation.
2. THE backend SHALL NOT persist the Optional_Password to any database, file, cache, environment variable, S3 object, or any persisted state.
3. THE backend SHALL NOT write the Optional_Password to any application log, CloudWatch entry, analytics event, error/telemetry payload, stack trace, or API response.
4. THE request logger SHALL redact the PDF import password field (extending the existing `SENSITIVE_BODY_FIELDS` redaction in `src/app.ts`).
5. THE backend SHALL NOT transmit the Optional_Password (or raw PDF bytes) to the Gemini_Provider or any third-party service.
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
3. Core changes (to PDF_Extractor, Bank_Detector algorithm, Transaction_Normalizer, Transaction_Validator, persistence, or API) SHALL be required ONLY when a new bank introduces a capability not supported by the existing generic contracts; this SHALL be treated as the exception, not the norm.
4. A Bank_Parser SHALL consume only the Extracted_Document and its own Bank_Definition config, SHALL NOT access raw PDF bytes/paths/library internals, and SHALL NOT persist data or call the transaction database.

### Requirement 10: Statement Metadata (separate from transactions)

**User Story:** As the system, I want statement-level facts kept once per import, so that I do not duplicate them on every transaction.

#### Acceptance Criteria

1. THE backend SHALL define a Statement_Metadata structure containing: `bankId`, `accountNumberMasked` (masked, never full), `ifsc` (when available), `statementPeriodStart`/`statementPeriodEnd` (when available), `openingBalance`/`closingBalance` (when available), `sourceType` (`pdf`), file metadata (e.g. page count, size), and `parserVersion`.
2. THE Statement_Metadata SHALL be returned in the parse response and MAY inform validation; it SHALL NOT be duplicated onto each Canonical_Transaction.
3. THE backend SHALL NOT store full (unmasked) account numbers anywhere; account numbers SHALL be masked before any logging or response.
4. Statement-level balances (opening/closing) SHALL be represented in Statement_Metadata, not repeated per transaction (the per-transaction running `closingBalance`, where a bank provides it, MAY remain on the transaction for reconciliation).
5. At confirmation, the bank display name (`bankName`) passed to the existing pipeline SHALL be derived from Statement_Metadata.

### Requirement 11: Canonical Transaction Model

**User Story:** As the system, I want one focused per-transaction representation, so that I do not carry statement-level or extraction-level noise into persistence.

#### Acceptance Criteria

1. THE Canonical_Transaction SHALL contain the MANDATORY fields: `transactionDate` (valid date), `narration` (non-empty string), `amount` (positive number), `direction` (`credit` | `debit`).
2. THE Canonical_Transaction MAY contain the OPTIONAL fields, populated only when the source provides them: `valueDate`, `referenceNumber`, `chequeNumber`, `runningBalance` (the per-row closing balance where the bank prints one), `transactionMode` (`UPI` | `NEFT` | `RTGS` | `IMPS` | `ATM` | `POS` | `CHARGE` | `INTEREST` | `REVERSAL` | `CASH` | `OTHER`), and `isCash`.
3. THE Canonical_Transaction SHALL NOT contain: `rowId` or any DB id (Requirement 1), statement-level fields (`bankId`, account number, IFSC, statement period, opening/closing balance — these live in Statement_Metadata), or PDF-extraction internals (`rawText`, glyph coordinates, page layout — Requirement 17).
4. THE Canonical_Transaction SHALL be convertible into the Existing_Transaction_Model input (`ITransactionPayload`) for confirmation WITHOUT requiring any change to the Existing_Transaction_Model in the initial release: `direction` maps to `depositAmount`/`withdrawlAmount` + `isCredit`, `transactionDate`→`date`, plus `narration`, `isCash`, `referenceNumber`→`refNumber`, `valueDate`, `runningBalance`→`closingBalance`; `bankName` (display) comes from Statement_Metadata at confirmation.
5. WHERE a Canonical_Transaction optional field has no corresponding persisted field on the Existing_Transaction_Model today (e.g. `transactionMode`), THAT field SHALL simply not be persisted in the initial release; persisting it is a separate, future, additive task (Requirement 15) and SHALL NOT block the initial release.

### Requirement 12: Validation — Hard Failure vs Warning, and Conditional Reconciliation

**User Story:** As a user, I want mis-parsed statements caught, but I do not want imports blocked merely because a bank omits balances.

#### Acceptance Criteria

1. THE Transaction_Validator SHALL classify each document as `ok`, `warnings`, or `failed`.
2. THE following SHALL be HARD FAILURES (classification `failed`, no preview returned): transaction boundaries cannot be determined; a mandatory field (`transactionDate`, `amount`, `direction`) is missing/unparseable on a row; a row has both debit and credit when the bank format does not permit it; malformed rows; evidence of major missing transaction rows; the parser could not reliably determine required columns; a serious reconciliation failure (defined in 12.6); corrupted/incomplete extraction; statement exceeds the preview size cap (Requirement 2.6).
3. THE following SHALL be WARNINGS (classification `warnings`, import allowed after explicit user review): an optional `referenceNumber` missing; `valueDate` unavailable; running balance not exposed by the statement; other non-critical metadata unavailable; minor/isolated reconciliation discrepancy within a defined tolerance boundary.
4. A reconciliation mismatch SHALL NOT automatically be a warning; its severity SHALL be determined by rules in 12.6.
5. THE Transaction_Validator SHALL expose `reconciliationAvailable: boolean` on the Validation_Report.
6. **Conditional reconciliation:**
   - WHEN sufficient balance information is available (running balance and/or opening+closing balances), THE Transaction_Validator SHALL set `reconciliationAvailable = true` and SHALL verify `previousBalance ± amount ≈ currentBalance` per row and/or `openingBalance + Σcredits − Σdebits ≈ closingBalance` within a defined rounding tolerance. A single/large systemic break SHALL be a HARD FAILURE; an isolated minor discrepancy within tolerance MAY be a WARNING.
   - WHEN the statement does not provide sufficient balance information, THE Transaction_Validator SHALL set `reconciliationAvailable = false` and SHALL NOT fail the import for lack of reconciliation; it SHALL instead rely on structural/completeness validations (field validity, boundary integrity, and completeness anchors such as Kotak's `#` sequence).
7. THE Transaction_Validator SHALL detect header/footer contamination rows not excluded by the parser and SHALL mark them.
8. THE Transaction_Validator SHALL mark duplicates against the user's existing transactions using Hash_Dedup (`duplicateStatus` on the Preview_Transaction).
9. WHEN classification is `failed`, THE backend SHALL return `validation_failed` and SHALL NOT return a preview for confirmation.
10. THE backend SHALL NEVER persist a previewed batch without an explicit user confirmation step (Requirement 13), regardless of classification.

### Requirement 13: API Contract (Parse and Confirm)

**User Story:** As the frontend, I want a precise contract with HTTP semantics and error codes, so that integration is reliable.

#### Acceptance Criteria

1. THE backend SHALL provide a **parse** operation (multipart PDF + optional `password` + optional `bankHint`) that resolves to exactly one shared `status` (see Status Values). On `preview_ready` it SHALL return `{ status: 'preview_ready', bankId, statementMetadata, previewTransactions: Preview_Transaction[], validationReport }`. It SHALL NOT return an import token (there is no server-side session).
2. THE backend SHALL provide a **confirm** operation whose request body carries the reviewed rows and the bank display name — `{ bankName, transactions: Canonical_Transaction[] }` (or an equivalent selected-rows payload) — and persists them via the existing `TransactionLogsService`, returning `{ inserted, skipped, uploadKey }`.
3. THE parse operation SHALL NOT persist any transaction; only confirm SHALL persist.
4. **HTTP semantics** — EXACT, using only the HTTP status codes the project defines in `src/constant/index.ts` `statusCode` (`200`, `400`, `401`, `404`, `409`; uncaught → `500` via `app.ts`). No 403/410/413/415/422. This mapping is authoritative and SHALL be identical in the frontend spec:
   - `preview_ready` → 200; confirm success → 200.
   - `password_required` → 200, body `{ status:'password_required', errorCode:'PASSWORD_REQUIRED' }` (a normal branch of the flow, not a request error).
   - `password_incorrect` → 400 `INVALID_PASSWORD`.
   - `unsupported_file` → 400 `UNSUPPORTED_FILE`; `file_too_large` → 400 `FILE_TOO_LARGE`.
   - `unsupported_scanned` → 400 `UNSUPPORTED_SCANNED`; `unsupported_bank` → 400 `UNSUPPORTED_BANK`; `ambiguous_bank` → 400 `AMBIGUOUS_BANK`.
   - `extraction_failed` → 400 `EXTRACTION_FAILED`; `parse_failed` → 400 `PARSE_FAILED`; `validation_failed` → 400 `VALIDATION_FAILED` (with report).
   - foreign/unauthenticated request → 401 `UNAUTHORIZED`.
   - unexpected error → 500 `INTERNAL_ERROR`.
5. Every non-success response SHALL include a machine-readable `errorCode` (see Error Codes) and a user-safe message; responses SHALL NEVER include the Optional_Password, raw PDF bytes, or glyph-level coordinate dumps.
6. THE confirm operation SHALL be user-scoped (Requirement 2) and duplicate-safe via `Hash_Dedup` (Requirement 3).
7. THE parse operation SHALL complete synchronously within the platform request timeout for typical statements (Requirement 18); async processing is future/conditional (Requirement 18) and SHALL NOT be part of the initial contract unless proven necessary.

### Requirement 13A: Row Selection Semantics at Confirmation

**User Story:** As a user, I want precise control over which previewed rows import, so that duplicates and selections behave predictably.

Because the release is stateless, the client controls selection by choosing which rows to include in the confirm payload. The following is authoritative (mirrored in the frontend spec):

#### Acceptance Criteria

1. THE client SHALL send in the confirm request exactly the rows the user chose to import; rows the user deselected SHALL simply be omitted from the payload.
2. THE default client behavior SHALL mirror the existing Excel/JSON import: include every `unique` row and omit every `duplicate` row, unless the user overrides per row.
3. WHEN a row the user chose to import is in fact a duplicate of an existing transaction, THE backend `Hash_Dedup` SHALL still skip it at persistence and count it in `skipped`; the initial release SHALL NOT overwrite existing transactions.
4. THE returned `{ inserted, skipped }` counts SHALL reflect the actual persistence outcome after `Hash_Dedup` (`inserted` counts rows truly written; `skipped` counts rows not written due to dedup).
5. THE backend SHALL validate that each confirmed row is a well-formed Canonical_Transaction; a malformed row SHALL cause a `400` `VALIDATION_FAILED` and SHALL NOT import a partial batch silently.

### Requirement 14: Statement File Cleanup

**User Story:** As a security-conscious user, I want the uploaded statement removed after processing, so that my financial file is not retained.

#### Acceptance Criteria

1. THE backend SHALL process the uploaded PDF transiently in memory and SHALL free/discard the PDF bytes as soon as extraction completes (before the rest of the parse pipeline runs on the extracted data).
2. IF any temporary file artifact is written at any point (incl. Lambda `/tmp` or a multipart temp file), THEN THE backend SHALL delete it before the request completes, on BOTH success and error paths (e.g. in a `finally` block).
3. After the confirm step persists the transactions to the database, no copy of the source PDF, decrypted PDF, or extracted raw content SHALL remain anywhere server-side.
4. THE backend SHALL NOT commit, upload to durable storage, or otherwise retain the statement PDF at any point.
5. IF original-PDF retention is ever introduced, THEN it SHALL be a separate, documented requirement (purpose, encryption at rest, user-scoped access, retention period, deletion policy); absent that, the PDF SHALL NOT be retained.

### Requirement 14A: Distinct Bank Names Endpoint (bank-selector support)

**User Story:** As a user, I want to pick a consistent bank name when importing, so that my transactions are not fragmented across spelling variants ("IDFC" vs "Idfc First Bank").

Bank identity is stored today as a free-text `bankName` string on `TransactionLogs` (no `bankId` column; a `bankId` migration is a documented future item, not this release). To keep names consistent WITHOUT a migration, the client offers a controlled bank selector whose options are the union of the canonical supported-bank display names and the names the user already has. This requirement provides the latter.

#### Acceptance Criteria

1. THE backend SHALL expose an authenticated `GET /transaction-logs/bank-names` that returns the distinct, non-empty `bankName` values across the requesting user's transactions, sorted.
2. THE endpoint SHALL be read-only, user-scoped, and SHALL NOT modify any data or schema.
3. WHEN the user has no transactions, THE endpoint SHALL return an empty array (the client still offers the canonical supported-bank names).
4. THE client SHALL union this list with the canonical supported-bank display names to populate its bank selector; for PDF import the detected bank's canonical display name SHALL be pre-selected.

### Requirement 15: Existing Transaction Model and Excel Untouched in Initial Release

**User Story:** As an existing user, I want my current Excel import and data model unchanged, so that this feature introduces no regression.

#### Acceptance Criteria

1. THE initial release SHALL NOT modify the `TransactionLogs` schema/model solely to store PDF-derived metadata; the PDF path SHALL map Canonical_Transaction onto the existing `ITransactionPayload` fields the pipeline already persists.
2. IF an essential requirement genuinely cannot be met by the existing persistence model, THEN the exact gap SHALL be documented and raised as a separate, explicitly-reviewable future task — the model SHALL NOT be modified automatically in the initial release.
3. THE Existing_Upload_Endpoint and its request/response contract SHALL remain functional and unchanged.
4. THE initial release SHALL NOT refactor or re-route the existing client-side Excel importer; Excel→Canonical convergence is a separate, future migration (documented, not implemented now).
5. Both import paths SHALL continue to converge on the same persistence, Hash_Dedup, and categorization pipeline (Excel via its current path; PDF via confirm→`TransactionLogsService`).

### Requirement 16: Future/Conditional — Stateful Import Session

**User Story:** As the team, I want a documented path to add server-side sessions later, so that we can adopt them if concurrency/audit/reliability needs arise, without redoing parsing.

#### Acceptance Criteria

1. THE design SHALL document (not build) an optional future enhancement introducing a short-lived, user-scoped `Statement_Import_Session` (TTL Mongo collection), an opaque `Import_Token`, a `previewed → confirming → confirmed` state machine, and the associated error codes (`IMPORT_IN_PROGRESS`, `IMPORT_SESSION_EXPIRED`, `IMPORT_SESSION_NOT_FOUND`).
2. THIS enhancement SHALL NOT be implemented unless explicitly approved; the extraction, detection, parsing, normalization, and validation components SHALL be reusable unchanged if it is added.
3. THE session, if added, SHALL still NEVER store the PDF or the password.

### Requirement 17: Security, Privacy, and Logging

**User Story:** As a user, I want my statement contents kept confidential, so that sensitive data is not leaked via logs or third parties.

#### Acceptance Criteria

1. THE backend SHALL NOT log full statement contents, narrations, amounts, balances, account numbers, or the Optional_Password to application logs or CloudWatch.
2. THE backend SHALL log only non-sensitive operational metadata (page counts, row counts, timing, `bankId`, validation classification).
3. WHERE account numbers appear, THE backend SHALL mask them before any storage or logging.
4. THE backend SHALL scope every PDF import operation to the authenticated user and reject cross-user access.
5. THE Canonical_Transaction SHALL NOT contain `rawText` or extraction internals (kept in Extracted_Document / diagnostics only).
6. THE backend SHALL NOT transmit statement contents, raw PDF bytes, or the Optional_Password to the Gemini_Provider or any third-party service in the initial implementation.

### Requirement 18: Gemini is Future-Only

**User Story:** As the team, I want a defined but unbuilt AI extension point, so that we ship deterministic-first and add AI later safely.

#### Acceptance Criteria

1. THE initial implementation SHALL use deterministic extraction + bank parsers as the sole transaction source and SHALL NOT call the Gemini_Provider during PDF import.
2. THE design SHALL define an extension point where, in a future phase, low-confidence/ambiguous rows MAY be routed to the Gemini_Provider for repair, followed by strict re-validation and user review.
3. THE Gemini fallback SHALL NOT be implemented unless explicitly included in an approved scope.
4. IF/when implemented, THEN it SHALL reuse `resolveLLM`, send only minimal masked ambiguous rows (never whole statements or passwords), and existing AI logging SHALL be verified not to expose financial statement content.

### Requirement 19: Testing, Financial Integrity, and Fixtures

**User Story:** As a developer, I want deterministic, financially-verified, regression-safe tests, so that adding Bank #7 cannot silently break Bank #1.

#### Acceptance Criteria

1. THE backend SHALL have unit tests for: extraction line/coordinate grouping, bank detection scoring, date parsing (all supported formats incl. Standard Chartered `Mmm DD` + year inference), coordinate column mapping, transaction-boundary detection, debit/credit assignment, narration merging, normalization, and validation (hard-fail vs warning, conditional reconciliation).
2. THE backend SHALL have per-bank golden tests that assert **financial integrity**, not just JSON shape: where the data is available for a fixture, tests SHALL assert expected transaction count, total debits, total credits, opening balance, closing balance, final running balance, and per-row dates/direction/amounts/key references; and SHALL assert `openingBalance + Σcredits − Σdebits ≈ closingBalance` when reconciliation is available.
3. Expected financial values SHALL come from actual statement data, NOT invented; where values cannot be safely committed, they SHALL be maintained as private/local fixtures.
4. **Fixture strategy — two levels:** (a) **committed deterministic fixtures** = sanitized `extracted-document.json` + `expected-transactions.json` per bank for parser regression; (b) **private/manual real PDF fixtures** kept OUT of git for local/integration/release validation. The spec SHALL document how a developer runs the private tests without exposing financial data.
5. Real financial PDFs SHALL NOT be committed to git unless sanitized and approved; NO password SHALL appear in any test, fixture, or CI configuration.
6. THE regression suite SHALL run every supported bank's golden comparison on each change, so a regression in one bank is caught regardless of which bank changed.
7. All six banks — `kotak`, `dcb`, `idfc_first`, `hdfc`, `standard_chartered`, `sbi` — SHALL have a real Bank_Parser with golden fixtures derived from real statements. (SBI is now included as a full parser because a real SBI transaction statement is available.)

### Requirement 20: Performance, Sync-First, and Lambda Compatibility

**User Story:** As an operator, I want the feature to run within Lambda limits using simple synchronous processing.

#### Acceptance Criteria

1. THE selected PDF technology (`pdfjs-dist`) SHALL run on AWS Lambda `nodejs20.x` with no native binary required for extraction; the rendering-only `canvas` dependency SHALL be excluded from the deployment.
2. THE deployed extraction footprint SHALL remain within Lambda package limits after esbuild bundling/tree-shaking; extraction SHALL operate on in-memory bytes and SHALL NOT require `/tmp` for the digital PDFs in scope.
3. THE initial release SHALL use SYNCHRONOUS parse→preview (Upload → Process → Preview) and SHALL NOT introduce queue/job/async infrastructure unless production measurement proves the largest statements risk exceeding the Lambda timeout.
4. Asynchronous processing SHALL be documented as future/conditional architecture only.
5. Performance expectations SHALL use the spike measurements as an indicative baseline (not a guarantee): sub-second extraction for small statements; low hundreds of milliseconds extraction for the largest analyzed sample (73-page IDFC ≈ 150 ms in the spike). Production Lambda timings SHALL be validated during implementation.

## Out of Scope (initial release)

- OCR for scanned/image PDFs (no analyzed PDF requires it).
- Gemini as primary or fallback parser (deterministic only; fallback is future, separately approved).
- Server-side import session / import token / state machine / crash-recovery reconciliation (future/conditional, Requirement 16).
- `TransactionLogs` schema expansion for PDF metadata (deferred; separate additive task).
- Excel→Canonical convergence / any change to the existing Excel importer (future migration).
- Asynchronous/queue processing (future/conditional).
