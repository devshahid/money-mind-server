# Implementation Plan — Bank Statement PDF Import (Backend)

## Overview

Dependency-ordered, implementation-ready tasks for the Bank Statement PDF Import feature. This plan covers the full backend pipeline: PDF intake, encryption handling, text extraction, bank detection, per-bank parsing, normalization, validation, and stateless preview/confirm endpoints. No existing Excel importer, `TransactionLogs` schema, or existing APIs are modified.

## Tasks

Dependency-ordered, implementation-ready tasks. No task changes the existing Excel importer, the `TransactionLogs` schema, or existing APIs. No task requires committing real financial PDFs or any password.

**Architecture:** stateless preview — parse returns the preview in the response body and stores nothing; confirm re-sends the reviewed rows through the existing `TransactionLogsService.uploadLogsFromFile`. No server-side session, token, or state machine. Duplicate/retry safety comes from the existing per-user `Hash_Dedup`.

**Status:** tasks 1–4 (the bank-agnostic foundation) are complete and committed. Tasks 5–9 build the first end-to-end bank (DCB) and the parse/confirm endpoints. Task 10 adds the remaining banks (one sub-item each). Deferred/future ideas live in design.md's "Future / Conditional" section and are intentionally NOT tracked here.

> **First-bank choice:** DCB leads. Kotak's `#` row-number is the strongest completeness anchor, but the user has no Kotak account to validate against, so DCB (a clean leading-date layout available for real validation) exercises the whole pipeline first. Kotak is still built as a real parser under task 10.

---

## Foundation (bank-agnostic) — complete

- [x] 1. Freeze shared contracts (canonical + preview + API + status + error codes)
  - TypeScript types: `CanonicalTransaction`, `StatementMetadata`, `PreviewTransaction` (with `rowId`), `ValidationReport`, the parse `status` union, the `errorCode` set, the stateless confirm request `{ bankName, transactions: CanonicalTransaction[] }`, plus `BankParser`/`BankDefinition`/`ExtractedDocument`/`RawTransactionRow`.
  - Reconciled to the stateless design: no `Statement_Import_Session`, no `importToken`, no `IMPORT_*` error codes, no `rowDecisions`.
  - _Requirements: 1.1–1.7, 2.1, 11.1–11.3, 13.1–13.4_

- [x] 2. PDF intake and file validation
  - Multipart intake (multer memory storage); content-type + `%PDF-` magic + size checks → validated in-memory bytes; `unsupported_file`/`file_too_large` outcomes; auth required.
  - Files: `pipeline/intake.ts`, `statement.routes.ts`, `statement.controller.ts`.
  - _Requirements: 4.1–4.5_

- [x] 3. Encryption detection + optional-password decryption
  - Open without password; if unencrypted, ignore any supplied password and proceed. If encrypted: decrypt with supplied password; classify `password_required` vs `password_incorrect`. Password held in memory only, never logged/persisted (verified by test).
  - Files: `pipeline/pdfInspector.ts`, `pipeline/pdfDocument.ts`.
  - Redaction: `src/app.ts` already defines `SENSITIVE_BODY_FIELDS = ['apiKey', 'password']` and the request logger redacts them; the parse endpoint reads the password as top-level `req.body.password` (a multipart text field), so it is already covered — no change needed.
  - _Requirements: 5.1–5.6, 6.1–6.6, 17.1_

- [x] 4. Generic coordinate-aware extraction + ExtractedDocument + resource cleanup
  - `pdfjs-dist` legacy build (canvas excluded); pages→lines→cells with coords; line grouping by Y, cell ordering by X; scanned flag; per-page `cleanup()` + `doc.destroy()`; no bank logic.
  - Files: `pipeline/pdfExtractor.ts`, `pipeline/pdfDocument.ts`.
  - _Requirements: 7.1–7.6, 14.1, 14.2, 20.1, 20.2_

---

## First bank (DCB) + endpoints

- [x] 5. Bank detection engine + parser registry + DCB definition
  - `Bank_Detector` (sole detector) scoring registered `Bank_Definition` signals (weighted IFSC prefix + title + column-header coverage over the first pages); `Bank_Parser_Registry` keyed by `bankId` with an OPTIONAL parser (definition can register before its parser exists); DCB definition from real spike signals; low-confidence → `unsupported_bank`, close candidates → `ambiguous_bank`; bank hint breaks a genuine tie only; thresholds/weights are implementation-time config.
  - Files: `detector/bankDetector.ts`, `detector/signals.ts`, `banks/registry.ts`, `banks/dcb/definition.ts`, `__tests__/bankDetector.spec.ts`.
  - Acceptance met: parsers do not detect (detector scores definitions); adding a bank = definition + parser + fixtures + registration; DCB detected, unknown → `unsupported_bank`, two-close → `ambiguous_bank`. 8 tests pass.
  - _Requirements: 8.1–8.7, 9.1–9.3_

- [x] 6. DCB parser (first bank; leading-date boundary)
  - `banks/dcb/parser.ts`: coordinate column mapping by cell RIGHT edge (amounts are right-aligned) — withdrawal/deposit/balance x-bands; leading `DD-MM-YYYY` row boundary (which also excludes the repeated header, opening-balance, and footer lines); balance = rightmost money cell; direction from which band the non-balance amount falls in. DCB logic stays inside this parser only; registered in the registry with its definition.
  - Files: `banks/dcb/parser.ts`, `banks/dcb/__fixtures__/{extracted-document.json,expected-transactions.json}`, `statement/__tests__/dcbParser.spec.ts`.
  - Acceptance met: DD-MM-YYYY dates; outputs `RawTransactionRow[]`; consumes only the ExtractedDocument (no PDF/DB access); no DCB leakage into extractor/canonical/API/validator.
  - Golden test (financial integrity): 83 txns, per-row date/direction/amount/balance/page, Σdebits/Σcredits, and reconciliation identity `0 + credits − debits = 4,964.33`. Expected values were cross-checked INDEPENDENTLY of the parser via balance deltas (0/83 direction mismatches). Fixture sanitized: names→GENERIC, refs/account tails masked; no real identifiers committed. 6 tests pass.
  - _Requirements: 9.2, 9.4, 11.1, 19.2, 19.6_

- [x] 7. Transaction normalizer (Raw → Canonical) + StatementMetadata assembly
  - `normalizer/toCanonical.ts`: `normalizeRows()` → `{ transactions, invalidRows }`. Mandatory date (reuses `common.parseFlexibleDate`, which already handles `DD-MM-YYYY`), narration, amount, direction; rows failing a mandatory field (missing/invalid date, both-debit-and-credit, missing/non-positive amount, empty narration) are reported as `invalidRows` — never coerced (feeds the validator's hard-fail in task 8). Optional fields populated only when present; best-effort `inferTransactionMode` (bank-agnostic keyword match: UPI/IMPS/NEFT/RTGS/POS/ATM/INTEREST/CHARGE/REVERSAL/CASH), `isCash` for ATM/CASH; no guessing beyond an explicit keyword.
  - `normalizer/statementMetadata.ts`: `assembleStatementMetadata()` extracts IFSC / account / statement period / opening / closing via generic label patterns; account number ALWAYS masked (last 4), full number never retained; optional fields omitted when absent.
  - Files: `normalizer/toCanonical.ts`, `normalizer/statementMetadata.ts`, `statement/__tests__/normalizer.spec.ts`.
  - Acceptance met: no statement-level/extraction fields on CanonicalTransaction; account masked. 24 tests pass, incl. end-to-end over the sanitized DCB fixture (all 83 rows normalize, reconciliation preserved).
  - Note: DCB prints its closing balance as a summary-column value (not after a "Closing Balance :" label), so the generic label extractor omits it; reconciliation still works via per-row `runningBalance`. A bank-specific closing-balance rule can be added later without changing the contract.
  - _Requirements: 10.1–10.5, 11.1–11.5_

- [x] 8. Transaction validator (hard-fail vs warning; conditional reconciliation; dedup marking; preview cap)
  - Shared dedup hash extracted verbatim to `transactions/utils/hashMap.ts` (`createTransactionHash`); `TransactionLogsService` refactored to delegate (behavior unchanged — 30 service tests still pass). `normalizer/toPayload.ts` maps Canonical → `ITransactionPayload` so PDF rows hash/persist identically to Excel rows (reused by task 10 confirm).
  - `validator/reconciliation.ts`: conditional reconciliation — per-row `previous ± amount ≈ current` and opening+Σcredits−Σdebits ≈ closing; `reconciliationAvailable` false when no running balances AND no open/close (never fails for lack of balances); isolated within-tolerance discrepancy = warning, systemic/large break or totals mismatch = hard fail.
  - `validator/validateTransactions.ts`: classify `ok|warnings|failed`; hard-fail (no preview, Req 12.9) on zero transactions, normalization `invalidRows`, over the preview size cap (Req 2.6), or a hard reconciliation break; warnings on contamination/isolated-recon; header/footer contamination detection; dedup marking via an INJECTED `ExistingHashLookup` (keeps the module pure; service wires the DB query) using the shared hash.
  - Files: `transactions/utils/hashMap.ts`, `statement/normalizer/toPayload.ts`, `validator/reconciliation.ts`, `validator/validateTransactions.ts`, tests `__tests__/hashMap.spec.ts` + `statement/__tests__/validator.spec.ts`.
  - Acceptance met: Requirement 12 incl. 12.6 conditional logic and 12.9 (failed → no preview) and the 2.6 size cap; `parse_failed` (parser) stays distinct from `validation_failed` (here). 19 new tests (5 hash + 14 validator); whole transactions module 189/189 green.
  - _Requirements: 2.6, 10.1–10.3, 12.1–12.10_

- [x] 9. Parse + confirm endpoints (stateless) + DCB end-to-end test
  - **Parse orchestrator** (`statement.service.ts` `StatementIngestionService.parseStatement`): wires intake → extractor → detector → parser → normalizer → validator; builds `PreviewTransaction[]` with stable `rowId`; maps every outcome to the status/errorCode contract; never persists, never stores a session, never leaks password/bytes; returns the preview in the response body. The post-extraction pipeline is split into `buildPreviewFromDocument` so it can be tested from an ExtractedDocument fixture without a PDF.
  - **Confirm** (`confirmImport`): accepts `{ bankName, transactions }`, maps each Canonical → `ITransactionPayload` (shared `toPayload`), persists once via the existing `TransactionLogsService.uploadLogsFromFile`; retry-safe via `Hash_Dedup`. Controller revives `transactionDate`/`valueDate` from JSON, validates `bankName` + non-empty `transactions`.
  - **Controller/routes**: replaced the task-2 intake stub with `parse` + `confirm`; `preview_ready`/`password_required` → 200, other parse statuses → 400 with errorCode, unauthenticated → 401; added `POST /statement/confirm`. Dedup lookup wired to `TransactionLogs.find({ userId, hashMap: { $in } })`.
  - **Tests**: DCB end-to-end (`statementPipeline.spec.ts`) — `preview_ready` with correct bankId + IFSC metadata + 83 rows, stable rowIds, canonical rows carry no statement/preview fields, reconciliation identity preserved across the pipeline, dedup marks a pre-seeded hash as duplicate, and a foreign document → `unsupported_bank`. Fixture updated to include the (non-PII) IFSC + column-header lines so detection is realistic.
  - Files: `statement.service.ts`, `statement.controller.ts`, `statement.routes.ts`, `statement/__tests__/statementPipeline.spec.ts`, fixture update.
  - Acceptance met: Requirements 13 (parse + confirm), 3 (dedup safety), 13.4 HTTP mapping; transactions module 194/194 unit + 216/216 integration green; typecheck + lint clean.
  - _Requirements: 1.1–1.7, 2.1, 3.1–3.5, 4.*, 5.*, 7.*, 8.*, 10.*, 11.4, 12.*, 13.*, 13A.*_

---

## Remaining banks

- [ ] 10. Add the remaining five banks (one definition + parser + golden fixture each)
  - Each bank reuses the generic pipeline: add a `Bank_Definition` (detection signals + date/column config), a `Bank_Parser`, a sanitized golden fixture from a real statement, and a registry registration. Values come from real statements — never invented. Golden aggregates must pass for each.
  - **10a. IDFC FIRST** — DD-Mmm-YYYY; Debit/Credit distinct x-bands; multi-line Particulars merge; strip per-page summary + headers; 73-page continuity. Files: `banks/idfc_first/{definition,parser}.ts`, fixtures.
  - **10b. HDFC** — DD/MM/YY; Withdrawal/Deposit/Closing Balance; Chq./Ref.No.; UPI multi-line merge; strip header + "Page No.:". Files: `banks/hdfc/{definition,parser}.ts`, fixtures.
  - **10c. Standard Chartered** (hardest) — `Mmm DD` + statement-period year inference (incl. year rollover, extend `src/utils/common.ts`); blank-primary-date same-day rows distinct; merge 4–6 line descriptions. Files: `banks/standard_chartered/{definition,parser}.ts`, fixtures; date util extension.
  - **10d. SBI** — derive date format, debit/credit columns, boundary anchor, and detection signals (IFSC `SBIN`, header) from the **real SBI transaction statement**; verify the decryption path for SBI's encryption. Files: `banks/sbi/{definition,parser}.ts`, fixtures.
  - **10e. Kotak** (deprioritized — no account to test, kept for completeness) — `#`,Date,Description,Chq/Ref,Withdrawal(Dr.),Deposit(Cr.),Balance; `#`-sequence completeness anchor; continuation-line merge; exclude repeated header + Opening Balance. Files: `banks/kotak/{definition,parser}.ts`, fixtures.
  - Dependencies: 5–9 (each sub-item independent of the others).
  - Acceptance: each bank detected correctly; golden financial-integrity aggregates pass; regression suite runs every bank on each change.
  - _Requirements: 9.2, 9.4, 19.2, 19.6, 19.7_

## Task Dependency Graph

```json
{
  "waves": [
    {
      "wave": 1,
      "tasks": [1],
      "description": "Shared contracts — no dependencies"
    },
    {
      "wave": 2,
      "tasks": [2],
      "description": "PDF intake and file validation"
    },
    {
      "wave": 3,
      "tasks": [3],
      "description": "Encryption detection and optional-password decryption"
    },
    {
      "wave": 4,
      "tasks": [4],
      "description": "Generic coordinate-aware extraction and resource cleanup"
    },
    {
      "wave": 5,
      "tasks": [5],
      "description": "Bank detection engine, parser registry, and DCB definition"
    },
    {
      "wave": 6,
      "tasks": [6],
      "description": "DCB parser (first bank)"
    },
    {
      "wave": 7,
      "tasks": [7],
      "description": "Transaction normalizer and StatementMetadata assembly"
    },
    {
      "wave": 8,
      "tasks": [8],
      "description": "Transaction validator"
    },
    {
      "wave": 9,
      "tasks": [9],
      "description": "Parse and confirm endpoints, DCB golden tests, and hardening"
    },
    {
      "wave": 10,
      "tasks": ["10a", "10b", "10c", "10d", "10e"],
      "description": "Remaining banks — IDFC FIRST, HDFC, Standard Chartered, SBI, Kotak (all parallel, each depends on tasks 5–9)"
    }
  ]
}
```

## Notes

- **DCB first** (task 6): clean leading-date layout available for real validation; validates the whole pipeline end-to-end at low risk. Kotak's `#` anchor is stronger but the user has no Kotak account, so Kotak moves under task 10.
- **SBI is a full parser** (task 10d): a real SBI transaction statement is available, so SBI is built like every other bank — from the real ledger, never invented rules.
- **Stateless preview**: parse stores nothing; confirm re-sends rows through the existing `uploadLogsFromFile`; `Hash_Dedup` makes retries/double-clicks safe. The stateful session (import token, state machine, async, Gemini fallback, schema changes) is documented in design.md's "Future / Conditional" section and is NOT built unless separately approved.
- **File cleanup**: the extractor releases the PDF document after extraction (`doc.destroy()` + per-page `cleanup()`); nothing statement-related survives the request. Real PDFs and passwords never enter git.
- Golden expected values come from real statement data, never invented; unsanitized PDFs stay out of git (private fixtures).
