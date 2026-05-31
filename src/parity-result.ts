// The ##PARITY_RESULT## stdout fence + the shared CLI flag helper.
//
// The fence strings are LOAD-BEARING: the OES audit-automation greps stdout
// for these exact markers and parses the single JSON line between them. Do
// not change the markers without updating that parser.

import type { ParityResultPayload } from './types.js';

export type { ParityResultPayload } from './types.js';

export const PARITY_RESULT_OPEN = '##PARITY_RESULT##';
export const PARITY_RESULT_CLOSE = '##/PARITY_RESULT##';

/**
 * Print the open fence, one JSON line (always including `tool`), and the
 * close fence. Mirrors the sibling `emitParityResult` byte-for-byte: three
 * `console.log` calls. A custom `log` sink can be passed for tests.
 */
export function emitParityResult(
  payload: ParityResultPayload,
  log: (line: string) => void = console.log,
): void {
  log(PARITY_RESULT_OPEN);
  log(JSON.stringify(payload));
  log(PARITY_RESULT_CLOSE);
}

/**
 * Parse the LAST ##PARITY_RESULT## block out of a captured stdout string.
 * Returns null when no well-formed block is present. (Last-wins so a script
 * that prints progress lines before its final fence parses correctly.)
 */
export function parseParityResult(stdout: string): ParityResultPayload | null {
  const open = stdout.lastIndexOf(PARITY_RESULT_OPEN);
  if (open === -1) return null;
  const afterOpen = open + PARITY_RESULT_OPEN.length;
  const close = stdout.indexOf(PARITY_RESULT_CLOSE, afterOpen);
  if (close === -1) return null;
  const body = stdout.slice(afterOpen, close).trim();
  try {
    const parsed = JSON.parse(body) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as { tool?: unknown }).tool === 'string'
    ) {
      return parsed as ParityResultPayload;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * `--name=value` flag reader, shared verbatim across the sibling scripts.
 * Returns the first matching flag's value, or null.
 */
export function getFlagValue(argv: string[], name: string): string | null {
  const prefix = `--${name}=`;
  const hit = argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}
