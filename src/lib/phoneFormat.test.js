import { describe, it, expect } from 'vitest';
import { COUNTRIES, formatNational, joinPhone, splitPhone } from './phoneFormat';
import { cleanNumber } from './textDraft';

const saved = (raw) => { const { code, text } = splitPhone(raw); return joinPhone(code, text); };

describe('splitPhone', () => {
  it('reads US numbers however they were typed', () => {
    for (const raw of ['9175550142', '917.555.0142', '(917) 555-0142', '1-917-555-0142', '+1 917 555 0142']) {
      expect(splitPhone(raw)).toEqual({ code: '1', text: '(917) 555-0142' });
    }
    expect(splitPhone('555-0100')).toEqual({ code: '1', text: '555-0100' });
    expect(splitPhone('')).toEqual({ code: '1', text: '' });
  });
  it('reads other countries, dropping the 0 only dialled at home', () => {
    expect(splitPhone('+447911123456')).toEqual({ code: '44', text: '7911 123456' });
    expect(splitPhone('+44 (0)7911 123456')).toEqual({ code: '44', text: '7911 123456' });
    expect(splitPhone('+821012345678')).toEqual({ code: '82', text: '10 1234 5678' });
    expect(splitPhone('+390612345678').text).toBe('061 234 5678');
  });
  it('leaves alone what it can’t read', () => {
    for (const raw of ['(917) 555-0142 x12', '+999 123', '447911123456', '+', '12345']) {
      expect(splitPhone(raw)).toEqual({ code: '', text: raw });
      expect(saved(raw)).toBe(raw);
    }
  });
});

describe('formatNational', () => {
  it('formats as it is typed, never ending in punctuation', () => {
    expect(['9', '917', '9175', '917555', '9175550', '9175550142'].map((d) => formatNational('1', d)))
      .toEqual(['9', '917', '(917) 5', '(917) 555', '(917) 555-0', '(917) 555-0142']);
    for (const { code } of COUNTRIES) for (let n = 1; n < 14; n++) expect(formatNational(code, '2'.repeat(n))).toMatch(/\d$/);
  });
  it('never loses a digit', () => {
    for (const { code } of COUNTRIES) for (let n = 0; n < 14; n++) {
      expect(formatNational(code, '2'.repeat(n)).replace(/\D/g, '')).toBe('2'.repeat(n));
    }
  });
});

describe('what gets saved', () => {
  it('dials the same number', () => {
    expect(saved('917.555.0142')).toBe('(917) 555-0142');
    expect(cleanNumber(saved('+1 917 555 0142'))).toBe('+19175550142');
    expect(cleanNumber(saved('+447911123456'))).toBe('+447911123456');
  });
  it('is empty with only a country picked', () => { expect(joinPhone('44', '')).toBe(''); });
});

it('has no country code that starts with another', () => {
  for (const a of COUNTRIES) for (const b of COUNTRIES) if (a !== b) expect(b.code.startsWith(a.code)).toBe(false);
});
