import { describe, it, expect } from 'vitest';
import { expectedAttendance, isWontComeGroup, normalizeDeclineRate, ownGroupRate, defaultGroupRate, groupRate, NO_GROUP } from './weddingAttendance';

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
    expect(expectedAttendance(guests, 20)).toMatchObject({
      total: 14, confirmed: 2, declined: 1, open: 11, rate: 20, guessed: true, notAttending: 3, expected: 11,
    });
  });

  it('counts group E as not coming, unless they have confirmed or E has its own rate', () => {
    const E = "E - Inviting but won't come";
    const e = (status) => ({ status, group: E });
    const guests = [...Array(10)].map(() => g('Pending')).concat([e('Pending'), e(''), e('Confirmed'), e('Not coming')]);
    // 10 open at 20% → 8 come; 2 in E don't; the confirmed E does; 1 said no.
    expect(expectedAttendance(guests, 20)).toMatchObject({ total: 14, expected: 9, notAttending: 5 });
    // With no overall rate E is still taken off.
    expect(expectedAttendance(guests, null)).toMatchObject({ expected: 11, notAttending: 3, guessed: true });
    // E given its own rate: half of its 2 open come.
    expect(expectedAttendance(guests, 20, { groupRates: { [E]: 50 } })).toMatchObject({ expected: 10 });
    // Only the column asked for decides: E in Group 2 is ignored when grouping by Group.
    expect(expectedAttendance([{ status: '', group: 'A', group2: 'E' }], null)).toMatchObject({ expected: 1 });
    expect(expectedAttendance([{ status: '', group: 'A', group2: 'E' }], null, { field: 'group2' })).toMatchObject({ expected: 0 });
  });

  it('gives each group its own rate, falling back to the overall one', () => {
    const of = (group, n, status = '') => [...Array(n)].map(() => ({ group, status }));
    const guests = [...of('A', 10), ...of('A', 2, 'Confirmed'), ...of('B', 10), ...of('C', 4), ...of('', 5), ...of('B', 1, 'Not coming')];
    const out = expectedAttendance(guests, 20, { groupRates: { A: 10, B: '50', [NO_GROUP]: 100, C: null } });
    const row = (k) => { const { total, open, rate, expected } = out.byGroup.get(k); return { total, open, rate, expected }; };
    expect(row('A')).toEqual({ total: 12, open: 10, rate: 10, expected: 11 });
    expect(row('B')).toEqual({ total: 11, open: 10, rate: 50, expected: 5 });
    // C's saved rate was cleared, so it takes the overall 20%: 4 → 3.2 → 3.
    expect(row('C')).toEqual({ total: 4, open: 4, rate: 20, expected: 3 });
    expect(row('')).toEqual({ total: 5, open: 5, rate: 100, expected: 0 });
    // The total is the groups added up.
    expect(out).toMatchObject({ total: 32, expected: 19, notAttending: 13, rate: 20 });
  });

  it('reads a group\'s own rate and its default apart', () => {
    expect(ownGroupRate('A', { A: 0 })).toBe(0);
    expect(ownGroupRate('A', { B: 5 })).toBe(null);
    expect(ownGroupRate('', { [NO_GROUP]: 30 })).toBe(30);
    expect(defaultGroupRate('E - x', 20)).toBe(100);
    expect(defaultGroupRate('A', 20)).toBe(20);
    expect(groupRate('E', 20, { E: 0 })).toBe(0);
    expect(groupRate('A', null, {})).toBe(null);
  });

  it('knows group E by its letter, not by other names starting with E', () => {
    for (const n of ['E', 'e', ' E - Inviting but won’t come', 'E: no', 'E – maybe not']) expect(isWontComeGroup(n)).toBe(true);
    for (const n of ['', undefined, 'Extended family', 'Europe', 'A - Must invite', 'EE']) expect(isWontComeGroup(n)).toBe(false);
  });

  it('with no rate, everyone not declined is expected', () => {
    expect(expectedAttendance([g('Pending'), g('Not coming'), g('Confirmed')], null))
      .toMatchObject({ expected: 2, notAttending: 1, rate: null, guessed: false });
    expect(expectedAttendance(undefined, 20)).toMatchObject({ total: 0, expected: 0 });
  });
});

describe('the on/off switch', () => {
  it('applies no rate at all when off — not even group E — and only Not coming drops out', async () => {
    const guests = [
      { group: 'A - Must invite' }, { group: 'A - Must invite' }, { group: 'A - Must invite', status: 'Not coming' },
      { group: "E - Inviting but won't come" },
    ];
    const on = expectedAttendance(guests, 50);
    expect(on.expected).toBe(1);
    expect(on.guessed).toBe(true);
    const off = expectedAttendance(guests, 50, { on: false });
    expect(off.expected).toBe(3);
    expect(off.guessed).toBe(false);
    expect(off.rate).toBe(null);
    expect(off.byGroup.get("E - Inviting but won't come").expected).toBe(1);
  });
});
