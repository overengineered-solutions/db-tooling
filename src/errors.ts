// Error classification primitives — byte-ports of the shared classifier and
// the ALREADY_EXISTS recovery code set that are identical across primopicks,
// makeros, and oesolutions today.

import type { InfraReason } from './types.js';

export type { InfraReason } from './types.js';

// ---------------------------------------------------------------------------
// 28P01 classifier. Carried VERBATIM from the sibling apply-runners /
// check-scripts. A 28P01 / "password authentication failed" is an
// auth_failure — exit 2, do NOT retry (it is ambiguous between a bad
// credential and pooler password-propagation lag; retrying masks the former).
// Returns null when the error is NOT an infra/connection error: callers treat
// null as a "real DDL error".
// ---------------------------------------------------------------------------
export function classifyConnectionError(err: unknown): InfraReason | null {
  const e = err as { code?: string; message?: string } | null;
  const code = e?.code ?? '';
  const msg = e?.message ?? '';
  if (code === '28P01' || /password authentication failed/i.test(msg)) {
    return 'auth_failure';
  }
  if (
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'ENOTFOUND' ||
    /connection refused|timeout|getaddrinfo/i.test(msg)
  ) {
    return 'connection_refused';
  }
  return null;
}

// ---------------------------------------------------------------------------
// ALREADY_EXISTS recovery codes. If applying DDL throws one of these, the
// object already exists — the schema already matches. The runner rolls back
// the SQL txn, then records the ledger row in a SEPARATE txn so the ledger
// converges without re-running DDL that can't be made idempotent.
//   42P07 duplicate_table     42701 duplicate_column   42710 duplicate_object
//   42P06 duplicate_schema    42P10 duplicate_alias / invalid_column_reference
// ---------------------------------------------------------------------------
export const ALREADY_EXISTS_CODES: ReadonlySet<string> = new Set([
  '42P07',
  '42701',
  '42710',
  '42P06',
  '42P10',
]);

export function isAlreadyExistsError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && ALREADY_EXISTS_CODES.has(code);
}
