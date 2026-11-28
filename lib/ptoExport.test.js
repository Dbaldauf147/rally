import { describe, it, expect } from 'vitest';
import { ptoRanges } from './ptoExport.js';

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
