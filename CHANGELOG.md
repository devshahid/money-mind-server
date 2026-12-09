## [4.3.0](https://github.com/devshahid/money-mind-server/compare/v4.2.2...v4.3.0) (2026-12-09)

### Features

- unify bank selection and add select-all for statement previews ([11e9f35](https://github.com/devshahid/money-mind-server/commit/11e9f3531a88ef4efd5abd43f4cbe768c4fde466))

## [4.2.2](https://github.com/devshahid/money-mind-server/compare/v4.2.1...v4.2.2) (2026-12-08)

### Bug Fixes

- **statement:** preserve and extract PDF uploads efficiently ([2c24782](https://github.com/devshahid/money-mind-server/commit/2c24782bc3b53b84ded52835b4258da76e41d54d))

## [4.2.1](https://github.com/devshahid/money-mind-server/compare/v4.2.0...v4.2.1) (2026-12-08)

### Bug Fixes

- **deploy:** package PDF.js as a runtime dependency ([9ae4d6d](https://github.com/devshahid/money-mind-server/commit/9ae4d6d7f7f4c4f273315fd6cf87b637fce0e34a))

## [4.2.0](https://github.com/devshahid/money-mind-server/compare/v4.1.0...v4.2.0) (2026-12-08)

### Features

- **statement:** add bank detection engine + registry + DCB definition (task 5) ([be276a1](https://github.com/devshahid/money-mind-server/commit/be276a1bff498659d9ab7597918c2451b7888c7f))
- **statement:** add DCB parser + golden financial-integrity test ([89f6258](https://github.com/devshahid/money-mind-server/commit/89f6258c9d1c3ef94a75101afa4e2f55101a291d))
- **statement:** add generic coordinate-aware PDF extractor (tasks 3-4) ([64c04eb](https://github.com/devshahid/money-mind-server/commit/64c04ebae560dc3ff98444d7d01f878e4d320f57))
- **statement:** add IDFC/HDFC/Standard Chartered/Kotak parsers + SBI detection (task 10) ([5810c42](https://github.com/devshahid/money-mind-server/commit/5810c42dee2ef99893350e64ed55c332a842dfa4))
- **statement:** add PDF import contracts ([db47dc5](https://github.com/devshahid/money-mind-server/commit/db47dc5d10e886c40f95927882c8cfa4a31bb372))
- **statement:** add PDF intake and validation ([47778b2](https://github.com/devshahid/money-mind-server/commit/47778b239fedcf79de1137e3d53c1853854f8023))
- **statement:** add Raw→Canonical normalizer + StatementMetadata assembly ([5edde6a](https://github.com/devshahid/money-mind-server/commit/5edde6a313c32d4b0ae4cf5b589ebe2281d634d3))
- **statement:** add transaction validator + shared dedup hash + payload mapper ([0b97520](https://github.com/devshahid/money-mind-server/commit/0b975205db4253cf33bb2a2d1686a30e16accd40))
- **statement:** wire stateless parse + confirm endpoints end-to-end ([79323b9](https://github.com/devshahid/money-mind-server/commit/79323b97e7fdedc11cdd0b999136d653b0e31a85))
- **transactions:** add GET /transaction-logs/bank-names (distinct bank names) ([b5a5136](https://github.com/devshahid/money-mind-server/commit/b5a5136cd823af3729313b307806df8d4b7b3adb))

### Bug Fixes

- **statement:** guard balance reconciliation ([45af6cd](https://github.com/devshahid/money-mind-server/commit/45af6cd0631810f40ec64296584d0da623826114))
- **statement:** handle negative balances and report validation failures ([#24](https://github.com/devshahid/money-mind-server/issues/24)) ([92347ee](https://github.com/devshahid/money-mind-server/commit/92347eea1aa39abeebd561ae67e51304ce6012fd))

## [4.1.0](https://github.com/devshahid/money-mind-server/compare/v4.0.2...v4.1.0) (2026-09-08)

### Features

- **ai:** add Gemini AI configuration and integration ([#23](https://github.com/devshahid/money-mind-server/issues/23)) ([570789c](https://github.com/devshahid/money-mind-server/commit/570789c6e14f4556644e2b315a69f6759bc25726))

## [4.0.2](https://github.com/devshahid/money-mind-server/compare/v4.0.1...v4.0.2) (2026-09-08)

### Bug Fixes

- stabilize ledger sync and server-first entry caching ([1495e94](https://github.com/devshahid/money-mind-server/commit/1495e94b46db8079988d21c0eea944fc5a47e51d))

## [4.0.1](https://github.com/devshahid/money-mind-server/compare/v4.0.0...v4.0.1) (2026-09-08)

### Bug Fixes

- **ledger:** batch unlink sync operations ([761d798](https://github.com/devshahid/money-mind-server/commit/761d7986dba6fec3592bb76b71af9e52f02469a5))

## [4.0.0](https://github.com/devshahid/money-mind-server/compare/v3.0.0...v4.0.0) (2026-09-03)

### ⚠ BREAKING CHANGES

- **ledger:** enforce ledger entry user isolation, plus CI/tooling hardening (#19)
- **ledger:** enforce user ownership on ledger entry sync and add userId backstop (#18)

### Features

- **ledger:** process sync operations ([#22](https://github.com/devshahid/money-mind-server/issues/22)) ([c53546c](https://github.com/devshahid/money-mind-server/commit/c53546c2ee5ee2d8f05352d19bb58a4e1882afdb))

### Bug Fixes

- **ci:** pin conventionalcommits preset to v8 for semantic-release writer compatibility ([e3430e8](https://github.com/devshahid/money-mind-server/commit/e3430e898ed44fbbd74e14b6a18f0f14d457d074))
- **ledger:** enforce ledger entry user isolation, plus CI/tooling hardening ([#19](https://github.com/devshahid/money-mind-server/issues/19)) ([98f123e](https://github.com/devshahid/money-mind-server/commit/98f123ef459ce4c6063e918053a2bdd480680c9a))
- **ledger:** enforce user ownership on ledger entry sync and add userId backstop ([#18](https://github.com/devshahid/money-mind-server/issues/18)) ([3a546b2](https://github.com/devshahid/money-mind-server/commit/3a546b2f619330b2253d1d53f2d29590db477ab5))

## [3.0.0](https://github.com/devshahid/money-mind-server/compare/v2.0.0...v3.0.0) (2026-08-25)

### ⚠ BREAKING CHANGES

- **ledger:** enforce ledger entry user isolation (+ CI/semantic-release tooling) (#20)

### Bug Fixes

- **ci:** pin conventionalcommits preset to v8 for semantic-release compatibility ([#21](https://github.com/devshahid/money-mind-server/issues/21)) ([26642ec](https://github.com/devshahid/money-mind-server/commit/26642ecad3e0e569bab77ab979349daa9bcbffd9))
- **ledger:** enforce ledger entry user isolation (+ CI/semantic-release tooling) ([#20](https://github.com/devshahid/money-mind-server/issues/20)) ([c3c15e3](https://github.com/devshahid/money-mind-server/commit/c3c15e345052ce19f28e6a48c17a2a735fd2285a)), closes [#17](https://github.com/devshahid/money-mind-server/issues/17) [#15](https://github.com/devshahid/money-mind-server/issues/15) [#14](https://github.com/devshahid/money-mind-server/issues/14) [#12](https://github.com/devshahid/money-mind-server/issues/12) [#10](https://github.com/devshahid/money-mind-server/issues/10)

# 1.0.0 (2026-08-25)

### Bug Fixes

- add env vars for AI tests in CI pipeline ([ccf1b56](https://github.com/devshahid/money-mind-server/commit/ccf1b56aa8a959a0e35f2de85dac6df83abba8dd))
- added logs for validation LLM response ([161ce74](https://github.com/devshahid/money-mind-server/commit/161ce74c5a86fe124385e6daa51329eeb2f33e30))
- correct transactionType validation and default pagination limit ([#5](https://github.com/devshahid/money-mind-server/issues/5)) ([f574e54](https://github.com/devshahid/money-mind-server/commit/f574e54d0144412988d5da9443d741e1b0eca843))
- handle stale MongoDB connections on Lambda cold starts ([69f12b0](https://github.com/devshahid/money-mind-server/commit/69f12b0b301aa7865b2d7a640dea05167950bd40))
- reduce AI batch size to 10 and add 25s LLM timeout to prevent 504s ([f5bbe43](https://github.com/devshahid/money-mind-server/commit/f5bbe43821371fae756e443ed3b5594563f190a0))
- switch to gpt-4o-mini, increase batch to 25, add LLM timeout ([a93c990](https://github.com/devshahid/money-mind-server/commit/a93c9905e5687b085913e6504a9aacc7457311ef))

### Features

- add isCredit to suggest-categories response and userOverride support in apply-suggestions ([8f5bc1f](https://github.com/devshahid/money-mind-server/commit/8f5bc1f62cc12d70ed9e0f8da4bcecaa36a6e0d1))
- add Refunds & Reversals category ([f40dad5](https://github.com/devshahid/money-mind-server/commit/f40dad58307b6908d543f91bcf4ef9d91f5f76a9))
- add uncategorized filter support with query ([7ae6cf2](https://github.com/devshahid/money-mind-server/commit/7ae6cf2213bf84634d066ef4e5b16fed31cf7fc5))
- added docs modified ai category response ([d3cf55e](https://github.com/devshahid/money-mind-server/commit/d3cf55e286b7da0f84f524b7fb47e48e8f958fab))
- added unit and integration testing ([#3](https://github.com/devshahid/money-mind-server/issues/3)) ([4e284a2](https://github.com/devshahid/money-mind-server/commit/4e284a2ce7638943522248a3e0c24942484df18e))
- migrate AI from deprecated GitHub Models to local Ollama with async job processing ([ebad3e5](https://github.com/devshahid/money-mind-server/commit/ebad3e5999fe6ffa6b224aab2aba44dd28615027))
- migrate AI to local Ollama with async job processing ([08d54b4](https://github.com/devshahid/money-mind-server/commit/08d54b4b0d5825c2f886f323609f1fa3ec4dcbe1))

# 1.0.0 (2026-07-17)

### Bug Fixes

- add env vars for AI tests in CI pipeline ([ccf1b56](https://github.com/devshahid/money-mind-server/commit/ccf1b56aa8a959a0e35f2de85dac6df83abba8dd))
- added logs for validation LLM response ([161ce74](https://github.com/devshahid/money-mind-server/commit/161ce74c5a86fe124385e6daa51329eeb2f33e30))
- handle stale MongoDB connections on Lambda cold starts ([69f12b0](https://github.com/devshahid/money-mind-server/commit/69f12b0b301aa7865b2d7a640dea05167950bd40))
- reduce AI batch size to 10 and add 25s LLM timeout to prevent 504s ([f5bbe43](https://github.com/devshahid/money-mind-server/commit/f5bbe43821371fae756e443ed3b5594563f190a0))
- switch to gpt-4o-mini, increase batch to 25, add LLM timeout ([a93c990](https://github.com/devshahid/money-mind-server/commit/a93c9905e5687b085913e6504a9aacc7457311ef))

### Features

- add isCredit to suggest-categories response and userOverride support in apply-suggestions ([8f5bc1f](https://github.com/devshahid/money-mind-server/commit/8f5bc1f62cc12d70ed9e0f8da4bcecaa36a6e0d1))
- add Refunds & Reversals category ([f40dad5](https://github.com/devshahid/money-mind-server/commit/f40dad58307b6908d543f91bcf4ef9d91f5f76a9))
- add uncategorized filter support with query ([7ae6cf2](https://github.com/devshahid/money-mind-server/commit/7ae6cf2213bf84634d066ef4e5b16fed31cf7fc5))
- added docs modified ai category response ([d3cf55e](https://github.com/devshahid/money-mind-server/commit/d3cf55e286b7da0f84f524b7fb47e48e8f958fab))
- added unit and integration testing ([#3](https://github.com/devshahid/money-mind-server/issues/3)) ([4e284a2](https://github.com/devshahid/money-mind-server/commit/4e284a2ce7638943522248a3e0c24942484df18e))
