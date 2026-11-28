import { describe, it, expect } from 'vitest';
import { expectedAttendance, isWontComeGroup, normalizeDeclineRate } from './weddingAttendance';

const g = (status) => ({ status });

describe('expected attendance', () => {
  it('reads the rate, clamped, or null when unset', () => {
    expect(normalizeDeclineRate(undefined)).toBe(null);
    expect(normalizeDeclineRate('')).toBe(null);
    expect(normalizeDeclineRate('abc')).toBe(null);
    expect(normalizeDeclineRate(20)).toBe(20);
    expect(normalizeDeclineRate('15%')).toBe(15);
    expect(normalizeDeclineRate(-5)).toBe(0);
    expect(normalizeDeclineRate(140)).toBe(100);
    expect(normalizeDeclineRate(12.345)).toBe(12.3);
  });

  it('applies the rate to guests who have not answered', () => {
    const guests = [...Array(10)].map(() => g('Pending')).concat([g(''), g('Confirmed'), g('Confirmed'), g('Not coming')]);
    // 11 open, 2 confirmed, 1 declined. 20% of 11 = 2.2 → 9 of the open come.
    expect(expectedAttendance(guests, 20)).toEqual({
      total: 14, confirmed: 2, declined: 1, open: 11, wontCome: 0, rate: 20, notAttending: 3, expected: 11,
    });
  });

  it('counts group E as not coming, unless they have confirmed', () => {
    const e = (status, extra = {}) => ({ status, group: "E - Inviting but won't come", ...extra });
    const guests = [...Array(10)].map(() => g('Pending')).concat([
      e('Pending'), e(''), { status: 'Invited', group: 'A - Must invite', group2: 'E' },
      e('Confirmed'), e('Not coming'),
    ]);
    // 10 open at 20% → 8 come; 3 in E don't; the confirmed E does; 1 said no.
    expect(expectedAttendance(guests, 20)).toEqual({
      total: 15, confirmed: 1, declined: 1, open: 10, wontCome: 3, rate: 20, notAttending: 6, expected: 9,
    });
    expect(expectedAttendance(guests, null)).toMatchObject({ expected: 11, notAttending: 4 });
  });

  it('knows group E by its letter, not by other names starting with E', () => {
    for (const n of ['E', 'e', ' E - Inviting but won’t come', 'E: no', 'E – maybe not']) expect(isWontComeGroup(n)).toBe(true);
    for (const n of ['', undefined, 'Extended family', 'Europe', 'A - Must invite', 'EE']) expect(isWontComeGroup(n)).toBe(false);
  });

  it('with no rate, everyone not declined is expected', () => {
    expect(expectedAttendance([g('Pending'), g('Not coming'), g('Confirmed')], null))
      .toMatchObject({ expected: 2, notAttending: 1, rate: null });
    expect(expectedAttendance(undefined, 20)).toMatchObject({ total: 0, expected: 0 });
  });

  it('0% and 100% are the two ends', () => {
    const guests = [g('Pending'), g('Pending'), g('Confirmed')];
    expect(expectedAttendance(guests, 0).expected).toBe(3);
    expect(expectedAttendance(guests, 100).expected).toBe(1);
  });
});
