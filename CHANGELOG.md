# Changelog

All notable changes to `@overengineered-solutions/db-tooling` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] — unreleased (staged; not yet published)

Initial release. Collapses the Track C1.1 migration-tooling forks from
`primopicks`, `makeros`, and `oesolutions` into one published package
(Track D.1). **Staged, not published** — the npm publish token is not yet
seeded; see the "Publishing" section of the README for the two operator steps.

### Added

- **Error classification** — `classifyConnectionError` (28P01 → `auth_failure`,
  no-retry; `ECONNREFUSED`/`ETIMEDOUT`/`ENOTFOUND` → `connection_refused`),
  `ALREADY_EXISTS_CODES` (`{42P07,42701,42710,42P06,42P10}`), `isAlreadyExistsError`.
- **`##PARITY_RESULT##` fence** — `emitParityResult` / `parseParityResult` /
  `PARITY_RESULT_OPEN` / `PARITY_RESULT_CLOSE`, plus the shared `getFlagValue`
  CLI helper. The fence strings are the load-bearing contract the OES
  audit-automation greps for.
- **Driver-agnostic core** — an `SqlExecutor` interface (`query()` + `end()`);
  the apply state machine issues literal `BEGIN`/`COMMIT`/`ROLLBACK`. The core
  has **zero runtime dependencies**; `pg` and `postgres` are optional peer deps
  used only by the opt-in `./adapters/pg` and `./adapters/postgres-js` subpaths.
- **Discovery** — `filenameStrategy`/`filenameDiscovery` (supabase 14-digit
  version) and `journalStrategy`/`journalDiscovery` (drizzle journal idx order,
  SHA256 of raw committed bytes).
- **Ledger strategies** — `supabaseFileTimestampLedger` (version key, ON CONFLICT
  DO NOTHING, `managed` flag, `searchPath` beforeApply) and `drizzleHashLedger`
  (sha256 key, WHERE NOT EXISTS, `created_at` = journal `when`).
- **Runnability rewriter** (`./rewriters`) — `rewriteForRunnability(opts)` with
  `stripConcurrently` / `neutralizeCron` / `guardVault` / `stripCronVaultDoBlocks`;
  the comment/string/dollar-quote-aware walker ported byte-for-byte from
  primopicks. `rewriteNamespace({schema})` re-homes `public.*` (identity when
  `schema === 'public'`).
- **Runner + checker** — `createMigrationRunner` / `createMigrationChecker` over
  the four pluggable strategies, plus `supabaseDefaults` / `drizzleDefaults`
  dialect sugar.
- **Collision gate** (`./collisions`) — `checkMigrationCollisions(...)`,
  zero-dependency (fs + git + gh via an injectable shell runner), no DB.

### Deferred

- The full **migration-parity engine** collapse (Track D.2). The `LedgerStrategy`
  / `DiscoveryStrategy` abstractions and the `ParityResultPayload` type ship in
  0.1.0 as the landing pad for it.
