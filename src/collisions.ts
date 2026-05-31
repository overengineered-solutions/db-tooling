// `@overengineered-solutions/db-tooling/collisions` — the timestamp-collision
// gate. ZERO database coupling: it reads migration filenames off disk + the
// base ref via git + other open PRs via the GitHub CLI, then flags any
// `<prefix>_*.sql` whose prefix appears in more than one source.
//
// Ported from primopicks/oesolutions `check-migration-collisions.ts`. The only
// genuine per-repo variance is the migrations dir + the repo slug + the base
// ref + the prefix-renumber hint (sequential `NNNN` vs 14-digit timestamp) —
// all expressed as config. The `execSync`/git/gh shell runner is injectable so
// the gate is unit-testable without a real git tree or network.
//
// Why this exists: makerspace 2026-05-04 PR #29/#31 both grabbed `0076_*`
// (each opened against a pristine drizzle folder; drizzle-kit auto-numbered to
// the next free index). When #31 merged first, #29 collided with no automated
// catch. Supabase-CLI timestamp prefixes make same-second clashes rare, but
// this is defence-in-depth for that and for hand-authored migrations.

import { execSync } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';

/** Injectable shell runner so the gate is testable without git/gh/network. */
export type ShellRunner = (
  cmd: string,
  opts?: { allowFail?: boolean },
) => string;

/** Default runner: real `execSync`. Throws on failure unless `allowFail`. */
export const defaultShellRunner: ShellRunner = (cmd, opts = {}) => {
  try {
    return execSync(cmd, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (e: unknown) {
    if (opts.allowFail) return '';
    const err = e as { stderr?: Buffer; stdout?: Buffer; message: string };
    const stderr = err.stderr?.toString() ?? '';
    const stdout = err.stdout?.toString() ?? '';
    throw new Error(`Command failed: ${cmd}\n${stderr || stdout || err.message}`);
  }
};

export interface CheckMigrationCollisionsOptions {
  /** Migration folder, e.g. 'supabase/migrations' or 'packages/db/drizzle'. */
  migrationsDir: string;
  /** owner/name for the cross-PR `gh` reads. */
  repo: string;
  /** Base branch to diff "new on this branch" against. Default 'main'. */
  baseRef?: string;
  /**
   * Strict mode (the Vercel build chain). Refuses to no-op: an empty folder or
   * an unreadable base ref is a failure, not a silent skip. Default false.
   */
  strict?: boolean;
  /** Self head ref (skipped in the cross-PR scan). Default: env or `git`. */
  selfHeadRef?: string | null;
  /** Injected shell runner (tests pass a fake). Default real execSync. */
  shell?: ShellRunner;
  /** Log sink; default console.log. */
  log?: (line: string) => void;
  /** Error log sink; default console.error. */
  errorLog?: (line: string) => void;
}

export interface CollisionEntry {
  source: string;
  file: string;
}
export interface Collision {
  prefix: string;
  entries: CollisionEntry[];
}
export interface CollisionResult {
  /** true = no collisions (or nothing to check). false = collisions or a strict failure. */
  ok: boolean;
  collisions: Collision[];
  newFiles: string[];
  /** Set when ok is false because of a strict-mode precondition, not a clash. */
  strictFailure?: string;
}

function extractPrefix(filename: string): string | null {
  const base = basename(filename, '.sql');
  const idx = base.indexOf('_');
  if (idx === -1) return null;
  return base.slice(0, idx);
}

function listSqlFiles(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

function listFromGitRef(
  shell: ShellRunner,
  ref: string,
  folder: string,
): string[] {
  const out = shell(`git ls-tree -r --name-only ${ref} -- ${folder}`, {
    allowFail: true,
  });
  if (!out) return [];
  return out
    .split('\n')
    .map((p) => basename(p))
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

function listFromOpenPRs(
  shell: ShellRunner,
  repo: string,
  folder: string,
  selfHeadRef: string | null,
): Array<{ pr: number; head: string; files: string[] }> {
  const json = shell(
    `gh pr list --repo ${repo} --state open --json number,headRefName --limit 100`,
    { allowFail: true },
  );
  if (!json) return [];
  const prs: Array<{ number: number; headRefName: string }> = JSON.parse(json);
  const result: Array<{ pr: number; head: string; files: string[] }> = [];
  for (const pr of prs) {
    if (selfHeadRef && pr.headRefName === selfHeadRef) continue; // skip self
    const filesJson = shell(
      `gh api -H "Accept: application/vnd.github+json" repos/${repo}/pulls/${pr.number}/files --paginate`,
      { allowFail: true },
    );
    if (!filesJson) continue;
    const filesArr: Array<{ filename: string; status: string }> =
      JSON.parse(filesJson);
    const files = filesArr
      .filter((f) => f.status !== 'removed')
      .filter(
        (f) => f.filename.startsWith(`${folder}/`) && f.filename.endsWith('.sql'),
      )
      .map((f) => basename(f.filename));
    if (files.length > 0) result.push({ pr: pr.number, head: pr.headRefName, files });
  }
  return result;
}

/**
 * Run the collision check. Returns a structured result instead of calling
 * process.exit, so callers (and tests) decide what to do. The thin app wrapper
 * maps `ok:false` to exit 1.
 */
export function checkMigrationCollisions(
  opts: CheckMigrationCollisionsOptions,
): CollisionResult {
  const shell = opts.shell ?? defaultShellRunner;
  const log = opts.log ?? console.log;
  const errorLog = opts.errorLog ?? console.error;
  const baseRef = opts.baseRef ?? 'main';
  const strict = opts.strict ?? false;
  const folderArg = opts.migrationsDir;
  const folder = resolve(process.cwd(), folderArg);

  const localFiles = listSqlFiles(folder);

  if (localFiles.length === 0) {
    if (strict) {
      const msg =
        `[migration-collisions] --strict: no migration files under ${folderArg}. ` +
        'Strict mode (used by the Vercel build chain) refuses to silently skip — a missing ' +
        'migrations folder at build time is the same class of drift this gate exists to catch.';
      errorLog(msg);
      return { ok: false, collisions: [], newFiles: [], strictFailure: msg };
    }
    log(`[migration-collisions] no migration files under ${folderArg} — nothing to check.`);
    return { ok: true, collisions: [], newFiles: [] };
  }

  // Files NEW on this branch vs base (only new files can collide).
  let baseFiles: string[] = [];
  let baseRefUsed = '';
  for (const ref of [`origin/${baseRef}`, baseRef]) {
    const f = listFromGitRef(shell, ref, folderArg);
    if (f.length > 0) {
      baseFiles = f;
      baseRefUsed = ref;
      break;
    }
  }
  if (!baseRefUsed) {
    if (strict) {
      const msg =
        `[migration-collisions] --strict: could not read base ref (tried origin/${baseRef}, ${baseRef}). ` +
        'Strict mode refuses to silently treat every local file as "new" + skip the diff — that ' +
        'pattern masks the very collision-detection bug this gate exists to catch. Ensure the build ' +
        'env fetches enough git history (on Vercel set VERCEL_GIT_FETCH_DEPTH or git-fetch the base ref).';
      errorLog(msg);
      return { ok: false, collisions: [], newFiles: [], strictFailure: msg };
    }
    log(
      `[migration-collisions] could not read base ref (tried origin/${baseRef}, ${baseRef}) — comparing all files.`,
    );
  }
  const baseSet = new Set(baseFiles);
  const newFiles = localFiles.filter((f) => !baseSet.has(f));

  if (newFiles.length === 0) {
    log(
      `[migration-collisions] no new migration files vs ${baseRefUsed || baseRef} — nothing to check.`,
    );
    return { ok: true, collisions: [], newFiles: [] };
  }

  log('[migration-collisions] new migration files on this branch:');
  for (const f of newFiles) log(`  + ${f}`);

  const prefixSources = new Map<string, CollisionEntry[]>();
  const add = (source: string, file: string): void => {
    const prefix = extractPrefix(file);
    if (!prefix) return;
    const arr = prefixSources.get(prefix) ?? [];
    arr.push({ source, file });
    prefixSources.set(prefix, arr);
  };

  for (const f of baseFiles) add(`main(${baseRefUsed || baseRef})`, f);

  const selfHead =
    opts.selfHeadRef ??
    process.env.GITHUB_HEAD_REF ??
    shell('git rev-parse --abbrev-ref HEAD', { allowFail: true }) ??
    null;
  const otherPrs = listFromOpenPRs(shell, opts.repo, folderArg, selfHead || null);
  for (const pr of otherPrs) {
    for (const f of pr.files) add(`PR #${pr.pr} (${pr.head})`, f);
  }

  // Add our new files LAST so the collision message points at them.
  for (const f of newFiles) add(`this branch (${selfHead || 'HEAD'})`, f);

  const collisions: Collision[] = [];
  for (const [prefix, entries] of prefixSources.entries()) {
    const sources = new Set(entries.map((e) => e.source));
    const hasSelf = entries.some((e) => e.source.startsWith('this branch'));
    if (sources.size > 1 && hasSelf) {
      collisions.push({ prefix, entries });
    }
  }

  if (collisions.length === 0) {
    log('[migration-collisions] OK — no prefix collisions.');
    if (otherPrs.length > 0) {
      log(
        `  (compared against ${otherPrs.length} other open PR(s): ${otherPrs.map((p) => `#${p.pr}`).join(', ')})`,
      );
    }
    return { ok: true, collisions: [], newFiles };
  }

  errorLog('\n[migration-collisions] COLLISION DETECTED:');
  for (const c of collisions) {
    errorLog(`\n  prefix "${c.prefix}" appears in:`);
    for (const e of c.entries) {
      errorLog(`    - ${e.source}: ${e.file}`);
    }
  }
  errorLog('\n  Fix: ');
  for (const c of collisions) {
    if (/^\d{4}$/.test(c.prefix)) {
      const allPrefixes = [...prefixSources.keys()].filter((p) => /^\d{4}$/.test(p));
      const maxN = Math.max(...allPrefixes.map((p) => Number(p)));
      const next = String(maxN + 1).padStart(4, '0');
      errorLog(
        `    - rename your "${c.prefix}_*.sql" files to "${next}_*.sql" (and bump idx in meta/_journal.json)`,
      );
    } else if (/^\d{14}$/.test(c.prefix)) {
      errorLog(
        `    - regenerate your timestamp-prefixed migration ("${c.prefix}_*.sql") — same-second clash`,
      );
    } else {
      errorLog(`    - rename your "${c.prefix}_*.sql" files to a unique prefix`);
    }
  }
  return { ok: false, collisions, newFiles };
}
