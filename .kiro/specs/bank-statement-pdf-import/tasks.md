# Implementation Plan — Bank Statement PDF Import (Backend)

Dependency-ordered, implementation-ready tasks. **Do not implement until specs are approved.** No task changes the existing Excel importer, the `TransactionLogs` schema, or existing APIs in M1. No task requires a real password or committing real financial PDFs.

**M1 (initial release)** = tasks 1–12: PDF foundation + password handling + generic extraction + bank detection + registry + **Kotak** parser + validation + preview + confirmation + integration with the existing transaction pipeline + integration tests. **M1 excludes** Gemini, OCR, all six parsers, Excel refactor, `TransactionLogs` schema changes, async infra, and SBI transaction parsing.
**M2** = tasks 13–14 (DCB, IDFC). **M3** = tasks 15–16 (HDFC, Standard Chartered). **M4** = task 17 (SBI decryption-only; transaction parser blocked). **Future/conditional/deferred** = tasks 18–21.

---

### M1 — Foundation + Kotak

- [ ] 1. Freeze shared contracts (canonical + preview + session + API + status + error codes)
  - Define TypeScript types: `Canonical_Transaction`, `Statement_Metadata`, `Preview_Transaction` (with `rowId`), `Validation_Report`, `Statement_Import_Session`, the parse `status` union, and `errorCode` enum; plus `BankParser`/`BankDefinition`/`Extracted_Document`/`Raw_Transaction_Row` contracts (types only).
  - Files: `src/modules/transactions/statement/types/*.ts`, `banks/types.ts`.
  - Dependencies: none.
  - Acceptance: types compile (strict); Canonical_Transaction has no `rowId`/DB id/statement-level/extraction fields; `rowId` only on Preview_Transaction; status/errorCode enums match the design tables and the frontend spec.
  - Tests: type-level compilation; a normalizer stub round-trip.
  - _Requirements: 1.1–1.3, 2.1, 9.1, 11.1, 13.1–13.3, 15.1_

- [ ] 2. PDF intake and file validation
  - Multipart intake; content-type + `%PDF-` magic + size checks → validated in-memory bytes.
  - Files: `pipeline/intake.ts`, `statement.routes.ts` (route stubs), `statement.controller.ts` (stub).
  - Dependencies: 1.
  - Acceptance: `unsupported_file`/`file_too_large` returned per Requirement 4/15; size limit is config; auth required.
  - Tests: reject non-PDF, oversize; accept valid PDF header.
  - _Requirements: 4.1–4.5, 15.4_

- [ ] 3. Encryption detection + transient password decryption
  - Open without password (detect encryption); retry with password; classify `password_required` vs `password_incorrect`; fresh Uint8Array copy per attempt; no decrypted file; delete temp on all paths.
  - Files: `pipeline/pdfExtractor.ts`, `statement/errors.ts`; extend `SENSITIVE_BODY_FIELDS` in `src/app.ts`.
  - Dependencies: 2.
  - Acceptance: Requirements 5–6; password never logged/persisted/in-session; states distinct.
  - Tests: needed-missing → `password_required`; wrong password → `password_incorrect`; assert password absent from logs/session (no real password in tests).
  - _Requirements: 5.1–5.6, 6.1–6.6, 17.2, 18.1_

- [ ] 4. Generic coordinate-aware extraction + Extracted_Document
  - `pdfjs-dist` legacy build (canvas excluded, `standardFontDataUrl`); pages→lines→cells with coords; scanned flag; `unsupported_scanned`/`extraction_failed` outcomes.
  - Files: `pipeline/pdfExtractor.ts`, `package.json` (add `pdfjs-dist`, packaging excludes `canvas`).
  - Dependencies: 3.
  - Acceptance: Requirement 7; no bank references anywhere in extractor; Lambda packaging notes captured.
  - Tests: line grouping (y) + cell ordering (x) on a tiny fixture; all-empty-pages → scanned.
  - _Requirements: 7.1–7.6, 21.1, 21.2_

- [ ] 5. Bank detection engine + parser registry + bank definitions
  - `Bank_Detector` (sole detector) scoring registry `Bank_Definition`s; `Bank_Parser_Registry` keyed by `bankId`; register Kotak definition; low-confidence → `unsupported_bank`, close candidates → `ambiguous_bank`; thresholds marked implementation-time config.
  - Files: `detector/bankDetector.ts`, `detector/signals.ts`, `banks/registry.ts`, `banks/kotak/definition.ts`.
  - Dependencies: 1, 4.
  - Acceptance: Requirements 8, 9.1; parsers do not detect; adding a bank = definition+parser+fixtures+registration.
  - Tests: Kotak detected from signals; unknown → `unsupported_bank`; two-close → `ambiguous_bank`.
  - _Requirements: 8.1–8.7, 9.1, 9.2, 9.3_

- [ ] 6. Kotak parser (first bank; `#` boundary anchor)
  - `banks/kotak/parser.ts`: coordinate column mapping (`#`,Date,Description,Chq/Ref,Withdrawal(Dr.),Deposit(Cr.),Balance); `#`-sequence completeness anchor; continuation-line merge; exclude repeated header + Opening Balance. Kotak logic stays inside this parser only.
  - Files: `banks/kotak/parser.ts`, `banks/kotak/fixtures/`.
  - Dependencies: 5.
  - Acceptance: Requirement 11-Kotak (from findings); outputs `Raw_Transaction_Row[]`; no PDF/DB access; no Kotak leakage into extractor/canonical/API/validator.
  - Tests: golden financial-integrity fixture (see task 12).
  - _Requirements: 9.2, 9.4, 1.6, 10.1_

- [ ] 7. Transaction normalizer (Raw → Canonical) + Statement_Metadata assembly
  - `normalizer/toCanonical.ts`: raw rows → Canonical_Transaction (mandatory always; optional when present; mode inference); assemble Statement_Metadata (masked account, IFSC, period, opening/closing when available).
  - Files: `normalizer/toCanonical.ts`, `normalizer/statementMetadata.ts`.
  - Dependencies: 6.
  - Acceptance: Requirements 11, 13; no statement-level/extraction fields on Canonical_Transaction; account masked.
  - Tests: direction/amount derivation; metadata separation; masking.
  - _Requirements: 11.1–11.4, 13.1–13.5_

- [ ] 8. Transaction validator (hard-fail vs warning; conditional reconciliation)
  - Field validity; boundary integrity; `reconciliationAvailable` true/false; conditional reconciliation (systemic break = hard fail, minor within-tolerance = warning); contamination detection; dedup marking via shared `hashMap` util; classify `ok|warnings|failed`; distinguish `parse_failed` (from parser) vs `validation_failed` (here).
  - Files: `validator/validateTransactions.ts`, `validator/reconciliation.ts`, shared `hashMap` util extracted from `TransactionLogsService`.
  - Dependencies: 7.
  - Acceptance: Requirement 14 in full incl. 14.6 conditional logic and 14.9 (failed → no usable token); Requirement 10 split.
  - Tests: hard-fail cases; warning cases; reconciliation available vs unavailable; contamination; dedup; Kotak completeness gap.
  - _Requirements: 10.1–10.3, 14.1–14.10_

- [ ] 9. Statement import session + Import_Token lifecycle
  - TTL Mongo collection; create on `preview_ready`; user-scoped; `expiresAt`; stores Preview_Transaction[] + metadata + report only (no PDF/password); TTL cleanup.
  - Files: `statement/models/statement-import-session.model.ts`, session service.
  - Dependencies: 7, 8.
  - Acceptance: Requirement 2 in full; password/PDF never in session; expiry/user-isolation enforced.
  - Tests: session create/expire; cross-user rejection; no-secret assertion.
  - _Requirements: 2.1–2.8, 17.4_

- [ ] 10. Parse endpoint (orchestrator) + preview
  - Statement Controller + Ingestion Service wiring intake→extractor→detector→parser→normalizer→validator; build Preview_Transaction[] with stable `rowId`; map every outcome to status+HTTP+errorCode; never persist; never leak password/bytes.
  - Files: `statement.controller.ts`, `statement.service.ts`, `statement.routes.ts`, register in transactions router.
  - Dependencies: 2–9.
  - Acceptance: Requirement 15 parse; all status/HTTP/errorCode rows; `preview_ready` returns bankId+importToken+metadata+preview+report.
  - Tests: integration per outcome (`password_required`, `password_incorrect`, `unsupported_file`, `file_too_large`, `unsupported_scanned`, `extraction_failed`, `unsupported_bank`, `ambiguous_bank`, `parse_failed`, `validation_failed`, `preview_ready`); rowId stable+unique.
  - _Requirements: 1.1–1.6, 4.*, 5.*, 7.*, 8.*, 10.*, 14.*, 15.1, 15.3, 15.4, 15.5, 18.2_

- [ ] 11. Confirm endpoint (idempotent) + persistence via existing pipeline
  - Confirm by Import_Token + `rowDecisions`; map Canonical_Transaction → `ITransactionPayload`; persist once via existing `TransactionLogsService`; idempotency state machine; user-scoped; **no schema change**.
  - Files: `statement.service.ts` (confirm), controller/route.
  - Dependencies: 9, 10.
  - Acceptance: Requirement 3 (all idempotency states), 15.2/15.6, 16.1/16.3/16.5; second confirm returns original result, no double-insert.
  - Tests: confirm success; replay returns same result (no new inserts); confirming-in-progress; expired/unknown/foreign token; failed-classification rejected.
  - _Requirements: 3.1–3.8, 13.4, 15.2, 15.6, 16.1, 16.3, 16.5_

- [ ] 12. M1 integration + golden financial-integrity tests + security/Lambda hardening
  - Kotak golden test asserting financial aggregates (count, Σdebits, Σcredits, opening, closing, final running balance, per-row date/direction/amount/key refs; reconciliation identity when available); regression harness runs all registered banks; log-redaction assertion; verify `canvas` excluded + bundle within limits + in-memory (no `/tmp`); record timing baseline.
  - Files: `statement/__tests__/*`, sanitized `fixtures/kotak/{extracted-document.json,expected-transactions.json}`, packaging config.
  - Dependencies: 6–11.
  - Acceptance: Requirements 20.1–20.6 (Kotak), 21.1–21.5, 18.1–18.3; committed fixtures sanitized; no password in tests.
  - _Requirements: 18.1–18.3, 20.1–20.6, 21.1–21.5_

### M2 — DCB, IDFC

- [ ] 13. DCB parser + definition + golden financial-integrity fixture
  - Files: `banks/dcb/{definition,parser}.ts`, `banks/dcb/fixtures/`. Dependencies: 5–8, 12.
  - Acceptance: DCB findings (DD-MM-YYYY; Withdrawals/Deposits/Balance; single Transaction-Details narration; exclude header/opening/footer); golden aggregates pass.
  - _Requirements: 9.2, 9.4, 20.2, 20.6_

- [ ] 14. IDFC FIRST parser + definition + golden fixture (multi-page, heavy multi-line, per-page summary strip)
  - Files: `banks/idfc_first/{definition,parser}.ts`, fixtures. Dependencies: 5–8, 12.
  - Acceptance: IDFC findings (DD-Mmm-YYYY; Debit/Credit distinct x-bands; multi-line Particulars merge; strip per-page summary+headers; 73-page continuity); golden aggregates pass.
  - _Requirements: 9.2, 9.4, 20.2, 20.6_

### M3 — HDFC, Standard Chartered

- [ ] 15. HDFC parser + definition + golden fixture
  - Files: `banks/hdfc/{definition,parser}.ts`, fixtures. Dependencies: 5–8, 12.
  - Acceptance: HDFC findings (DD/MM/YY; Withdrawal/Deposit/Closing Balance; Chq./Ref.No.; UPI multi-line merge; strip header + "Page No.:"); golden aggregates pass.
  - _Requirements: 9.2, 9.4, 20.2, 20.6_

- [ ] 16. Standard Chartered parser + definition + golden fixture (hardest) + date extension
  - Extend `src/utils/common.ts` date handling for `Mmm DD` + statement-period year inference (incl. year rollover); handle blank-primary-date same-day rows as distinct; merge 4–6 line descriptions.
  - Files: `banks/standard_chartered/{definition,parser}.ts`, fixtures; date util extension.
  - Dependencies: 5–8, 12.
  - Acceptance: SC findings; blank-date + year-rollover cases; golden aggregates pass.
  - _Requirements: 9.2, 9.4, 20.1, 20.2, 20.6_

### M4 — SBI (decryption only; parsing blocked)

- [ ] 17. SBI decryption support; register as known bank WITHOUT a parser
  - `banks/sbi/definition.ts` (detection signals, IFSC `SBIN`); NO parser → detection routes SBI to `unsupported_bank` ("parsing not yet available"); verify decryption path works.
  - Files: `banks/sbi/definition.ts`, registry entry.
  - Dependencies: 3, 5, 10.
  - Acceptance: Requirement 12; no fabricated SBI transactions; NOT marked as completed transaction parsing.
  - Tests: SBI decryption feasibility (no real password in test) + assert `unsupported_bank`.
  - _Requirements: 12.1–12.4, 20.7_

### Future / Conditional / Deferred (NOT in M1; require explicit approval)

- [ ] 18. (Deferred, additive) Persist new canonical fields on `TransactionLogs`
  - Only if a documented gap justifies it: add optional `transactionMode`, provenance, etc., non-breaking.
  - Dependencies: 11. Acceptance: Requirement 16.1/16.2; Excel + existing fields unchanged; separate review.
  - _Requirements: 16.1, 16.2_

- [ ] 19. (Future migration) Converge Excel path on the canonical normalizer
  - Route Excel rows through the normalizer only after proven behavior parity; do not change current Excel behavior otherwise.
  - Dependencies: 7, 18. Acceptance: Requirement 16.4/16.5.
  - _Requirements: 16.4, 16.5_

- [ ] 20. (Conditional) Asynchronous processing for very large statements
  - Only if production measurement proves the Lambda timeout is at risk: job + polling reusing the `CategorizationJob` pattern.
  - Dependencies: 10. Acceptance: Requirement 21.3/21.4; no truncation.
  - _Requirements: 21.3, 21.4_

- [ ] 21. (Future, approval-gated) Gemini low-confidence fallback extension point
  - Define but do not build: `warnings`/ambiguous rows → `resolveLLM` repair → strict re-validation → user review; send only minimal masked rows.
  - Dependencies: 8, 10. Acceptance: Requirement 19; verify AI logging never exposes statement content.
  - _Requirements: 19.1–19.4_

## Notes

- **Kotak first** (task 6): explicit `#` row-number is the strongest boundary + completeness anchor; validates the whole pipeline end-to-end at lowest risk. Kotak-specific logic is confined to its parser (Change 24).
- **SBI transaction parsing requires a real SBI transaction statement fixture** — currently only decryption is in scope.
- Financial expected values in golden tests come from real feasibility data, never invented; unsanitized PDFs stay out of git (private fixtures).
