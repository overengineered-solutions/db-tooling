// The namespace rewriter — Supabase-only re-home of PROD's `public.*` schema
// into a per-app schema (public.→<schema>. + introspection-literal rewrite +
// search_path). Ported from primopicks's `rewriteNamespace`
// (= rewriteSearchPath ∘ rewritePublicRefs).
//
// IDENTITY when `schema === 'public'` (the oesolutions case: OES tables live
// in `public` on both PROD and shared-test, so there is nothing to re-home).

import type { Rewriter } from '../types.js';
import { replaceOutsideStringsAndComments } from './runnability.js';

export function rewritePublicRefs(sql: string, schema: string): string {
  // 1. `public.<thing>` → `<schema>.<thing>` (qualified refs).
  //    Comment/string-safe via the shared walker.
  // 2. Introspection patterns that compare against the literal `'public'`
  //    need to compare against `'<schema>'` on the per-app target instead.
  //    Covers: table_schema, nspname, schema_name, schemaname.
  // 3. Casts to regnamespace: `'public'::regnamespace` (pg_proc lookups).
  let out = replaceOutsideStringsAndComments(sql, (chunk) =>
    chunk.replace(/\bpublic\./g, `${schema}.`),
  );
  out = out.replace(
    /\b(table_schema|nspname|schema_name|schemaname)\s*=\s*'public'/gi,
    `$1 = '${schema}'`,
  );
  out = out.replace(/'public'::regnamespace/gi, `'${schema}'::regnamespace`);
  return out;
}

export function rewriteSearchPath(sql: string, schema: string): string {
  // Two cases:
  //   1. `set search_path = public` (bare) → replace with the canonical
  //      <schema>-first path.
  //   2. `set search_path = public, <more>` (multi-schema) → prepend <schema>
  //      so unqualified refs in the function body resolve to the per-app
  //      schema. Keep the caller's extras.
  // Do (2) first so case (1)'s no-comma guard works correctly.
  let out = sql.replace(
    /set\s+search_path\s*=\s*public(\s*,[^;\n]*)/gi,
    `set search_path = ${schema}, public$1`,
  );
  out = out.replace(
    /set\s+search_path\s*=\s*public\b(?!\s*,)/gi,
    `set search_path = ${schema}, public, extensions, auth, vault`,
  );
  return out;
}

export interface NamespaceOptions {
  /** The per-app schema to re-home `public.*` into. `'public'` = identity. */
  schema: string;
}

/**
 * Supabase-only re-home: `public.<x>` → `<schema>.<x>` + introspection-literal
 * rewrite + search_path prepend. Returns the SQL unchanged (identity) when
 * `schema === 'public'`, which is the oesolutions case.
 */
export function rewriteNamespace(opts: NamespaceOptions): Rewriter {
  const { schema } = opts;
  return (sql: string): string => {
    if (schema === 'public') return sql; // OES: nothing to re-home.
    return rewriteSearchPath(rewritePublicRefs(sql, schema), schema);
  };
}
