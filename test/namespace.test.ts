// Namespace rewriter — ported from primopicks's rewritePublicRefs/
// rewriteSearchPath tests, plus the oesolutions identity-when-public invariant.

import { describe, expect, it } from 'vitest';

import {
  rewriteNamespace,
  rewritePublicRefs,
  rewriteSearchPath,
} from '../src/rewriters/namespace.js';

describe('rewritePublicRefs (schema = primopicks)', () => {
  const re = (s: string) => rewritePublicRefs(s, 'primopicks');
  it('replaces public.<thing> with <schema>.<thing>', () => {
    expect(re('select * from public.foo')).toBe('select * from primopicks.foo');
  });
  it('does not touch the word "public" without a dot', () => {
    expect(re('-- public read policy')).toBe('-- public read policy');
  });
  it("rewrites introspection table_schema = 'public'", () => {
    expect(
      re("select * from information_schema.columns where table_schema = 'public'"),
    ).toBe(
      "select * from information_schema.columns where table_schema = 'primopicks'",
    );
  });
  it("rewrites nspname = 'public' (pg_namespace lookups)", () => {
    expect(re("where nspname = 'public'")).toBe("where nspname = 'primopicks'");
  });
  it("rewrites schemaname = 'public' (pg_policies / pg_indexes)", () => {
    expect(re("select * from pg_policies where schemaname = 'public'")).toBe(
      "select * from pg_policies where schemaname = 'primopicks'",
    );
  });
  it("rewrites 'public'::regnamespace casts (pg_proc lookups)", () => {
    expect(
      re("select proname from pg_proc where pronamespace = 'public'::regnamespace"),
    ).toBe(
      "select proname from pg_proc where pronamespace = 'primopicks'::regnamespace",
    );
  });
  it('leaves unrelated quoted public string literals alone', () => {
    expect(re("insert into log values ('public');")).toBe(
      "insert into log values ('public');",
    );
  });
  it('leaves public.foo refs inside line comments alone', () => {
    expect(re('-- See public.foo for context\nselect * from public.foo;')).toBe(
      '-- See public.foo for context\nselect * from primopicks.foo;',
    );
  });
  it('leaves public.foo refs inside block comments alone', () => {
    expect(re('/* public.foo is canonical on PROD */ select * from public.foo;')).toBe(
      '/* public.foo is canonical on PROD */ select * from primopicks.foo;',
    );
  });
  it('leaves public.foo refs inside string literals alone', () => {
    expect(
      re("insert into log values ('public.foo was migrated'); select * from public.foo;"),
    ).toBe(
      "insert into log values ('public.foo was migrated'); select * from primopicks.foo;",
    );
  });
  it('leaves public.foo refs inside tagged dollar-quoted bodies alone', () => {
    expect(
      re('select format($fmt$ public.foo is the source $fmt$); alter table public.bar add column x int;'),
    ).toBe(
      'select format($fmt$ public.foo is the source $fmt$); alter table primopicks.bar add column x int;',
    );
  });
});

describe('rewriteSearchPath (schema = primopicks)', () => {
  const re = (s: string) => rewriteSearchPath(s, 'primopicks');
  it('rewrites bare set search_path = public', () => {
    expect(re('set search_path = public;')).toBe(
      'set search_path = primopicks, public, extensions, auth, vault;',
    );
  });
  it('only matches the bare "= public" form, not "to public"', () => {
    expect(re('set local search_path to public, extensions')).toBe(
      'set local search_path to public, extensions',
    );
  });
  it('prepends to an explicit multi-schema path', () => {
    expect(re('set search_path = public, extensions;')).toBe(
      'set search_path = primopicks, public, extensions;',
    );
  });
  it('handles the public, auth form', () => {
    expect(
      re('create function f() returns boolean set search_path = public, auth as $$ select 1 $$;'),
    ).toContain('set search_path = primopicks, public, auth as');
  });
});

describe('rewriteNamespace factory', () => {
  it('re-homes public.→<schema>. and rewrites search_path (schema = primopicks)', () => {
    const rw = rewriteNamespace({ schema: 'primopicks' });
    const sql = [
      'set search_path = public;',
      'create index concurrently idx on public.foo(a);',
      'select * from public.bar;',
    ].join('\n');
    const out = rw(sql);
    expect(out).toContain('select * from primopicks.bar;');
    expect(out).toContain('set search_path = primopicks, public, extensions, auth, vault;');
  });
  it('does NOT strip CONCURRENTLY (that is the runnability layer)', () => {
    const rw = rewriteNamespace({ schema: 'primopicks' });
    expect(rw('create index concurrently idx on public.foo(a);')).toContain(
      'create index concurrently',
    );
  });

  // ── OES identity-when-public invariant ──────────────────────────────
  it('is an IDENTITY when schema === "public" (OES case)', () => {
    const rw = rewriteNamespace({ schema: 'public' });
    const sql = [
      'set search_path = public;',
      'create index concurrently idx on public.foo(a);',
      'select * from public.bar;',
      "insert into log values ('public.thing');",
      "select proname from pg_proc where pronamespace = 'public'::regnamespace;",
    ].join('\n');
    expect(rw(sql)).toBe(sql);
  });
});
