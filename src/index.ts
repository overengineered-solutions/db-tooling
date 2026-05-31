// @overengineered-solutions/db-tooling — shared migration tooling for the OES
// portfolio. Collapses the C1.1 apply-runner + check + runnability rewriters +
// collision gate from primopicks, makeros, and oesolutions into one package.
//
// Root barrel: errors, parity-result fence, discovery, ledger, rewriters,
// runner, checker, and the shared types. The driver-coupled `./adapters/*`
// and the `./collisions` gate are SEPARATE subpaths (not re-exported here) so
// importing the core never pulls in a driver or git/gh shell code.

// ── shared types ──────────────────────────────────────────────────────
export type {
  InfraReason,
  SqlExecutor,
  MigrationFile,
  DiscoveryStrategy,
  LedgerStrategy,
  Rewriter,
  ErrorPolicy,
  Dialect,
  ParityResultPayload,
} from './types.js';

// ── error classification ─────────────────────────────────────────────
export {
  classifyConnectionError,
  ALREADY_EXISTS_CODES,
  isAlreadyExistsError,
} from './errors.js';

// ── ##PARITY_RESULT## fence + CLI flag helper ─────────────────────────
export {
  PARITY_RESULT_OPEN,
  PARITY_RESULT_CLOSE,
  emitParityResult,
  parseParityResult,
  getFlagValue,
} from './parity-result.js';

// ── discovery primitives ─────────────────────────────────────────────
export {
  parseMigrationName,
  filenameDiscovery,
  filenameStrategy,
  journalDiscovery,
  journalStrategy,
  sha256Raw,
} from './discovery.js';

// ── ledger strategies ─────────────────────────────────────────────────
export {
  supabaseFileTimestampLedger,
  type SupabaseFileTimestampLedgerOptions,
} from './ledger/supabase-file-timestamp.js';
export {
  drizzleHashLedger,
  type DrizzleHashLedgerOptions,
} from './ledger/drizzle-hash.js';

// ── rewriters (also available at the ./rewriters subpath) ─────────────
export {
  rewriteForRunnability,
  stripIndexConcurrently,
  commentOutCronLines,
  commentOutVaultLines,
  commentOutCronOrVaultDoBlocks,
  replaceOutsideStringsAndComments,
  type RunnabilityOptions,
} from './rewriters/runnability.js';
export {
  rewriteNamespace,
  rewritePublicRefs,
  rewriteSearchPath,
  type NamespaceOptions,
} from './rewriters/namespace.js';

// ── runner + checker + dialect sugar ──────────────────────────────────
export {
  createMigrationRunner,
  supabaseDefaults,
  drizzleDefaults,
  type MigrationRunnerConfig,
  type RunResult,
} from './runner.js';
export {
  createMigrationChecker,
  type MigrationCheckerConfig,
  type CheckResult,
} from './checker.js';
