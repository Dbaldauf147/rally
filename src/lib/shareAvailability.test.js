import { describe, it, expect } from 'vitest';
import { periodRange, dayLine, availabilityMessage } from './shareAvailability';
import { busyDays, suggestDates } from './dateSuggest';

describe('periodRange', () => {
  it('counts weeks in days, today included', () => {
    expect(periodRange('1w', '2026-12-03')).toEqual({ from: '2026-12-03', to: '2026-12-09' });
    expect(periodRange('2w', '2026-12-03')).toEqual({ from: '2026-12-03', to: '2026-12-16' });
  });
  it('counts months by the calendar, across a year end', () => {
    expect(periodRange('1m', '2026-12-03')).toEqual({ from: '2026-12-03', to: '2027-01-02' });
    expect(periodRange('3m', '2026-12-03')).toEqual({ from: '2026-12-03', to: '2027-03-02' });
  });
  it('does not spill past a short month', () => {
    expect(periodRange('1m', '2027-01-31')).toEqual({ from: '2027-01-31', to: '2027-02-27' });
  });
  it('gives nothing for an unknown period or a bad start', () => {
    expect(periodRange('9y', '2026-12-03')).toBeNull();
    expect(periodRange('1w', 'nope')).toBeNull();
  });
});

describe('availabilityMessage', () => {
  it('lists each free day with its weekday', () => {
    expect(availabilityMessage({ dates: ['2026-12-04', '2026-12-05'], from: '2026-12-03', to: '2026-12-09', today: '2026-12-03' }))
      .toBe("I'm free on these days (Thu, Dec 3 – Wed, Dec 9):\nFri, Dec 4\nSat, Dec 5");
  });
  it('writes the year on days in another year', () => {
    expect(dayLine('2027-01-02', '2026')).toBe('Sat, Jan 2, 2027');
    expect(dayLine('2026-12-31', '2026')).toBe('Thu, Dec 31');
  });
  it('says so when nothing is free', () => {
    expect(availabilityMessage({ dates: [], from: '2026-12-03', to: '2026-12-09', today: '2026-12-03' }))
      .toMatch(/no free days/);
  });
});

describe('free days from the Rally calendar', () => {
  const at = (id, y, m, d, extra = {}) => ({ id, title: id, date: new Date(y, m - 1, d, 19), ...extra });
  it('counts every dated event on the calendar, voting ones too, when not settledOnly', () => {
    const events = [
      at('dinner', 2026, 12, 4, { stage: 'finalized' }),
      at('maybe', 2026, 12, 5), // still voting, but on the calendar
      at('off', 2026, 12, 6, { cancelled: true }),
      at('tbd', 2026, 12, 7, { dateTBD: true }),
      at('trip', 2026, 12, 8, { endDate: new Date(2026, 11, 9, 12), stage: 'finalized' }),
    ];
    const range = { from: '2026-12-03', to: '2026-12-09' };
    const busy = busyDays(events, { ...range, settledOnly: false });
    expect([...busy.keys()].sort()).toEqual(['2026-12-04', '2026-12-05', '2026-12-08', '2026-12-09']);
    const { dates } = suggestDates({ ranges: [range], weekdays: [0, 1, 2, 3, 4, 5, 6], busy, today: '2026-12-03', max: 400 });
    expect(dates).toEqual(['2026-12-03', '2026-12-06', '2026-12-07']);
  });
  it('still skips voting events by default, for polls', () => {
    expect(busyDays([at('maybe', 2026, 12, 5)], { from: '2026-12-01', to: '2026-12-31' }).size).toBe(0);
  });
});
