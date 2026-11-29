import { describe, it, expect } from 'vitest';
import { parseKismetEvent, rallyFieldsFor, zonedInstant, validDateKey } from './kismetEvent.js';

const base = { externalId: 'kismet:b:ev1:2027', title: 'Spring launch', date: '2027-04-24' };

describe('zonedInstant', () => {
  it('reads a wall-clock time in the boat\'s zone, on both sides of DST', () => {
    expect(zonedInstant('2027-01-15', '09:30').toISOString()).toBe('2027-01-15T14:30:00.000Z'); // EST
    expect(zonedInstant('2027-07-15', '09:30').toISOString()).toBe('2027-07-15T13:30:00.000Z'); // EDT
  });
  it('puts an all-day event at local midnight, not UTC midnight', () => {
    expect(zonedInstant('2027-06-14', '').toISOString()).toBe('2027-06-14T04:00:00.000Z');
  });
  it('lands on the right day across the spring-forward night', () => {
    expect(zonedInstant('2027-03-14', '12:00').toISOString()).toBe('2027-03-14T16:00:00.000Z');
  });
  it('honours another zone', () => {
    expect(zonedInstant('2027-06-14', '09:00', 'America/Los_Angeles').toISOString()).toBe('2027-06-14T16:00:00.000Z');
  });
});

describe('parseKismetEvent', () => {
  it('accepts the minimum', () => {
    const { value } = parseKismetEvent(base);
    expect(value).toMatchObject({ title: 'Spring launch', date: '2027-04-24', endDate: '', time: '', year: 2027, revision: 0 });
  });
  it.each([
    [{ ...base, externalId: '' }, 'externalId'],
    [{ ...base, title: '  ' }, 'title'],
    [{ ...base, date: '2027-02-30' }, 'date'],
    [{ ...base, endDate: '2027-04-20' }, 'before'],
    [{ ...base, endDate: '2027-08-01' }, 'at most'],
    [{ ...base, time: '25:00' }, 'time'],
  ])('refuses %j', (body, why) => {
    expect(parseKismetEvent(body).error).toContain(why);
  });
  it('treats an end on the start day as no end', () => {
    expect(parseKismetEvent({ ...base, endDate: '2027-04-24' }).value.endDate).toBe('');
  });
  it('survives a body that is not an object', () => {
    expect(parseKismetEvent(null).error).toBeTruthy();
  });
});

describe('rallyFieldsFor', () => {
  it('makes an all-day range end on its last day', () => {
    const f = rallyFieldsFor(parseKismetEvent({ ...base, endDate: '2027-04-26', place: 'Norwalk', notes: 'n' }).value);
    expect(f.allDay).toBe(true);
    expect(f.start.toISOString()).toBe('2027-04-24T04:00:00.000Z');
    expect(f.end.toISOString()).toBe('2027-04-26T04:00:00.000Z');
    expect(f).toMatchObject({ location: 'Norwalk', description: 'n', source: 'kismet' });
  });
  it('keeps the start time on the end day of a timed range', () => {
    const f = rallyFieldsFor(parseKismetEvent({ ...base, endDate: '2027-04-25', time: '08:00' }).value);
    expect(f.allDay).toBe(false);
    expect(f.end.toISOString()).toBe('2027-04-25T12:00:00.000Z');
  });
  it('has no end for a one-day event', () => {
    expect(rallyFieldsFor(parseKismetEvent(base).value).end).toBeNull();
  });
});

it('validDateKey rejects nonsense', () => {
  expect(validDateKey('2027-13-01')).toBe(false);
  expect(validDateKey('nope')).toBe(false);
  expect(validDateKey('2028-02-29')).toBe(true);
});

describe('shouldRemoveOnKismetDelete', () => {
  const now = new Date('2027-06-13T03:30:00Z'); // still Jun 12 in New York
  const ts = (iso) => ({ toDate: () => new Date(iso) });
  it('keeps a year that is over, on the boat\'s calendar', async () => {
    const { shouldRemoveOnKismetDelete } = await import('./kismetEvent.js');
    expect(shouldRemoveOnKismetDelete({ date: ts('2027-06-11T04:00:00Z') }, now)).toBe(false);
    expect(shouldRemoveOnKismetDelete({ date: ts('2027-06-12T04:00:00Z') }, now)).toBe(true);  // today, NY
    expect(shouldRemoveOnKismetDelete({ date: ts('2027-06-10T04:00:00Z'), endDate: ts('2027-06-12T04:00:00Z') }, now)).toBe(true);
    expect(shouldRemoveOnKismetDelete({}, now)).toBe(true);
  });
});
