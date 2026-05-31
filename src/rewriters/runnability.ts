// The runnability rewriter — the load-bearing transform that lets committed
// migrations apply in a single transaction on ANY plain Postgres.
//
// The comment/string/dollar-quote-aware walker (`replaceOutsideStringsAndComments`)
// and the cron/vault helpers are ported BYTE-FOR-BYTE from primopicks's
// `scripts/shared-test-rewriters.ts` (the canonical, fullest implementation).
// makeros only needs `stripIndexConcurrently`; primopicks and oesolutions
// need the full cron/vault/do-block treatment. Both are the same code, gated
// by `RunnabilityOptions`.

import type { Rewriter } from '../types.js';

export type { Rewriter } from '../types.js';

// Apply `transform` only to spans of SQL that are NOT inside:
//   • -- line comments
//   • /* ... */ block comments (nesting tracked)
//   • '...' string literals (escaping '' tracked)
//   • $tag$ ... $tag$ dollar-quoted bodies (matched tag)
//
// Returns the SQL with `transform` applied per code-region. String /
// comment / dollar-quoted regions pass through verbatim. This keeps
// the rewriters from corrupting documentation or escaped data that
// happens to mention `public.` etc.
export function replaceOutsideStringsAndComments(
  sql: string,
  transform: (codeRegion: string) => string,
): string {
  const out: string[] = [];
  let i = 0;
  let codeStart = 0;

  const flushCode = (upTo: number) => {
    if (upTo > codeStart) out.push(transform(sql.slice(codeStart, upTo)));
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    // -- line comment
    if (ch === '-' && next === '-') {
      flushCode(i);
      const eol = sql.indexOf('\n', i);
      const end = eol === -1 ? sql.length : eol;
      out.push(sql.slice(i, end));
      i = end;
      codeStart = i;
      continue;
    }
    // /* block comment */ (pg supports nesting — track depth)
    if (ch === '/' && next === '*') {
      flushCode(i);
      const start = i;
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      out.push(sql.slice(start, i));
      codeStart = i;
      continue;
    }
    // '...' single-quoted string. SQL escapes '' inside.
    if (ch === "'") {
      flushCode(i);
      const start = i;
      i++;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          // doubled-quote escape — consume both
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      out.push(sql.slice(start, i));
      codeStart = i;
      continue;
    }
    // $tag$ ... $tag$ dollar-quoted body. Tag may be empty (bare $$).
    if (ch === '$') {
      const tagMatch = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        flushCode(i);
        const start = i;
        const end = sql.indexOf(tag, i + tag.length);
        if (end === -1) {
          // unterminated — bail and pass through the rest verbatim
          out.push(sql.slice(start));
          return out.join('');
        }
        out.push(sql.slice(start, end + tag.length));
        i = end + tag.length;
        codeStart = i;
        continue;
      }
    }
    i++;
  }
  flushCode(i);
  return out.join('');
}

// `CREATE INDEX CONCURRENTLY` can't run inside a transaction block.
// Both the bootstrap (one big tx) and the apply (per-migration tx) need
// non-concurrent index creation; a throwaway/shared DB is small enough that
// the brief lock is harmless.
export function stripIndexConcurrently(sql: string): string {
  return sql.replace(/\bcreate\s+index\s+concurrently\b/gi, 'create index');
}

// Comments out pg_cron extension creation and any
// cron.schedule/unschedule/alter_job calls, including multi-line
// dollar-quoted bodies. Walks parens + tagged dollar-quote depth so
// semicolons inside `$$ ... $$` OR `$body$ ... $body$` bodies don't
// end the comment block prematurely.
export function commentOutCronLines(sql: string): string {
  return commentOutStatementsStartingWith(
    sql,
    [
      'select cron.schedule(',
      'perform cron.unschedule(',
      'select cron.alter_job(',
      'select cron.unschedule(',
    ],
    (line) => {
      const stripped = line.trim().toLowerCase();
      return (
        stripped.includes('create extension if not exists pg_cron') ||
        stripped.includes('create extension if not exists pg_net')
      );
    },
  );
}

// Vault calls (`vault.create_secret(...)`) reference secrets bound to PROD
// URLs / bearer tokens. Replaying them into a throwaway DB would either fail
// (vault locked down) or seed the wrong values.
export function commentOutVaultLines(sql: string): string {
  return commentOutStatementsStartingWith(
    sql,
    ['select vault.create_secret('],
    () => false,
  );
}

// Shared helper. Walks the SQL line by line; when a line starts with
// any of the `triggers`, comment out everything through the
// statement's terminating `;` at parenthesis depth 0, respecting
// dollar-quoted bodies (with proper tag matching). Also comments out
// any single line for which `singleLinePredicate` returns true.
function commentOutStatementsStartingWith(
  sql: string,
  triggers: readonly string[],
  singleLinePredicate: (line: string) => boolean,
): string {
  const out: string[] = [];
  const lines = sql.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const stripped = line.trim().toLowerCase();
    if (singleLinePredicate(line)) {
      out.push(`-- [shared-test-skip] ${line}`);
      i++;
      continue;
    }
    if (triggers.some((t) => stripped.startsWith(t))) {
      let depth = 0;
      let activeTag: string | null = null;
      let done = false;
      while (i < lines.length && !done) {
        const cur = lines[i]!;
        let c = 0;
        while (c < cur.length) {
          if (cur[c] === '$') {
            // Match $tag$ or bare $$. Tag is alpha + underscore + digit.
            const slice = cur.slice(c);
            const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(slice);
            if (m) {
              const tag = m[0];
              if (activeTag === null) {
                activeTag = tag;
              } else if (activeTag === tag) {
                activeTag = null;
              }
              c += tag.length;
              continue;
            }
          }
          if (activeTag !== null) {
            c++;
            continue;
          }
          if (cur[c] === '(') depth++;
          else if (cur[c] === ')') depth--;
          else if (cur[c] === ';' && depth === 0) {
            done = true;
          }
          c++;
        }
        out.push(`-- [shared-test-skip] ${cur}`);
        i++;
      }
      continue;
    }
    out.push(line);
    i++;
  }
  return out.join('\n');
}

// Comment out `do $$ ... end $$;` blocks that reference cron.job
// or vault.decrypted_secrets — these are the typical post-schedule
// "verification" blocks that follow `select cron.schedule(...)` or
// `select vault.create_secret(...)`. On a throwaway DB the cron + vault
// statements are stripped, so the verifications would fail with
// "relation cron.job does not exist" or similar. Strip the whole block.
export function commentOutCronOrVaultDoBlocks(sql: string): string {
  const out: string[] = [];
  const lines = sql.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const stripped = line.trim().toLowerCase();
    // Detect a do-block opener. Supports tagged dollar quotes like
    // `do $verify$ ...` as well as bare `do $$`.
    const opener = /^do\s+\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(stripped);
    if (opener) {
      // The opener's tag (empty string for bare $$). We track the
      // currently-active dollar-quoted body by matching the SAME
      // tag — naive $$-counting could be fooled by nested
      // $$ inside a $tag$ body (e.g. EXECUTE format('... $$ ...') $tag$).
      const openTag = opener[0].slice(2).replace(/\$$/, ''); // tag without surrounding $
      const fullTag = `$${openTag}$`;
      const blockLines: string[] = [line];
      // Skip past the opening tag on the first line so we don't
      // immediately close on it.
      const firstIndex = line.toLowerCase().indexOf(fullTag.toLowerCase());
      // Walk the rest of the first line + subsequent lines until we
      // see the matching close tag at the right position.
      let foundClose = false;
      // Check the rest of the opening line first.
      if (firstIndex !== -1) {
        const after = line.slice(firstIndex + fullTag.length);
        if (after.toLowerCase().includes(fullTag.toLowerCase())) {
          foundClose = true;
        }
      }
      i++;
      while (i < lines.length && !foundClose) {
        const cur = lines[i]!;
        blockLines.push(cur);
        if (cur.toLowerCase().includes(fullTag.toLowerCase())) {
          foundClose = true;
          i++;
          break;
        }
        i++;
      }
      const blockText = blockLines.join('\n').toLowerCase();
      const referencesCron = /\bcron\.job\b/.test(blockText);
      const referencesVault = /\bvault\.decrypted_secrets\b/.test(blockText);
      // pg_net's net.http_post is also stripped at the statement level
      // (commentOutCronLines doesn't catch raw net.* calls, but verification
      // blocks that introspect for them are equivalent dead code on a
      // throwaway DB). Keep this conservative — only catch verification
      // blocks that LOOK like they were checking post-schedule state.
      const referencesNet = /\bnet\.http_post\b/.test(blockText);
      if (referencesCron || referencesVault || referencesNet) {
        for (const bl of blockLines) {
          out.push(`-- [shared-test-skip] ${bl}`);
        }
      } else {
        out.push(...blockLines);
      }
      continue;
    }
    out.push(line);
    i++;
  }
  return out.join('\n');
}

// ── The configurable runnability rewriter ────────────────────────────
//
// One factory expresses every repo's runnability need:
//   • makeros      → rewriteForRunnability()                        (strip CONCURRENTLY only)
//   • primopicks   → rewriteForRunnability({ neutralizeCron: true, guardVault: true,
//                                            stripCronVaultDoBlocks: true })
//   • oesolutions  → same as primopicks (vault-heavy corpus)
//
// The default is CONCURRENTLY-only, matching makeros's `stripIndexConcurrently`
// exactly when no options are passed.
export interface RunnabilityOptions {
  /** Downgrade CREATE INDEX CONCURRENTLY → CREATE INDEX. Default true. */
  stripConcurrently?: boolean;
  /** Comment cron.schedule/unschedule/alter_job + pg_cron/pg_net extension. PP/OES=true. */
  neutralizeCron?: boolean;
  /** Comment vault.create_secret(...). PP/OES=true. */
  guardVault?: boolean;
  /** Comment do-blocks referencing cron.job / vault.decrypted_secrets / net.http_post. PP/OES=true. */
  stripCronVaultDoBlocks?: boolean;
}

export function rewriteForRunnability(opts: RunnabilityOptions = {}): Rewriter {
  const {
    stripConcurrently = true,
    neutralizeCron = false,
    guardVault = false,
    stripCronVaultDoBlocks = false,
  } = opts;
  // Compose in the SAME nesting order primopicks uses so output is identical:
  //   commentOutCronOrVaultDoBlocks(commentOutVaultLines(commentOutCronLines(stripIndexConcurrently(sql))))
  // Each disabled layer is skipped. With all four enabled this is byte-equal
  // to primopicks's `rewriteForRunnability`; with only stripConcurrently it is
  // byte-equal to makeros's.
  return (sql: string): string => {
    let out = sql;
    if (stripConcurrently) out = stripIndexConcurrently(out);
    if (neutralizeCron) out = commentOutCronLines(out);
    if (guardVault) out = commentOutVaultLines(out);
    if (stripCronVaultDoBlocks) out = commentOutCronOrVaultDoBlocks(out);
    return out;
  };
}
