import { describe, it, expect } from 'vitest';
import { periodsBack, textTrends, rankTexts } from './textTrends.js';

const TODAY = '2026-12-30'; // a Wednesday
const people = [{ id: 'a', name: 'Ann' }, { id: 'b', name: 'Bo' }, { id: 'c', name: 'Cy' }];

describe('periodsBack', () => {
  it('gives whole Sunday weeks, this one last', () => {
    const w = periodsBack('week', TODAY);
    expect([w.length, w[11], w[0].start]).toEqual([12, { start: '2026-12-27', end: '2027-01-02', label: 'Week of Dec 27' }, '2026-10-11']);
  });
  it('gives calendar months across a year end, from a 31st too', () => {
    const m = periodsBack('month', '2027-03-31', 4);
    expect(m.map((x) => [x.start, x.end])).toEqual([['2026-12-01', '2026-12-31'], ['2027-01-01', '2027-01-31'], ['2027-02-01', '2027-02-28'], ['2027-03-01', '2027-03-31']]);
  });
});

describe('textTrends', () => {
  const counts = { a: { '2026-12-26': 2, '2026-12-27': 1, '2026-12-30': 4 }, b: { '2026-12-20': 9 }, gone: { '2026-12-30': 50 } };
  it('adds the days up by week, leaving out people no longer listed', () => {
    const t = textTrends(counts, people, 'week', TODAY);
    expect(t.rows.map((r) => [r.name, r.values.slice(-2), r.total])).toEqual([['Ann', [2, 5], 7], ['Bo', [9, 0], 9]]);
    expect([t.max, t.since, t.rows[0].before]).toEqual([9, '2026-12-20', null]);
  });
  it('compares with the stretch before once counting covers it', () => {
    const t = textTrends({ a: { '2026-07-01': 1, '2026-10-10': 3, '2026-12-30': 4 } }, people, 'week', TODAY);
    expect(t.rows[0]).toMatchObject({ total: 4, before: 3 });
  });
  it('ranks by the whole stretch or by one period', () => {
    const { rows } = textTrends(counts, people, 'week', TODAY);
    expect([rankTexts(rows).map((r) => r.id), rankTexts(rows, 11).map((r) => r.id)]).toEqual([['b', 'a'], ['a']]);
  });
  it('is empty without counts', () => {
    expect(textTrends(undefined, people, 'month', TODAY)).toMatchObject({ rows: [], max: 0, since: null });
  });
});
