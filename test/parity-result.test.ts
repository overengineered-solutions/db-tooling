import { describe, expect, it } from 'vitest';

import {
  PARITY_RESULT_OPEN,
  PARITY_RESULT_CLOSE,
  emitParityResult,
  parseParityResult,
  getFlagValue,
} from '../src/parity-result.js';

describe('emitParityResult / parseParityResult round-trip', () => {
  it('emits the exact load-bearing fences + a tool-keyed JSON line', () => {
    const lines: string[] = [];
    emitParityResult({ tool: 'apply-migrations', ok: true, applied: ['a'] }, (l) =>
      lines.push(l),
    );
    expect(lines[0]).toBe('##PARITY_RESULT##');
    expect(lines[2]).toBe('##/PARITY_RESULT##');
    expect(PARITY_RESULT_OPEN).toBe('##PARITY_RESULT##');
    expect(PARITY_RESULT_CLOSE).toBe('##/PARITY_RESULT##');
    const payload = JSON.parse(lines[1]!) as { tool: string; ok: boolean };
    expect(payload.tool).toBe('apply-migrations');
    expect(payload.ok).toBe(true);
  });

  it('parses its own emitted output back out of mixed stdout', () => {
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    log('apply-migrations: read 3 migration file(s).');
    emitParityResult({ tool: 'apply-migrations-ephemeral', ok: false, pending: 2 }, log);
    const stdout = lines.join('\n');
    const parsed = parseParityResult(stdout);
    expect(parsed).not.toBeNull();
    expect(parsed!.tool).toBe('apply-migrations-ephemeral');
    expect(parsed!.ok).toBe(false);
    expect(parsed!.pending).toBe(2);
  });

  it('returns null when no fence is present or the JSON is malformed', () => {
    expect(parseParityResult('no fence here')).toBeNull();
    expect(
      parseParityResult('##PARITY_RESULT##\nnot json\n##/PARITY_RESULT##'),
    ).toBeNull();
    // missing `tool` => not a valid parity result
    expect(
      parseParityResult('##PARITY_RESULT##\n{"ok":true}\n##/PARITY_RESULT##'),
    ).toBeNull();
  });

  it('takes the LAST fence when several are present', () => {
    const stdout = [
      '##PARITY_RESULT##',
      '{"tool":"first"}',
      '##/PARITY_RESULT##',
      '##PARITY_RESULT##',
      '{"tool":"second"}',
      '##/PARITY_RESULT##',
    ].join('\n');
    expect(parseParityResult(stdout)!.tool).toBe('second');
  });
});

describe('getFlagValue', () => {
  it('reads --name=value', () => {
    expect(getFlagValue(['--target=prod', '--strict'], 'target')).toBe('prod');
  });
  it('returns null when absent', () => {
    expect(getFlagValue(['--strict'], 'target')).toBeNull();
  });
  it('returns the empty string for --name= (present but empty)', () => {
    expect(getFlagValue(['--target='], 'target')).toBe('');
  });
});
