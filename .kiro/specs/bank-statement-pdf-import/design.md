# Design Document — Bank Statement PDF Import (Backend)

## Overview

This design adds a backend PDF statement ingestion pipeline to `money-mind-server` (serverless Express + MongoDB/Mongoose, AWS Lambda `nodejs20.x`). Generic PDF processing is fully decoupled from bank-specific parsing; PDF import produces a **Canonical_Transaction** that maps onto the **existing** persistence pipeline **without changing the database in the initial release**. Grounded in the completed feasibility spike (`money-mind-server/spike/pdf-extraction/`, isolated outside `src/`).

This document is the **source of truth** for the shared **Canonical_Transaction**, **Preview_Transaction**, **Statement_Import_Session lifecycle**, **API contract**, **status values**, and **error codes**. The frontend spec references these and MUST NOT redefine them.

## Current Architecture Integration (facts observed in the repo)

- **Excel parsing is client-side today.** The browser (SheetJS) posts `{ rows, bankName }` to `POST /api/v1/transaction-logs/upload-data-from-file`. The backend has **no file intake, no multipart middleware, no S3, no PDF/OCR**.
- **Persistence**: `src/modules/transactions/transaction.service.ts` `TransactionLogsService.uploadLogsFromFile` stores `TransactionLogs` with per-user `hashMap` dedup and a per-batch `uploadKey` (uuid), `status:'PENDING'`.
- **DTO** `ITransactionPayload`: `{ closingBalance, date, depositAmount, narration, refNumber, valueDate, withdrawlAmount, isCash }`. **Stored** `ITransactionLogs` persists `transactionDate, narration, amount, isCredit, isCash, bankName, hashMap, uploadKey, category, label, notes, ai*`. (`closingBalance`, `refNumber`, `valueDate` are accepted by the DTO but not persisted today — irrelevant to M1 since we only need the fields the pipeline already stores.)
- **Date parsing**: `src/utils/common.ts` `parseFlexibleDate` (strict dayjs, fixed formats). Standard Chartered needs `Mmm DD` + year inference added.
- **Middleware**: `src/app.ts` `express.json({limit:'10mb'})`, helmet, CORS, request logger redacting `apiKey`/`password` via `SENSITIVE_BODY_FIELDS`.
- **Async job precedent** (`CategorizationJob`, TTL + polling) exists and is the template **only if** async is later proven necessary.
- **Serverless**: single proxy Lambda, 512 MB, 29 s timeout, esbuild bundling (`external: @aws-sdk/*`).
- **Response conventions**: controllers extend `ResponseHandler`; errors via `ApiError`/`CustomError`/`ClientError`. HTTP status choices below MUST follow these conventions and match the frontend spec exactly.

## Target Architecture

```
        (multipart PDF + optional transient password + optional bankHint)
Client ── POST /transaction-logs/statement/parse ─▶ Statement Controller
                                                        │
                                                        ▼
                                            Statement Ingestion Service (orchestrator)
  Intake/Validate ─▶ PDF_Extractor ─▶ Bank_Detector ─▶ Bank_Parser ─▶ Normalizer ─▶ Validator
  (type/size/magic) (pdfjs-dist,      (registry        (selected      (Raw→        (hard-fail vs
                     encryption,       signals →        bankId only)   Canonical)   warning;
                     password,coords)  bankId)                                       conditional
                                                                                     reconciliation)
                                                        │
                                     status: preview_ready → create Statement_Import_Session
                                     (Preview_Transaction[] + Statement_Metadata + Report; NO PDF/password)
                                                        │
Client ── POST /transaction-logs/statement/confirm ─────┘  ({ importToken, rowDecisions })
                                                        ▼
                            Existing TransactionLogsService (persist once, hashMap dedup, uploadKey)
                                                        ▼
                            Existing (separate, user-triggered) AI categorization  [unchanged]
```

**Invariants:** PDF*Extractor knows nothing about banks. Bank_Detector is the \_only* detector. Bank_Parser only parses an already-selected bank. Canonical_Transaction carries no rowId/DB id, no statement-level fields, no extraction internals.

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

### Statement_Metadata (per-import, once)

```
{ bankId, accountNumberMasked, ifsc?, statementPeriodStart?, statementPeriodEnd?,
  openingBalance?, closingBalance?, sourceType:'pdf', file:{pageCount,sizeBytes}, parserVersion }
```

### Preview_Transaction (session scope)

```
{ rowId: string,                       // backend-generated, unique+stable within session
  transaction: Canonical_Transaction,
  duplicateStatus: 'unique'|'duplicate',
  validationStatus: 'ok'|'warning' }
```

`rowId` generation: sequential/opaque per session (e.g. `r{index}` or a short uuid); stable across preview→confirm; discarded after confirmation; never persisted on `TransactionLogs`.

### Validation_Report

```
{ classification: 'ok'|'warnings'|'failed',
  reconciliationAvailable: boolean,
  reasons: string[],                    // user-safe, non-sensitive
  perRow: { [rowId]: { validationStatus, flags: string[] } } }
```

### Statement_Import_Session (server-side, TTL)

```
{ id, userId, status:'previewed'|'confirming'|'confirmed'|'expired',
  bankId, statementMetadata, previewTransactions: Preview_Transaction[], validationReport,
  createdAt, expiresAt, confirmedAt?, confirmationResult?:{inserted,skipped,uploadKey} }
```

Persisted in a dedicated TTL Mongo collection (like `CategorizationJob`). **Never** stores PDF bytes, decrypted PDF, or password. `Import_Token` = the session `id` (opaque; validated against `userId`). TTL default on the order of minutes (implementation-time config) enforced by `expiresAt` + a TTL index.

## API Contract (shared with frontend)

Under the existing `/api/v1/transaction-logs` router, authenticated (`authHandler.userAccess`).

### `POST /transaction-logs/statement/parse` (multipart)

- **Request**: `file` (PDF, required), `password` (optional, transient), `bankHint` (optional).
- **Response**: `{ status, errorCode?, ... }`; `status` ∈ Status Values. On `preview_ready`: `{ status:'preview_ready', bankId, importToken, statementMetadata, previewTransactions, validationReport }`.
- Never persists; never returns password/PDF bytes/coordinates.

### `POST /transaction-logs/statement/confirm`

- **Request**: `{ importToken, rowDecisions?: { [rowId]: 'skip'|'import' } }`.
- **Response**: `{ inserted, skipped, uploadKey }`. Idempotent per token (see below).

### Status → HTTP → errorCode (EXACT, must match frontend spec identically)

The project defines exactly these HTTP status codes (`src/constant/index.ts` `statusCode`): `200 SUCCESS`, `400 BADREQUEST`, `401 UNAUTHORIZED`, `404 NOT_FOUND`, `409 CONFLICT`. `ClientError`/`CustomError` default to 400; `AuthError` to 401; uncaught errors fall through `app.ts` to 500. The contract below uses ONLY these codes — no 403/410/413/415/422.

| status                       | HTTP | errorCode                  |
| ---------------------------- | ---- | -------------------------- |
| `preview_ready` / confirm ok | 200  | —                          |
| `password_required`          | 200  | `PASSWORD_REQUIRED`        |
| `password_incorrect`         | 400  | `INVALID_PASSWORD`         |
| `unsupported_file`           | 400  | `UNSUPPORTED_FILE`         |
| `file_too_large`             | 400  | `FILE_TOO_LARGE`           |
| `unsupported_scanned`        | 400  | `UNSUPPORTED_SCANNED`      |
| `unsupported_bank`           | 400  | `UNSUPPORTED_BANK`         |
| `ambiguous_bank`             | 400  | `AMBIGUOUS_BANK`           |
| `extraction_failed`          | 400  | `EXTRACTION_FAILED`        |
| `parse_failed`               | 400  | `PARSE_FAILED`             |
| `validation_failed`          | 400  | `VALIDATION_FAILED`        |
| confirm while `confirming`   | 409  | `IMPORT_IN_PROGRESS`       |
| expired session (confirm)    | 404  | `IMPORT_SESSION_EXPIRED`   |
| unknown/invalid session      | 404  | `IMPORT_SESSION_NOT_FOUND` |
| foreign token / unauth       | 401  | `UNAUTHORIZED`             |
| unexpected                   | 500  | `INTERNAL_ERROR`           |

Notes: `password_required` is a normal 200 flow-branch (body carries `status`/`errorCode`), not a request error. The project has no 410/413/415/422 constant, so session-expired maps to 404 (session no longer available) and all client-side request faults map to the project's single 400. `409 CONFLICT` (already defined) is used for the concurrent-confirm case. This table is authoritative and is duplicated verbatim in the frontend spec.

### Confirmation idempotency (state machine + crash safety)

```
previewed --confirm--> [atomic guard] confirming --persist once--> confirmed (store confirmationResult)
confirmed  --confirm(same token)--> return stored confirmationResult, HTTP 200 (no new inserts)
confirming --confirm(same token)--> HTTP 409 IMPORT_IN_PROGRESS (no second persistence)
failed classification --> no usable token issued (parse returned validation_failed)
expired  --> 404 IMPORT_SESSION_EXPIRED ; unknown --> 404 IMPORT_SESSION_NOT_FOUND ; foreign --> 401 UNAUTHORIZED
```

**Two-layer idempotency (no distributed transaction needed):**

1. **Atomic session guard** — the `previewed → confirming` transition is a single conditional `findOneAndUpdate({ _id, userId, status:'previewed' }, { $set:{ status:'confirming' } }, { new:true })`. Only the caller that receives the updated doc proceeds to persist; concurrent callers see `confirming`/`confirmed` and get 409/200 respectively. This prevents concurrent double-runs.
2. **`Hash_Dedup` at persistence** — the existing per-user `hashMap` uniqueness on `TransactionLogs` means that even if a crash leaves the session in `confirming` after rows were written, a retried confirm re-persists the same rows and dedup rejects them (0 new inserts). The recovery path reconciles the session to `confirmed` and returns counts derived from the dedup outcome.

**Crash scenario (explicit):** Request A persists rows then dies before marking `confirmed` (session stuck in `confirming`); Request B with the same Import_Token re-runs persistence → `Hash_Dedup` skips all already-inserted rows → no duplicates → session reconciled to `confirmed`. Idempotency is keyed on the session (Import_Token), not the request body.

## Component Responsibilities

- **Statement Controller** (`statement/statement.controller.ts`): auth, multipart parse, delegate, map outcomes to HTTP+errorCode; never leak password/bytes.
- **Statement Ingestion Service** (`statement.service.ts`): run pipeline; hold password in-memory only; build Preview_Transaction[]; create/lookup session; enforce idempotency.
- **Intake** (`pipeline/intake.ts`): content-type + `%PDF-` magic + size checks → validated `Uint8Array`.
- **PDF_Extractor** (`pipeline/pdfExtractor.ts`): `pdfjs-dist` legacy build; detect encryption; decrypt with password; pages→lines→cells; scanned flag; **fresh Uint8Array copy per open attempt** (pdf.js detaches buffers, confirmed in spike); `standardFontDataUrl`; `canvas` excluded. No bank logic.
- **Bank_Detector** (`detector/bankDetector.ts`): sole detector; score registry Bank_Definitions; return ranked `{bankId,confidence}`; thresholds are implementation-time config.
- **Bank_Parser + Registry** (`banks/`): `banks/types.ts` (contract), `banks/registry.ts` (`bankId → {definition, parser}`), per-bank folders `banks/kotak|dcb|idfc_first|hdfc|standard_chartered/` + `banks/sbi/` (definition only, no parser). Parser parses selected bank → `Raw_Transaction_Row[]`.
- **Transaction_Normalizer** (`normalizer/toCanonical.ts`): `Raw_Transaction_Row[]` (+ Statement_Metadata) → `Canonical_Transaction[]`.
- **Transaction_Validator** (`validator/`): classify `ok|warnings|failed`; hard-fail vs warning rules; conditional reconciliation with `reconciliationAvailable`; contamination; dedup marking (reuse a shared `hashMap` util extracted from `TransactionLogsService`).
- **Session store** (`statement/models/statement-import-session.model.ts`): TTL Mongo collection. `previewTransactions[]` lives in one document (bounded by MongoDB's 16 MB limit — comfortable for known sizes; an implementation-time max preview count fails oversized statements safely as `validation_failed`, never a partial import). Never stores PDF/password.
- **Confirm mapping + rowDecisions**: apply `rowDecisions` per Requirement 15A — default = import all `unique`, skip all `duplicate`; explicit decisions override for named rows; unknown `rowId` → `400 VALIDATION_FAILED`; `duplicate`+`import` still skipped by `Hash_Dedup` (no overwrite in M1). Selected rows → Canonical_Transaction → `ITransactionPayload` shape → existing `TransactionLogsService` (no schema change).

## Bank Definitions (bankId, from feasibility findings — do NOT invent SBI rules)

| bankId               | display             | date                       | debit/credit                         | boundary anchor                                            | detection signal                                        |
| -------------------- | ------------------- | -------------------------- | ------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------- |
| `kotak`              | Kotak Mahindra Bank | `DD Mmm YYYY`              | Withdrawal(Dr.)/Deposit(Cr.) cols    | explicit `#` sequence                                      | IFSC `KKBK`, "Savings Account Transactions", `#` header |
| `dcb`                | DCB Bank            | `DD-MM-YYYY`               | Withdrawals/Deposits cols            | leading date                                               | IFSC `DCBL`, "DCB BANK / STATEMENT OF ACCOUNT"          |
| `idfc_first`         | IDFC FIRST Bank     | `DD-Mmm-YYYY`              | Debit/Credit cols (distinct x-bands) | leading txn date                                           | IFSC `IDFB`, summary block header                       |
| `hdfc`               | HDFC Bank           | `DD/MM/YY`                 | Withdrawal/Deposit Amt cols          | leading date                                               | IFSC `HDFC`, "Statement of account", "Page No.:"        |
| `standard_chartered` | Standard Chartered  | `Mmm DD` (+year inference) | Deposit/Withdrawal cols              | leading date; blank-date same-day rows are distinct        | IFSC `SCBL`, "ACCOUNT STATEMENT"                        |
| `sbi`                | State Bank of India | — (decryption only)        | —                                    | IFSC `SBIN`; **no parser registered** → `unsupported_bank` |

## Failure Handling (status mapping)

| Condition                                       | status                                                               |
| ----------------------------------------------- | -------------------------------------------------------------------- |
| Non-PDF / magic mismatch                        | `unsupported_file`                                                   |
| Too large                                       | `file_too_large`                                                     |
| Encrypted, no password                          | `password_required`                                                  |
| Wrong password                                  | `password_incorrect`                                                 |
| All pages no text                               | `unsupported_scanned`                                                |
| Extraction threw                                | `extraction_failed`                                                  |
| Confidence too low / SBI ledger                 | `unsupported_bank`                                                   |
| Two close candidates                            | `ambiguous_bank`                                                     |
| Parser can't interpret (boundaries/columns)     | `parse_failed`                                                       |
| Parsed but untrustworthy (hard-fail validation) | `validation_failed`                                                  |
| Parsed with minor issues                        | `preview_ready` + classification `warnings` (import gated on review) |
| Never                                           | silent import of unconfirmed / `failed` batch                        |

## Storage & Security

- Default: **no durable storage of the PDF**; process in-memory, discard after building the session. No decrypted PDF on disk; any temp artifact deleted in `finally`.
- Password: memory-only for the single parse; redacted by extending `SENSITIVE_BODY_FIELDS`; never in session/token/logs/analytics/errors/responses; never to Gemini.
- Session stores only preview data (no PDF, no password), TTL-cleaned; account numbers masked.
- Logging: counts/timing/`bankId`/classification only.
- S3: not used; if ever added → encrypted-at-rest + user-scoped + short lifecycle + documented.

## PDF Technology (verified vs Lambda)

`pdfjs-dist` legacy build, `canvas` excluded — spike verified pure-JS extraction works without canvas (identical output; rendering-only warnings), coordinates available, in-memory password decryption, no `/tmp`, 73-page IDFC ≈ 150 ms. Rejected: `pdf-parse` (no coords), MuPDF/PDFBox/pdfplumber (native/JVM/Python), OCR (no scanned PDF in scope), Gemini-as-parser.

## Sync-First; Async Future/Conditional

Initial release is **synchronous** (Upload → Process → Preview) — spike timings are well under the 29 s budget. Async (job + polling, reusing the `CategorizationJob` pattern) is documented as **future/conditional**, to be added only if production measurement shows the largest statements risk the timeout. No queue/job infra in M1.

## Testing Architecture

- **Unit** (Jest): extraction grouping; detector scoring; date parsing incl. SC year inference; column mapping; boundary detection; debit/credit; narration merge; normalizer; validator (hard-fail vs warning; `reconciliationAvailable` true/false paths); idempotency state machine.
- **Golden financial-integrity tests**: per bank, committed sanitized `extracted-document.json` → parser → assert against `expected-transactions.json` **and** financial aggregates (count, Σdebits, Σcredits, opening, closing, final running balance, per-row date/direction/amount/key refs; `opening + credits − debits ≈ closing` when reconciliation available). Values come from real feasibility data, never invented.
- **Fixture strategy (two levels)**: (a) committed sanitized JSON fixtures for regression; (b) private/manual real PDFs kept out of git for local/integration/release validation — documented run instructions; no password in any fixture/test/CI.
- **Regression**: run all banks' golden comparisons on every change.
- **SBI**: password/decryption feasibility test + assert `unsupported_bank`; transaction golden fixture deferred until a real SBI transaction statement exists.
- Spike stays isolated; not part of production tests.

## Provenance (documented separately, not on Canonical_Transaction)

If provenance (source page, extraction confidence) is needed for debugging, it lives on `Raw_Transaction_Row`/diagnostics or the session — never on Canonical_Transaction and never persisted to `TransactionLogs` in M1.

## Assumptions & Open Questions

- ⚪ Multipart intake library (small, Lambda-friendly) — finalized in the intake task.
- ❓ Exact session TTL, detector min-confidence, and ambiguity margin — implementation-time config, tuned with fixtures.
- ❓ Whether `password_required` is modeled as HTTP 200 flow-branch or an error status — pick per project convention, apply identically in both repos.
- ❓ SBI real transaction statement availability — blocks SBI parsing (Requirement 12).
