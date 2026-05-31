import { describe, expect, it } from 'vitest';

import {
  ALREADY_EXISTS_CODES,
  classifyConnectionError,
  isAlreadyExistsError,
} from '../src/errors.js';

describe('classifyConnectionError', () => {
  it('classifies 28P01 as auth_failure (no retry)', () => {
    expect(classifyConnectionError({ code: '28P01' })).toBe('auth_failure');
  });
  it('classifies a "password authentication failed" message as auth_failure', () => {
    expect(
      classifyConnectionError({ message: 'password authentication failed for user' }),
    ).toBe('auth_failure');
  });
  it('classifies ECONNREFUSED / ETIMEDOUT / ENOTFOUND as connection_refused', () => {
    for (const code of ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND']) {
      expect(classifyConnectionError({ code })).toBe('connection_refused');
    }
  });
  it('classifies getaddrinfo / connection refused / timeout messages', () => {
    expect(classifyConnectionError({ message: 'getaddrinfo ENOTFOUND host' })).toBe(
      'connection_refused',
    );
    expect(classifyConnectionError({ message: 'connection refused' })).toBe(
      'connection_refused',
    );
    expect(classifyConnectionError({ message: 'query timeout exceeded' })).toBe(
      'connection_refused',
    );
  });
  it('returns null for a real DDL error (so callers treat it as such)', () => {
    expect(classifyConnectionError({ code: '42P07' })).toBeNull();
    expect(classifyConnectionError({ message: 'relation "x" already exists' })).toBeNull();
    expect(classifyConnectionError(null)).toBeNull();
    expect(classifyConnectionError(undefined)).toBeNull();
  });
});

describe('ALREADY_EXISTS_CODES', () => {
  it('is EXACTLY the 5-code set {42P07,42701,42710,42P06,42P10}', () => {
    expect([...ALREADY_EXISTS_CODES].sort()).toEqual(
      ['42701', '42710', '42P06', '42P07', '42P10'].sort(),
    );
    expect(ALREADY_EXISTS_CODES.size).toBe(5);
  });
  it('does NOT contain 42723 (the corrected-assumption guard)', () => {
    expect(ALREADY_EXISTS_CODES.has('42723')).toBe(false);
  });
});

describe('isAlreadyExistsError', () => {
  it('is true for each member code, false otherwise', () => {
    expect(isAlreadyExistsError({ code: '42P07' })).toBe(true);
    expect(isAlreadyExistsError({ code: '42P10' })).toBe(true);
    expect(isAlreadyExistsError({ code: '23505' })).toBe(false);
    expect(isAlreadyExistsError({})).toBe(false);
    expect(isAlreadyExistsError(null)).toBe(false);
  });
});
