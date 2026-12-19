import { describe, it, expect } from 'vitest';
import { buildPlansGrid, plansWindow, googleByDay, rallyByDay, holidayMap, toDateStr } from './plansGrid.js';
import { cleanPlansSettings } from '../api/plans-settings.js';

// Saturday 19 Dec 2026: the window is Mon 14 Dec – Sun 3 Jan.
const today = new Date(2026, 11, 19, 9, 0);
const { start, end } = plansWindow(today);

describe('plansWindow', () => {
  it('starts on the Monday of this week and runs three weeks', () => {
    expect(toDateStr(start)).toBe('2026-12-14');
    expect(toDateStr(end)).toBe('2027-01-03');
    expect(toDateStr(plansWindow(new Date(2026, 11, 14)).start)).toBe('2026-12-14');
    expect(toDateStr(plansWindow(new Date(2026, 11, 20)).start)).toBe('2026-12-14');
  });
});

describe('googleByDay', () => {
  it('spreads all-day events over their days, times the rest, and dedupes across calendars', () => {
    const map = googleByDay([
      { color: '#f00', events: [
        { title: 'MRI', start: '2026-12-22T14:30:00', end: '2026-12-22T15:30:00' },
        { title: 'Joanne PTO', start: '2026-12-14', end: '2026-12-19', allDay: true },
        { title: 'Old', start: '2026-11-01', end: '2026-11-02', allDay: true },
      ] },
      { color: '#00f', events: [
        { title: 'mri ', start: '2026-12-22T14:30:00', end: '2026-12-22T15:30:00' },
        { title: 'Breakfast', start: '2026-12-22T08:05:00' },
        { title: 'Christmas Eve', start: '2026-12-22', end: '2026-12-23', allDay: true },
      ] },
    ], start, end);
    expect(Object.keys(map).filter((d) => map[d].some((e) => e.title === 'Joanne PTO'))).toEqual(
      ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'],
    );
    expect(map['2026-12-22']).toEqual([
      { title: 'Christmas Eve', time: '', color: '#00f' },
      { title: 'Breakfast', time: '8:05 AM', color: '#00f' },
      { title: 'MRI', time: '2:30 PM', color: '#f00' },
    ]);
    expect(map['2026-11-01']).toBeUndefined();
  });
});

describe('rallyByDay', () => {
  it('keeps finalized, dated, live events across the days they cover', () => {
    const map = rallyByDay([
      { id: 'a', title: 'Ski trip', stage: 'finalized', date: new Date(2026, 11, 30), endDate: new Date(2027, 0, 1) },
      { id: 'b', title: 'Draft', stage: 'polling', date: new Date(2026, 11, 20) },
      { id: 'c', title: 'Off', stage: 'finalized', cancelled: true, date: new Date(2026, 11, 20) },
      { id: 'd', title: 'TBD', stage: 'finalized', dateTBD: true, date: new Date(2026, 11, 20) },
      { id: 'e', title: 'Secret Santa', stage: 'finalized', date: { toDate: () => new Date(2026, 11, 25, 12) } },
    ], start, end);
    expect(map['2026-12-30']).toEqual([{ title: 'Ski trip', repeating: false }]);
    expect(map['2027-01-01']).toEqual([{ title: 'Ski trip', repeating: false }]);
    expect(map['2026-12-20']).toBeUndefined();
    expect(map['2026-12-25']).toEqual([{ title: 'Secret Santa', repeating: false }]);
  });
});

describe('holidayMap', () => {
  it('uses the built-in list when none is saved, across a year boundary', () => {
    const map = holidayMap(undefined, start, end);
    expect(map['2026-12-24']).toEqual(['Christmas Eve']);
    expect(map['2026-12-31']).toEqual(["New Year's Eve"]);
    expect(map['2027-01-01']).toEqual(["New Year's Day"]);
  });
  it('follows the saved list, drawing only the ones ticked for the calendar', () => {
    const map = holidayMap([
      { id: 'x', name: 'Festivus', calendar: true, rule: { kind: 'date', months: [12], day: 23 } },
      { id: 'y', name: 'Hidden', calendar: false, rule: { kind: 'date', months: [12], day: 22 } },
    ], start, end);
    expect(map['2026-12-23']).toEqual(['Festivus']);
    expect(map['2026-12-22']).toBeUndefined();
    expect(map['2026-12-25']).toBeUndefined();
  });
});

describe('buildPlansGrid', () => {
  it('lays out three labelled weeks of Monday–Sunday with each kind of line', () => {
    const grid = buildPlansGrid({
      today,
      google: { '2026-12-15': [{ title: 'Girls dinner', time: '7:30 PM', color: '#a0f' }] },
      rally: { '2026-12-25': [{ title: 'Secret Santa', repeating: false }] },
      votingEvents: [{ date: '2026-12-21', label: 'Runoff', type: 'local' }, { date: 'bad', label: 'x' }],
      holidays: { '2026-12-25': ['Christmas Day'] },
      weather: {
        '2026-12-14': { code: 61, precip: 100, icon: '🌧️', label: 'Rain' },
        '2026-12-16': { code: 61, precip: 10, icon: '🌧️', label: 'Rain' },
        '2026-12-17': { code: 0, precip: 0, icon: '☀️', label: 'Clear' },
      },
    });
    expect(grid.weeks.map((w) => w.label)).toEqual(['This week', 'Next week', 'Week after next']);
    expect(grid.weeks.every((w) => w.days.length === 7)).toBe(true);
    const [w1, w2] = grid.weeks;
    expect(w1.days[0]).toMatchObject({ date: '2026-12-14', weekday: 'Monday', label: 'Dec 14', weather: { icon: '🌧️', precip: 100 } });
    expect(w1.days[2].weather).toBeNull();
    expect(w1.days[3].weather).toBeNull();
    expect(w1.days[5]).toMatchObject({ weekday: 'Saturday', today: true });
    expect(w1.days[1].events).toEqual([{ title: 'Girls dinner', time: '7:30 PM', color: '#a0f' }]);
    expect(w2.days[0].voting).toEqual([{ label: 'Runoff', icon: '🏛️', color: '#16a34a' }]);
    expect(w2.days[4]).toMatchObject({ holidays: ['Christmas Day'], rally: [{ title: 'Secret Santa', repeating: false }] });
    expect(grid.weeks[2].days[6].date).toBe('2027-01-03');
  });
});

describe('cleanPlansSettings', () => {
  it('keeps calendar ids, a token when one is sent, and tidied holidays', () => {
    const out = cleanPlansSettings({ refreshToken: ' r1 ', selectedIds: ['a', 'a', 3, '', 'b'], holidays: [{ name: 'X', calendar: true }] });
    expect(out.refreshToken).toBe('r1');
    expect(out.selectedIds).toEqual(['a', 'b']);
    expect(out.holidays[0]).toMatchObject({ name: 'X', calendar: true });
  });
  it('leaves out a blank token so the saved one is kept', () => {
    expect(cleanPlansSettings({ refreshToken: '', selectedIds: [] })).toEqual({ selectedIds: [] });
    expect(cleanPlansSettings(null)).toEqual({ selectedIds: [] });
  });
});
