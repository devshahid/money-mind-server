# Design Document — Bank Statement PDF Import (Backend)

## Overview

This design adds a backend PDF statement ingestion pipeline to `money-mind-server` (serverless Express + MongoDB/Mongoose, AWS Lambda `nodejs20.x`). Generic PDF processing is fully decoupled from bank-specific parsing; PDF import produces a **Canonical_Transaction** that maps onto the **existing** persistence pipeline **without changing the database**. Grounded in the completed feasibility spike (`money-mind-server/spike/pdf-extraction/`, isolated outside `src/`).

**Architecture stance: stateless preview.** The parse operation returns the preview in the HTTP response and stores nothing server-side. Confirmation re-sends the reviewed rows, which are persisted through the existing `TransactionLogsService`. There is **no** server-side import session, no import token, and no `previewed → confirming → confirmed` state machine in this release. This mirrors the current Excel flow (browser parses, holds rows, posts them back) and keeps the new surface area small. Duplicate-safety and retry-safety come entirely from the existing per-user `Hash_Dedup` at persistence. The stateful-session approach is preserved as a documented **future/conditional** enhancement (see "Future / Conditional").

This document is the **source of truth** for the shared **Canonical_Transaction**, **Preview_Transaction**, **API contract**, **status values**, and **error codes**. The frontend spec references these and MUST NOT redefine them.

## Current Architecture Integration (facts observed in the repo)

- **Excel parsing is client-side today.** The browser (SheetJS) posts `{ rows, bankName }` to `POST /api/v1/transaction-logs/upload-data-from-file`. The backend has **no file intake, no multipart middleware, no S3, no PDF/OCR**.
- **Persistence**: `src/modules/transactions/transaction.service.ts` `TransactionLogsService.uploadLogsFromFile(logs: ITransactionPayload[], bankName)` stores `TransactionLogs` with per-user `hashMap` dedup and a per-batch `uploadKey` (uuid), `status:'PENDING'`. Returns `{ inserted, skipped, uploadKey }`.
- **DTO** `ITransactionPayload`: `{ closingBalance, date, depositAmount, narration, refNumber, valueDate, withdrawlAmount, isCash }`. **Stored** `ITransactionLogs` persists `transactionDate, narration, amount, isCredit, isCash, bankName, hashMap, uploadKey, category, label, notes, ai*`. (`closingBalance`, `refNumber`, `valueDate` are accepted by the DTO but not persisted today — fine, we only need the fields the pipeline already stores.)
- **Date parsing**: `src/utils/common.ts` `parseFlexibleDate` (strict dayjs, fixed formats). Standard Chartered needs `Mmm DD` + year inference added.
- **Middleware**: `src/app.ts` `express.json({limit:'10mb'})`, helmet, CORS, request logger redacting `apiKey`/`password` via `SENSITIVE_BODY_FIELDS`.
- **Serverless**: single proxy Lambda, 512 MB, 29 s timeout, esbuild bundling (`external: @aws-sdk/*`).
- **Response conventions**: controllers extend `ResponseHandler`; errors via `ApiError`/`CustomError`/`ClientError`. HTTP status choices below follow these conventions and match the frontend spec exactly.

## Target Architecture

```
        (multipart PDF + OPTIONAL password + optional bankHint)
Client ── POST /transaction-logs/statement/parse ─▶ Statement Controller
                                                        │
                                                        ▼
                                            Statement Ingestion Service (orchestrator)
  Intake/Validate ─▶ PDF_Extractor ─▶ Bank_Detector ─▶ Bank_Parser ─▶ Normalizer ─▶ Validator
  (type/size/magic) (pdfjs-dist,      (registry        (selected      (Raw→        (hard-fail vs
                     encryption,       signals →        bankId only)   Canonical)   warning;
                     optional pwd,     bankId)                                       conditional
                     coords; free                                                    reconciliation;
                     PDF bytes                                                       dedup marking)
                     after extract)
                                                        │
                     status: preview_ready → return preview IN RESPONSE BODY
                     (Preview_Transaction[] + Statement_Metadata + Report; NO PDF/password; NOTHING stored)
                                                        │
Client reviews rows in browser, selects which to import
                                                        │
Client ── POST /transaction-logs/statement/confirm ─────┘  ({ bankName, transactions: Canonical_Transaction[] })
                                                        ▼
                    map Canonical_Transaction → ITransactionPayload
                                                        ▼
                    Existing TransactionLogsService.uploadLogsFromFile (persist once, hashMap dedup, uploadKey)
                                                        ▼
                    Existing (separate, user-triggered) AI categorization  [unchanged]
```

**Invariants:** PDF*Extractor knows nothing about banks. Bank_Detector is the \_only* detector. Bank_Parser only parses an already-selected bank. Canonical_Transaction carries no rowId/DB id, no statement-level fields, no extraction internals. Nothing is stored server-side between parse and confirm.

## Data Models (shared contract)

### Canonical_Transaction (per-transaction only)

```
{
  transactionDate: Date            // MANDATORY, valid
  narration: string                // MANDATORY, non-empty
  amount: number                   // MANDATORY, > 0
  direction: 'credit' | 'debit'    // MANDATORY
  // OPTIONAL (only when the source provides them):
  valueDate?: Date
  referenceNumber?: string
  chequeNumber?: string
  runningBalance?: number          // per-row closing balance where the bank prints one
  transactionMode?: 'UPI'|'NEFT'|'RTGS'|'IMPS'|'ATM'|'POS'|'CHARGE'|'INTEREST'|'REVERSAL'|'CASH'|'OTHER'
  isCash?: boolean
}
```

NOT present: `rowId`/DB id, `rawText`/coordinates, `bankId`/account/IFSC/statement period/opening-closing (statement-level → Statement_Metadata).

### Statement_Metadata (per-import)

```
{ bankId, accountNumberMasked, ifsc?, statementPeriodStart?, statementPeriodEnd?,
  openingBalance?, closingBalance?, sourceType:'pdf', file:{pageCount,sizeBytes}, parserVersion }
```

Returned in the parse response. Not persisted (except that `bankName` derived from it is passed to the existing pipeline at confirm).

### Preview_Transaction (response scope)

```
{ rowId: string,                       // backend-generated, unique within this parse response
  transaction: Canonical_Transaction,
  duplicateStatus: 'unique'|'duplicate',
  validationStatus: 'ok'|'warning' }
```

`rowId` generation: sequential/opaque per response (e.g. `r{index}` or a short uuid). It exists to help the client's review UI; it is **not** used to look up server-side state (there is none) and is never persisted.

### Validation_Report

```
{ classification: 'ok'|'warnings'|'failed',
  reconciliationAvailable: boolean,
  reasons: string[],                    // user-safe, non-sensitive
  perRow: { [rowId]: { validationStatus, flags: string[] } } }
```

### Confirm request payload

```
{ bankName: string,                     // display name from Statement_Metadata
  transactions: Canonical_Transaction[] }  // the rows the user chose to import
```

The client sends exactly the rows to import (deselected rows are omitted). The backend maps each to `ITransactionPayload` and calls the existing service. `Hash_Dedup` makes re-submission safe.

## API Contract (shared with frontend)

Under the existing `/api/v1/transaction-logs` router, authenticated (`authHandler.userAccess`).

### `POST /transaction-logs/statement/parse` (multipart)

- **Request**: `file` (PDF, required), `password` (OPTIONAL, transient — used only if the PDF is encrypted), `bankHint` (optional).
- **Response**: `{ status, errorCode?, ... }`; `status` ∈ Status Values. On `preview_ready`: `{ status:'preview_ready', bankId, statementMetadata, previewTransactions, validationReport }`. **No importToken.**
- Never persists; never returns password/PDF bytes/coordinates.

### `POST /transaction-logs/statement/confirm`

- **Request**: `{ bankName, transactions: Canonical_Transaction[] }`.
- **Response**: `{ inserted, skipped, uploadKey }`. Retry-safe via `Hash_Dedup`.

### Status → HTTP → errorCode (EXACT, must match frontend spec identically)

The project defines exactly these HTTP status codes (`src/constant/index.ts` `statusCode`): `200 SUCCESS`, `400 BADREQUEST`, `401 UNAUTHORIZED`, `404 NOT_FOUND`, `409 CONFLICT`. `ClientError`/`CustomError` default to 400; `AuthError` to 401; uncaught errors fall through `app.ts` to 500. The contract below uses ONLY these codes — no 403/410/413/415/422.

| status                       | HTTP | errorCode             |
| ---------------------------- | ---- | --------------------- |
| `preview_ready` / confirm ok | 200  | —                     |
| `password_required`          | 200  | `PASSWORD_REQUIRED`   |
| `password_incorrect`         | 400  | `INVALID_PASSWORD`    |
| `unsupported_file`           | 400  | `UNSUPPORTED_FILE`    |
| `file_too_large`             | 400  | `FILE_TOO_LARGE`      |
| `unsupported_scanned`        | 400  | `UNSUPPORTED_SCANNED` |
| `unsupported_bank`           | 400  | `UNSUPPORTED_BANK`    |
| `ambiguous_bank`             | 400  | `AMBIGUOUS_BANK`      |
| `extraction_failed`          | 400  | `EXTRACTION_FAILED`   |
| `parse_failed`               | 400  | `PARSE_FAILED`        |
| `validation_failed`          | 400  | `VALIDATION_FAILED`   |
| foreign token / unauth       | 401  | `UNAUTHORIZED`        |
| unexpected                   | 500  | `INTERNAL_ERROR`      |

Notes: `password_required` is a normal 200 flow-branch (body carries `status`/`errorCode`), not a request error. All client-side request faults map to the project's single 400. There are **no** `IMPORT_IN_PROGRESS` / `IMPORT_SESSION_EXPIRED` / `IMPORT_SESSION_NOT_FOUND` codes in this release — those belong to the future stateful-session enhancement. This table is authoritative and is duplicated verbatim in the frontend spec.

### Duplicate safety at confirmation (no state machine needed)

Because the client re-sends the rows themselves, the only idempotency mechanism is the existing per-user `Hash_Dedup` in `uploadLogsFromFile`:

- First confirm: unique rows inserted, duplicates (against the user's existing transactions) skipped.
- Accidental re-confirm / network retry / double-click: the same rows are hashed; every row now matches an existing transaction and is skipped. Result: `inserted: 0` on the replay, no duplicates.

This is exactly how the current Excel import behaves. No session, no token, no atomic status guard, no crash-recovery reconciliation. The tradeoff (accepted): a replay is a second call through the pipeline rather than a cheap cached lookup — negligible for statement-sized batches, and it removes an entire subsystem.

## Component Responsibilities

- **Statement Controller** (`statement/statement.controller.ts`): auth, multipart parse, delegate, map outcomes to HTTP+errorCode; never leak password/bytes.
- **Statement Ingestion Service** (`statement.service.ts`): run the parse pipeline; hold password in-memory only; build Preview_Transaction[]; return preview. For confirm: map Canonical_Transaction[] → `ITransactionPayload[]` and call `TransactionLogsService.uploadLogsFromFile`. Holds no state between calls.
- **Intake** (`pipeline/intake.ts`): content-type + `%PDF-` magic + size checks, then extract once and classify password, malformed and scanned outcomes.
- **PDF_Extractor** (`pipeline/pdfExtractor.ts`): `pdfjs-dist` legacy build; detect encryption; decrypt with optional password; pages→lines→cells; scanned flag; **fresh Uint8Array copy per open attempt** (pdf.js detaches buffers, confirmed in spike); `standardFontDataUrl`; `canvas` excluded. Releases PDF.js resources after extraction. No bank logic.
- **Bank_Detector** (`detector/bankDetector.ts`): sole detector; score registry Bank_Definitions; return ranked `{bankId,confidence}`; thresholds are implementation-time config.
- **Bank_Parser + Registry** (`banks/`): `banks/types.ts` (contract), `banks/registry.ts` (`bankId → {definition, parser}`), per-bank folders `banks/kotak|dcb|idfc_first|hdfc|standard_chartered|sbi/`. Each bank has a real definition + parser. Parser parses selected bank → `Raw_Transaction_Row[]`.
- **Transaction_Normalizer** (`normalizer/toCanonical.ts`): `Raw_Transaction_Row[]` (+ Statement_Metadata) → `Canonical_Transaction[]`.
- **Transaction_Validator** (`validator/`): classify `ok|warnings|failed`; hard-fail vs warning rules; conditional reconciliation with `reconciliationAvailable`; contamination; dedup marking (reuse a shared `hashMap` util extracted from `TransactionLogsService`). Enforces the preview size cap → `validation_failed`.
- **Confirm mapping + row selection** (Requirement 13A): the client sends the rows to import; the service maps each Canonical_Transaction → `ITransactionPayload` (direction → deposit/withdrawal, `transactionDate`→`date`, `referenceNumber`→`refNumber`, `runningBalance`→`closingBalance`, `narration`, `isCash`, `valueDate`) and calls the existing service. Malformed row → `400 VALIDATION_FAILED`. `Hash_Dedup` skips true duplicates (no overwrite in this release).

## Bank Definitions (bankId, from feasibility findings)

| bankId               | display             | date                       | debit/credit                         | boundary anchor                                     | detection signal                                        |
| -------------------- | ------------------- | -------------------------- | ------------------------------------ | --------------------------------------------------- | ------------------------------------------------------- |
| `kotak`              | Kotak Mahindra Bank | `DD Mmm YYYY`              | Withdrawal(Dr.)/Deposit(Cr.) cols    | explicit `#` sequence                               | IFSC `KKBK`, "Savings Account Transactions", `#` header |
| `dcb`                | DCB Bank            | `DD-MM-YYYY`               | Withdrawals/Deposits cols            | leading date                                        | IFSC `DCBL`, "DCB BANK / STATEMENT OF ACCOUNT"          |
| `idfc_first`         | IDFC FIRST Bank     | `DD-Mmm-YYYY`              | Debit/Credit cols (distinct x-bands) | leading txn date                                    | IFSC `IDFB`, summary block header                       |
| `hdfc`               | HDFC Bank           | `DD/MM/YY`                 | Withdrawal/Deposit Amt cols          | leading date                                        | IFSC `HDFC`, "Statement of account", "Page No.:"        |
| `standard_chartered` | Standard Chartered  | `Mmm DD` (+year inference) | Deposit/Withdrawal cols              | leading date; blank-date same-day rows are distinct | IFSC `SCBL`, "ACCOUNT STATEMENT"                        |
| `sbi`                | State Bank of India | (from real statement)      | (from real statement)                | (from real statement)                               | IFSC `SBIN`, SBI statement header                       |

**SBI note:** SBI is a full parser in this release because a real SBI **transaction** statement (debit/credit ledger) is available. Its date format, debit/credit columns, boundary anchor, and detection signals MUST be derived from that real statement during implementation (task 17) — never invented. The earlier spike only had an SBI summary/profile export; the parser is built from the real ledger, not the summary.

## Failure Handling (status mapping)

| Condition                                       | status                                                               |
| ----------------------------------------------- | -------------------------------------------------------------------- |
| Non-PDF / magic mismatch                        | `unsupported_file`                                                   |
| Too large                                       | `file_too_large`                                                     |
| Encrypted, no/empty password                    | `password_required`                                                  |
| Encrypted, wrong password                       | `password_incorrect`                                                 |
| Not encrypted (password ignored)                | proceed to extraction                                                |
| All pages no text                               | `unsupported_scanned`                                                |
| Extraction threw                                | `extraction_failed`                                                  |
| Confidence too low                              | `unsupported_bank`                                                   |
| Two close candidates                            | `ambiguous_bank`                                                     |
| Parser can't interpret (boundaries/columns)     | `parse_failed`                                                       |
| Parsed but untrustworthy (hard-fail validation) | `validation_failed`                                                  |
| Statement exceeds preview cap                   | `validation_failed` ("too large for preview")                        |
| Parsed with minor issues                        | `preview_ready` + classification `warnings` (import gated on review) |
| Never                                           | silent import of unconfirmed / `failed` batch                        |

## Storage & Security

- **No durable storage of the PDF**; process in-memory, free the bytes right after extraction, discard everything after the response. No decrypted PDF on disk; any temp artifact deleted in `finally` on success and error paths (Requirement 14).
- **After confirm persists to the DB, nothing statement-related remains server-side** — no PDF, no decrypted copy, no extracted content.
- Password: memory-only for the single parse; ignored entirely when the PDF is not encrypted; redacted by extending `SENSITIVE_BODY_FIELDS`; never in logs/analytics/errors/responses; never to Gemini.
- No server-side session is created, so there is no session data to secure or expire.
- Logging: counts/timing/`bankId`/classification only; account numbers masked.
- S3: not used.

## PDF Technology (verified vs Lambda)

`pdfjs-dist` legacy build, `canvas` excluded — spike verified pure-JS extraction works without canvas (identical output; rendering-only warnings), coordinates available, in-memory password decryption, no `/tmp`, 73-page IDFC ≈ 150 ms. Rejected: `pdf-parse` (no coords), MuPDF/PDFBox/pdfplumber (native/JVM/Python), OCR (no scanned PDF in scope), Gemini-as-parser.

## Load / Resource Considerations (stateless preview)

- Parsed-row payload is small: the largest analyzed statement (~842 IDFC rows) is ≈250 KB of compact JSON — well under the 10 MB body limit and far smaller than the uploaded PDF itself.
- Stateless preview does **less** server work than a session approach: it avoids writing and re-reading a session document. The one "extra" cost is the rows round-tripping through the client on confirm (cheap bandwidth) instead of a token (which would require a DB read). Net server load is lower.
- PDF extraction and upload costs depend on the document and deployment; monitor Lambda duration and memory in production. Intake and extraction share one extraction pass.
- API Gateway must treat `multipart/form-data` as binary to preserve PDF bytes. The synchronous Lambda event has a 6 MB limit, including base64 expansion and event metadata, so deployed uploads can be rejected below the application's 10 MB file limit.
- The preview size cap (Requirement 2.6) rejects oversized previews after extraction; it does not cap extraction memory.

## Sync-First; Async Future/Conditional

Initial release is **synchronous** (Upload → Process → Preview) — spike timings are well under the 29 s budget. Async (job + polling) is documented as **future/conditional**, to be added only if production measurement shows the largest statements risk the timeout. No queue/job infra now.

## Testing Architecture

- **Unit** (Jest): extraction grouping; detector scoring; date parsing incl. SC year inference; column mapping; boundary detection; debit/credit; narration merge; normalizer; validator (hard-fail vs warning; `reconciliationAvailable` true/false paths); confirm mapping (Canonical → `ITransactionPayload`); dedup marking.
- **Golden financial-integrity tests**: per bank, committed sanitized `extracted-document.json` → parser → assert against `expected-transactions.json` **and** financial aggregates (count, Σdebits, Σcredits, opening, closing, final running balance, per-row date/direction/amount/key refs; `opening + credits − debits ≈ closing` when reconciliation available). Values come from real statement data, never invented.
- **Fixture strategy (two levels)**: (a) committed sanitized JSON fixtures for regression; (b) private/manual real PDFs kept out of git for local/integration/release validation — documented run instructions; no password in any fixture/test/CI.
- **Regression**: run all banks' golden comparisons on every change.
- **SBI**: full golden fixture from the real SBI transaction statement, same as the other banks.
- Spike stays isolated; not part of production tests.

## Future / Conditional (documented, NOT built)

- **Stateful import session** (Requirement 16): if concurrency, audit, or reliability needs arise, introduce a TTL `Statement_Import_Session` collection, an opaque `Import_Token`, a `previewed → confirming → confirmed` state machine, and the reserved error codes `IMPORT_IN_PROGRESS` / `IMPORT_SESSION_EXPIRED` / `IMPORT_SESSION_NOT_FOUND`. The extractor/detector/parser/normalizer/validator are reusable unchanged; only the orchestration and confirm path change. The session would still never store the PDF or password.
- **Async processing**: job + polling for very large statements, only if measurement proves the timeout is at risk.
- **Gemini low-confidence fallback**: route `warnings`/ambiguous rows to `resolveLLM` → strict re-validation → user review; send only minimal masked rows; never whole statements or passwords.
- **Persist new canonical fields** on `TransactionLogs` (e.g. `transactionMode`), additive and separately reviewed.
- **Excel→Canonical convergence**: route Excel rows through the normalizer once behavior parity is proven.

## Assumptions & Open Questions

- ⚪ Multipart intake library (small, Lambda-friendly) — finalized in the intake task.
- ❓ Exact preview size cap, detector min-confidence, and ambiguity margin — implementation-time config, tuned with fixtures.
- ✅ SBI real transaction statement is available — SBI is a full parser (definition + parser + golden fixture derived from the real statement).
