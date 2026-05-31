// Golden corpus for the runnability rewriter — ported from primopicks's
// shared-test-rewriters.test.ts (13795B) and oesolutions's variant (8194B).
//
// The config factory must reproduce each repo's behavior byte-for-byte:
//   • PP/OES mode  = rewriteForRunnability({neutralizeCron,guardVault,stripCronVaultDoBlocks})
//                    → strips CONCURRENTLY AND comments cron/vault/do-blocks,
//                      WITHOUT re-homing public.→<schema>.
//   • makeros mode = rewriteForRunnability()  (defaults) → strips CONCURRENTLY ONLY.

import { describe, expect, it } from 'vitest';

import {
  rewriteForRunnability,
  stripIndexConcurrently,
  commentOutCronLines,
  commentOutVaultLines,
  commentOutCronOrVaultDoBlocks,
} from '../src/rewriters/runnability.js';

// The full PP/OES runnability rewriter (all layers on).
const ppRunnability = rewriteForRunnability({
  neutralizeCron: true,
  guardVault: true,
  stripCronVaultDoBlocks: true,
});
// The makeros runnability rewriter (defaults = strip CONCURRENTLY only).
const makerosRunnability = rewriteForRunnability();

describe('stripIndexConcurrently', () => {
  it('downgrades CREATE INDEX CONCURRENTLY', () => {
    expect(stripIndexConcurrently('create index concurrently idx_x on t(a)')).toBe(
      'create index idx_x on t(a)',
    );
  });
  it('is case-insensitive', () => {
    expect(stripIndexConcurrently('CREATE INDEX CONCURRENTLY idx_y on t(a)')).toBe(
      'create index idx_y on t(a)',
    );
  });
});

describe('commentOutCronLines', () => {
  it('comments out create extension pg_cron', () => {
    expect(commentOutCronLines('create extension if not exists pg_cron;')).toBe(
      '-- [shared-test-skip] create extension if not exists pg_cron;',
    );
  });
  it('comments out create extension pg_net', () => {
    expect(commentOutCronLines('create extension if not exists pg_net;')).toBe(
      '-- [shared-test-skip] create extension if not exists pg_net;',
    );
  });
  it('comments out a multi-line cron.schedule block including a $$ body', () => {
    const sql = [
      'select cron.schedule(',
      "  'job_name',",
      "  '* * * * *',",
      '  $$',
      '  select 1;',
      '  $$',
      ');',
    ].join('\n');
    for (const line of commentOutCronLines(sql).split('\n')) {
      expect(line.startsWith('-- [shared-test-skip] ')).toBe(true);
    }
  });
  it('does not eat statements after the cron block', () => {
    const sql = [
      "select cron.schedule('a', '* * * * *', $$select 1;$$);",
      "select 'next statement';",
    ].join('\n');
    const out = commentOutCronLines(sql);
    expect(out).toContain('-- [shared-test-skip] select cron.schedule');
    expect(out).toContain("select 'next statement';");
    expect(out).not.toContain("-- [shared-test-skip] select 'next statement'");
  });
  it('handles tagged dollar-quoted bodies (a bare $$ inside $body$ is not the close tag)', () => {
    const sql = [
      'select cron.schedule(',
      "  'job_name',",
      "  '* * * * *',",
      '  $body$',
      "  select format('$$ this would confuse a naive scanner $$');",
      '  $body$',
      ');',
      "select 'after the cron block';",
    ].join('\n');
    const out = commentOutCronLines(sql);
    expect(out).toContain('-- [shared-test-skip] select cron.schedule(');
    expect(out).toContain('-- [shared-test-skip] );');
    expect(out).toContain("select 'after the cron block';");
    expect(out).not.toContain("-- [shared-test-skip] select 'after the cron block'");
  });
});

describe('commentOutVaultLines', () => {
  it('comments out a vault.create_secret call', () => {
    const sql = "select vault.create_secret('https://x', 'k', 'note');";
    expect(commentOutVaultLines(sql)).toBe('-- [shared-test-skip] ' + sql);
  });
  it('comments out a multi-line vault.create_secret call (OES corpus)', () => {
    const sql = [
      'select vault.create_secret(',
      "  'https://x',",
      "  'k',",
      "  'note'",
      ');',
      "select 'after vault';",
    ].join('\n');
    const out = commentOutVaultLines(sql);
    expect(out).toContain('-- [shared-test-skip] select vault.create_secret(');
    expect(out).toContain('-- [shared-test-skip] );');
    expect(out).toContain("select 'after vault';");
    expect(out).not.toContain("-- [shared-test-skip] select 'after vault'");
  });
});

describe('commentOutCronOrVaultDoBlocks', () => {
  it('comments out a do block that selects from cron.job', () => {
    const sql = [
      'do $$ begin',
      "  if not exists (select 1 from cron.job where jobname='x') then",
      "    raise exception 'missing';",
      '  end if;',
      'end $$;',
    ].join('\n');
    for (const line of commentOutCronOrVaultDoBlocks(sql).split('\n')) {
      expect(line.startsWith('-- [shared-test-skip] ')).toBe(true);
    }
  });
  it('comments out a do block referencing vault.decrypted_secrets', () => {
    const sql = [
      'do $$ begin',
      "  if not exists (select 1 from vault.decrypted_secrets where name='x') then",
      "    raise exception 'missing';",
      '  end if;',
      'end $$;',
    ].join('\n');
    expect(
      commentOutCronOrVaultDoBlocks(sql)
        .split('\n')
        .every((l) => l.startsWith('-- [shared-test-skip] ')),
    ).toBe(true);
  });
  it('comments out a do block referencing net.http_post', () => {
    const sql = [
      'do $$ begin',
      "  perform net.http_post(url := 'https://x', body := '{}'::jsonb);",
      'end $$;',
    ].join('\n');
    expect(
      commentOutCronOrVaultDoBlocks(sql)
        .split('\n')
        .every((l) => l.startsWith('-- [shared-test-skip] ')),
    ).toBe(true);
  });
  it('handles tagged do-blocks (do $verify$ ... end $verify$)', () => {
    const sql = [
      'do $verify$ begin',
      "  if not exists (select 1 from cron.job where jobname='x') then",
      "    raise exception 'missing';",
      '  end if;',
      'end $verify$;',
    ].join('\n');
    for (const line of commentOutCronOrVaultDoBlocks(sql).split('\n')) {
      expect(line.startsWith('-- [shared-test-skip] ')).toBe(true);
    }
  });
  it('leaves an unrelated do block alone', () => {
    const sql = ['do $$ begin', '  perform 1;', 'end $$;'].join('\n');
    expect(commentOutCronOrVaultDoBlocks(sql)).toBe(sql);
  });
});

// ── PP/OES MODE: strips CONCURRENTLY AND comments cron/vault ──────────
describe('rewriteForRunnability (PP/OES mode — all layers)', () => {
  const sql = [
    'create extension if not exists pg_cron;',
    'set search_path = public;',
    'create index concurrently idx on public.foo(a);',
    "select vault.create_secret('u', 'n', 'd');",
    'select * from public.bar;',
  ].join('\n');

  it('strips CONCURRENTLY and comments cron/vault', () => {
    const out = ppRunnability(sql);
    expect(out).toContain('-- [shared-test-skip] create extension if not exists pg_cron;');
    expect(out).toContain('create index idx on public.foo(a);');
    expect(out).toContain('-- [shared-test-skip] select vault.create_secret');
  });
  it('does NOT re-home public.→<schema>. (PROD-shaped schema kept)', () => {
    const out = ppRunnability(sql);
    expect(out).toContain('select * from public.bar;');
    expect(out).not.toContain('primopicks.');
  });
  it('does NOT rewrite search_path (no namespace prepend)', () => {
    const out = ppRunnability(sql);
    expect(out).toContain('set search_path = public;');
    expect(out).not.toContain('primopicks, public');
  });
});

// ── makeros MODE: strips CONCURRENTLY ONLY ───────────────────────────
describe('rewriteForRunnability (makeros mode — defaults)', () => {
  it('equals stripIndexConcurrently alone (byte-for-byte)', () => {
    const corpus = [
      'create extension if not exists pg_cron;',
      'create index concurrently idx on public.foo(a);',
      "select vault.create_secret('u', 'n', 'd');",
      'do $$ begin perform 1; end $$;',
      'select * from public.bar;',
    ].join('\n');
    expect(makerosRunnability(corpus)).toBe(stripIndexConcurrently(corpus));
  });
  it('strips CONCURRENTLY but leaves cron/vault UNTOUCHED', () => {
    const sql = [
      'create extension if not exists pg_cron;',
      'create index concurrently idx on t(a);',
      "select vault.create_secret('u', 'n', 'd');",
    ].join('\n');
    const out = makerosRunnability(sql);
    expect(out).toContain('create index idx on t(a);');
    // makeros has no cron/vault in its corpus, so its rewriter must NOT comment them.
    expect(out).toContain('create extension if not exists pg_cron;');
    expect(out).toContain("select vault.create_secret('u', 'n', 'd');");
    expect(out).not.toContain('-- [shared-test-skip]');
  });
});

// ── option granularity: each toggle is independent ────────────────────
describe('RunnabilityOptions granularity', () => {
  it('neutralizeCron without guardVault comments cron but not vault', () => {
    const rw = rewriteForRunnability({ neutralizeCron: true });
    const sql = [
      'create extension if not exists pg_cron;',
      "select vault.create_secret('u', 'n', 'd');",
    ].join('\n');
    const out = rw(sql);
    expect(out).toContain('-- [shared-test-skip] create extension if not exists pg_cron;');
    expect(out).toContain("select vault.create_secret('u', 'n', 'd');");
  });
  it('stripConcurrently:false leaves CONCURRENTLY in place', () => {
    const rw = rewriteForRunnability({ stripConcurrently: false });
    expect(rw('create index concurrently idx on t(a);')).toContain(
      'create index concurrently',
    );
  });
});
