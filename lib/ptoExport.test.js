import { describe, it, expect } from 'vitest';
import { ptoRanges, ptoYear } from './ptoExport.js';

const e = (start, end = start, extra = {}) => ({ id: start, start, end, days: 1, label: 'PTO', ...extra });

describe('ptoRanges', () => {
  it('joins the per-weekday import rows across a weekend', () => {
    // Thu 3 – Fri 4, Mon 7 Dec 2026
    const r = ptoRanges({ entries: [e('2026-12-07'), e('2026-12-03'), e('2026-12-04')] });
    expect(r).toEqual([{ id: 'rally_2026-12-03_2026-12-07', start: '2026-12-03', end: '2026-12-07', label: 'PTO' }]);
  });

  it('keeps separate trips separate', () => {
    const r = ptoRanges({ entries: [e('2026-12-01'), e('2026-12-03')] });
    expect(r.map((x) => x.start)).toEqual(['2026-12-01', '2026-12-03']);
  });

  it('prefers the Rally name and fixes reversed dates', () => {
    const r = ptoRanges({ entries: [e('2026-12-10', '2026-12-08', { days: 3, rallyName: 'Ski trip' })] });
    expect(r[0]).toMatchObject({ start: '2026-12-08', end: '2026-12-10', label: 'Ski trip' });
  });

  it('drops half days, junk rows and anything ending before `from`', () => {
    const r = ptoRanges({
      entries: [e('2026-12-02', '2026-12-02', { days: 0.5 }), { start: 'soon' }, null, e('2026-10-01'), e('2026-12-15')],
    }, '2026-11-01');
    expect(r.map((x) => x.start)).toEqual(['2026-12-15']);
  });

  it('is empty without PTO data', () => {
    expect(ptoRanges(undefined)).toEqual([]);
    expect(ptoRanges({})).toEqual([]);
  });
});

describe('ptoYear', () => {
  const pto = {
    years: [{ year: 2026, total: 20, eoyBackup: 5, start: '2026-01-01', end: '2026-12-31' }],
    entries: [e('2026-03-02', '2026-03-06', { days: 5 }), e('2026-05-01', '2026-05-01', { days: 0.5 }), e('2026-08-03'), e('2025-12-31'), e('2027-01-04')],
  };

  it('gives the year\'s totals, half days included', () => {
    expect(ptoYear(pto, '2026-07-02')).toEqual({ year: 2026, total: 20, taken: 5.5, scheduled: 1, left: 13.5, backup: 5, onPace: 10 });
  });

  it('is null without an allowance for that year', () => {
    expect(ptoYear(pto, '2027-01-04')).toBeNull();
    expect(ptoYear(undefined, '2026-07-02')).toBeNull();
  });

  it('copes with a year whose dates were cleared', () => {
    expect(ptoYear({ years: [{ year: 2026, total: 20, start: '', end: '' }] }, '2026-07-02').onPace).toBe(10);
  });
});
