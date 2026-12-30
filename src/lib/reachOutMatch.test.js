import { describe, it, expect } from 'vitest';
import { predictMatches } from './reachOutMatch.js';

const people = (...names) => names.map((n) => (typeof n === 'string' ? { id: n, name: n } : { id: n.name, ...n }));
const named = (contacts, friends) => Object.fromEntries(Object.entries(predictMatches(contacts, friends)).map(([k, f]) => [k, f.name]));

describe('predictMatches', () => {
  it('suggests a close name', () => {
    expect(named(people('Mike Baldauf', 'Johnny'), people('Michael Baldauf', 'John'))).toEqual({ 'Mike Baldauf': 'Michael Baldauf', Johnny: 'John' });
    expect(named(people('Adam'), people('Adam E'))).toEqual({ Adam: 'Adam E' });
  });
  it('does not take a short name for one it only overlaps', () => {
    expect(named(people('Dad'), people('Adam E', 'Adam', 'Dan', 'Brian Baldauf'))).toEqual({});
    expect(named(people('Mom'), people('Tom'))).toEqual({});
  });
  it('leaves out a contact who is already someone else', () => {
    const friends = people('Amanda Schram', 'Ben Haffner');
    expect(named(people('Amanda Scharali'), friends)).toEqual({ 'Amanda Scharali': 'Amanda Schram' });
    expect(named(people('Amanda Scharali', { name: 'Mandy', friendId: 'Amanda Schram' }), friends)).toEqual({});
    // By exact name, with no mapping saved: still theirs, and still offered to them.
    expect(named(people('Amanda Scharali', 'Amanda Schram'), friends)).toEqual({ 'Amanda Schram': 'Amanda Schram' });
  });
  it('gives one contact to the closest person, or to nobody on a tie', () => {
    const friends = people('Michael Baldauf');
    expect(named(people('Mike Baldauf', 'Micheal Baldauf'), friends)).toEqual({ 'Micheal Baldauf': 'Michael Baldauf' });
    expect(named([{ id: '1', name: 'Mike Baldauf' }, { id: '2', name: 'Mike Baldauf' }], friends)).toEqual({});
  });
  it('skips the mapped, and copes with nothing', () => {
    expect(named(people({ name: 'Mike Baldauf', friendId: 'gone' }), people('Michael Baldauf'))).toEqual({});
    expect(predictMatches(null, null)).toEqual({});
  });
});
