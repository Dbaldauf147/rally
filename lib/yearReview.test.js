import { describe, it, expect } from 'vitest';
import { rallyYear, eventDaysInYear, ptoDaysInYear } from './yearReview.js';

const who = { uid: 'me', email: 'me@x.com', emailKey: 'me_x_com' };
const base = { stage: 'finalized', createdBy: 'me', members: {} };
const run = (events, extra = {}) => rallyYear({ events, who, year: 2026, today: '2026-12-24', ...extra });

describe('eventDaysInYear', () => {
  it('files an evening event under its Eastern day, not the UTC one', () => {
    expect(eventDaysInYear({ date: '2027-01-01T01:00:00Z' }, 2026).start).toBe('2026-12-31');
    expect(eventDaysInYear({ date: '2027-01-01T01:00:00Z' }, 2027)).toBe(null);
  });
  it('gives a yearly event its day in the asked-for year, keeping its length', () => {
    const ev = { date: '2024-07-05T00:00:00Z', endDate: '2024-07-07T00:00:00Z', recurrence: { freq: 'yearly', mode: 'date', month: 7, day: 4 } };
    expect(eventDaysInYear(ev, 2026)).toEqual({ start: '2026-07-04', end: '2026-07-06', nights: 2 });
  });
});

describe('rallyYear', () => {
  it('counts only finalized events that happened, and what is still to come apart', () => {
    const r = run([
      { ...base, title: 'Dinner', date: '2026-03-02T23:00:00Z' },
      { ...base, date: '2026-12-31T23:00:00Z' },
      { ...base, stage: 'voting', date: '2026-04-01T16:00:00Z' },
      { ...base, cancelled: true, date: '2026-04-01T16:00:00Z' },
      { ...base, dateTBD: true, date: '2026-04-01T16:00:00Z' },
      { ...base, date: '2025-04-01T16:00:00Z' },
    ]);
    expect(r.events).toBe(1);
    expect(r.stillToCome).toBe(1);
    expect(r.months[2]).toBe(1);
  });
  it('never gives away an event hidden from the owner', () => {
    const r = run([{ ...base, createdBy: 'pal', title: 'Surprise party', hiddenFrom: ['me@x.com'], date: '2026-12-30T16:00:00Z' }]);
    expect(r.stillToCome).toBe(0);
    expect(JSON.stringify(r)).not.toContain('Surprise');
  });
  it('leaves out events the owner said no to', () => {
    expect(run([{ ...base, createdBy: 'pal', members: { me_x_com: { rsvp: 'no' } }, date: '2026-05-01T16:00:00Z' }]).events).toBe(0);
  });
  it('counts people who came, once each, and never the owner', () => {
    const members = { me: { name: 'Me' }, a: { name: 'Ann' }, a2: { name: 'ann ' }, b: { name: 'Bo' }, c: { name: 'Cy' } };
    const dateOptions = [{ votes: { a: { vote: 'yes' }, b: { vote: 'no' } } }];
    const r = run([
      { ...base, title: 'Voted', members, dateOptions, date: '2026-05-01T16:00:00Z' },
      { ...base, title: 'Typed in', members, date: '2026-06-01T16:00:00Z' },
    ]);
    expect(r.topPeople).toEqual([{ name: 'Ann', count: 2 }, { name: 'Bo', count: 1 }, { name: 'Cy', count: 1 }]);
    expect(r.biggest).toEqual({ title: 'Typed in', date: '2026-06-01', people: 3 });
  });
  it('counts trips by nights away', () => {
    const r = run([{ ...base, title: 'Lisbon', location: 'Portugal', date: '2026-05-01T16:00:00Z', endDate: '2026-05-06T16:00:00Z' }]);
    expect([r.trips, r.tripNights, r.planDays]).toEqual([1, 5, 6]);
  });
  it('counts contacts last reached this year', () => {
    expect(run([], { reachOuts: [{ lastReachOut: '2026-02-01' }, { lastReachOut: '2025-02-01' }, {}] }).peopleReached).toBe(1);
  });
});

describe('ptoDaysInYear', () => {
  it('uses the entry’s own days, weekdays otherwise, and stops at today', () => {
    const pto = { entries: [
      { start: '2026-05-04', end: '2026-05-08', days: 5 },
      { start: '2026-06-05', days: 0.5 },
      { start: '2025-12-31', end: '2026-01-02', days: 3 }, // Thu, Fri here
      { start: '2026-12-28', end: '2026-12-31', days: 4 },
    ] };
    expect(ptoDaysInYear(pto, 2026, '2026-12-24')).toBe(7.5);
  });
});
