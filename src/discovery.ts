// Migration discovery primitives.
//
//   • filenameStrategy — supabase: `<14-digit-version>_<name>.sql`, sorted by
//     version (lexical). The version is the canonical ledger key.
//   • journalStrategy — drizzle: `meta/_journal.json` entries, sorted by idx,
//     keyed by SHA256 of the RAW committed bytes (what drizzle-kit records).
//
// Both return `MigrationFile[]` so the runner/checker stay dialect-agnostic.

import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

import type { DiscoveryStrategy, MigrationFile } from './types.js';

export type { DiscoveryStrategy, MigrationFile } from './types.js';

// ── supabase: filename-timestamp discovery ───────────────────────────

/** Parse `<14-digit-version>_<name>.sql`; throws on a non-matching filename. */
export function parseMigrationName(file: string): {
  version: string;
  name: string;
} {
  const m = /^(\d{14})_(.+)\.sql$/.exec(file);
  if (!m) {
    throw new Error(
      `migration filename does not match <14-digit-version>_<name>.sql: ${file}`,
    );
  }
  return { version: m[1]!, name: m[2]! };
}

/** Read `dir/*.sql`, parse the version+name, sort by version (lexical). */
export async function filenameDiscovery(dir: string): Promise<MigrationFile[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql'));
  const out: MigrationFile[] = [];
  for (const f of files) {
    const { version, name } = parseMigrationName(f);
    const path = resolve(dir, f);
    const rawSql = await readFile(path, 'utf8');
    out.push({ id: version, path, rawSql, version, name });
  }
  out.sort((a, b) => a.version!.localeCompare(b.version!));
  return out;
}

export function filenameStrategy(opts: {
  migrationsDir: string;
}): DiscoveryStrategy {
  return { list: () => filenameDiscovery(opts.migrationsDir) };
}

// ── drizzle: journal-order discovery ──────────────────────────────────

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

interface Journal {
  version: string;
  dialect: string;
  entries: JournalEntry[];
}

/**
 * Read `meta/_journal.json`, sort by idx, and load each migration's RAW bytes
 * + SHA256 + journal `when`. The hash is over the COMMITTED file content (NOT
 * any rewritten SQL) so it matches what drizzle-kit records. The check side
 * hashes the same raw files, so apply + check agree by construction.
 */
export async function journalDiscovery(
  dir: string,
  journalPath: string,
): Promise<MigrationFile[]> {
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as Journal;
  const sorted = journal.entries.slice().sort((a, b) => a.idx - b.idx);
  const out: MigrationFile[] = [];
  for (const e of sorted) {
    const path = join(dir, `${e.tag}.sql`);
    const rawSql = await readFile(path, 'utf8');
    const hash = createHash('sha256').update(rawSql).digest('hex');
    out.push({
      id: e.tag,
      path,
      rawSql,
      tag: e.tag,
      idx: e.idx,
      when: e.when,
      // `version` carries the sha256 so a hash-keyed ledger can read it
      // uniformly; `name` carries the human tag.
      version: hash,
      name: e.tag,
    });
  }
  return out;
}

export function journalStrategy(opts: {
  migrationsDir: string;
  journalPath?: string;
}): DiscoveryStrategy {
  const journalPath =
    opts.journalPath ?? join(opts.migrationsDir, 'meta', '_journal.json');
  return { list: () => journalDiscovery(opts.migrationsDir, journalPath) };
}

/** SHA256 hex of a migration's raw committed bytes (drizzle ledger key). */
export function sha256Raw(m: MigrationFile): string {
  return createHash('sha256').update(m.rawSql).digest('hex');
}
