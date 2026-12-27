import { describe, it, expect } from 'vitest';
import { giftPeople, extraGiftPeople, isAlwaysGiftPerson, giftRelation, findFriend, taggedFriend, giftLinkKey, giftFriendLinks, giftIdeasOf, myPick, linkify, giftRowKey, giftStatusFor, cleanGiftEntry, giftsBought, giftsWrapped, giftRowState, sortGiftRows, cleanArrives, giftArrivesText, cleanGiftEmail } from './gifts';

const friends = [
  { id: 'f1', name: 'Sally Baldauf', email: 'sally@x.com', giftIdeas: ['  Garden gloves ', '', 'Tea'] },
  { id: 'f2', name: 'Brian Baldauf', email: '' },
  { id: 'f3', name: 'Sam Lee', email: 'sam1@x.com' },
  { id: 'f4', name: 'Sam Lee', email: 'sam2@x.com' },
  null,
];

describe('giftPeople', () => {
  it('always leads with Joanne, Mom and Dad', () => {
    expect(giftPeople(undefined)).toEqual(['Joanne', 'Sally Baldauf', 'Brian Baldauf', 'Yejoon', 'Shannon Seo']);
    expect(giftPeople([])).toEqual(['Joanne', 'Sally Baldauf', 'Brian Baldauf', 'Yejoon', 'Shannon Seo']);
    expect(giftRelation('sally  baldauf')).toBe('Mom');
    expect(giftRelation('Brian Baldauf')).toBe('Dad');
    expect(giftRelation('Joanne')).toBe('');
  });

  it('adds the saved extras after them, tidied, without repeating anyone', () => {
    expect(giftPeople(['  Mom ', 'mom', '', null, 'brian baldauf', 'Uncle  Bob']))
      .toEqual(['Joanne', 'Sally Baldauf', 'Brian Baldauf', 'Yejoon', 'Shannon Seo', 'Mom', 'Uncle Bob']);
    expect(extraGiftPeople(['Sally Baldauf', 'Uncle Bob', 'Joanne'])).toEqual(['Uncle Bob']);
    expect(isAlwaysGiftPerson('JOANNE')).toBe(true);
    expect(isAlwaysGiftPerson('Uncle Bob')).toBe(false);
  });
});

describe('findFriend', () => {
  it('matches by email first, then by a name only one contact has', () => {
    expect(findFriend(friends, { name: 'Someone else', email: 'SALLY@x.com' }).id).toBe('f1');
    expect(findFriend(friends, { name: 'brian  baldauf' }).id).toBe('f2');
    expect(findFriend(friends, { name: 'Sam Lee' })).toBeNull();
    expect(findFriend(friends, { name: 'Sam Lee', email: 'sam2@x.com' }).id).toBe('f4');
    expect(findFriend(friends, { name: 'Nobody' })).toBeNull();
    expect(findFriend(null, { name: 'Sally Baldauf' })).toBeNull();
  });

  it('lets a one-word name find the only contact with that first name', () => {
    const list = [...friends, { id: 'j', name: 'Joanne (Joo Yeon) Seo' }];
    expect(findFriend(list, { name: 'Joanne' }).id).toBe('j');
    expect(findFriend(list, { name: 'Sam' })).toBeNull(); // two Sams
    expect(findFriend([...list, { id: 'j2', name: 'Joanne' }], { name: 'joanne' }).id).toBe('j2'); // exact wins
    expect(findFriend(list, { name: 'Sally Smith' })).toBeNull();
  });
});

describe('giftIdeasOf', () => {
  it('gives the saved ideas as clean lines', () => {
    expect(giftIdeasOf(friends[0])).toEqual(['Garden gloves', 'Tea']);
    expect(giftIdeasOf(friends[1])).toEqual([]);
    expect(giftIdeasOf(null)).toEqual([]);
  });
});

describe('myPick', () => {
  const record = { pairs: [
    { giver: { key: 'amy', name: 'Amy', email: 'amy@x.com' }, receiver: { key: 'dan', name: 'Dan' } },
    { giver: { key: 'dan', name: 'Dan', email: 'dan@x.com' }, receiver: { key: 'milan', name: 'Milan Sova', email: 'milan@x.com' } },
  ] };

  it('finds who I drew, by my key or my email', () => {
    expect(myPick(record, { uid: 'dan' })).toEqual({ key: 'milan', name: 'Milan Sova', email: 'milan@x.com' });
    expect(myPick(record, { uid: 'new-uid', email: 'DAN@x.com' }).name).toBe('Milan Sova');
  });

  it('is null with no draw, or when I am not in it', () => {
    expect(myPick(null, { uid: 'dan' })).toBeNull();
    expect(myPick({ pairs: [] }, { uid: 'dan' })).toBeNull();
    expect(myPick(record, { uid: 'zed', email: 'zed@x.com' })).toBeNull();
    expect(myPick(record, {})).toBeNull();
  });
});

describe('linkify', () => {
  it('turns web addresses into links and leaves the rest as text', () => {
    expect(linkify('A mug: https://shop.example/mug?x=1. Or (https://b.example/a), see?')).toEqual([
      { text: 'A mug: ' }, { text: 'https://shop.example/mug?x=1', href: 'https://shop.example/mug?x=1' },
      { text: '. Or (' }, { text: 'https://b.example/a', href: 'https://b.example/a' }, { text: '), see?' },
    ]);
    expect(linkify('javascript:alert(1) ftp://x')).toEqual([{ text: 'javascript:alert(1) ftp://x' }]);
    expect(linkify('')).toEqual([]);
  });
});

describe('generic gift ideas', () => {
  it('tidies the saved list: no blanks, no repeats', async () => {
    const { genericGiftIdeas } = await import('./gifts');
    expect(genericGiftIdeas(['  Nice   candle ', '', null, 'nice candle', 'Gift card'])).toEqual(['Nice candle', 'Gift card']);
    expect(genericGiftIdeas(undefined)).toEqual([]);
    expect(genericGiftIdeas('candle')).toEqual([]);
  });
  it('adds an idea to the end', async () => {
    const { addGenericIdea } = await import('./gifts');
    expect(addGenericIdea(['Candle'], ' Wool socks ')).toEqual({ list: ['Candle', 'Wool socks'] });
  });
  it('refuses a blank, a repeat, and a full list', async () => {
    const { addGenericIdea, MAX_GENERIC_IDEAS } = await import('./gifts');
    expect(addGenericIdea([], '   ').error).toMatch(/Type an idea/);
    expect(addGenericIdea(['Candle'], 'CANDLE').error).toMatch(/already/);
    const full = Array.from({ length: MAX_GENERIC_IDEAS }, (_, i) => `Idea ${i}`);
    expect(addGenericIdea(full, 'One more').error).toMatch(/full/);
  });
  it('clips a very long idea', async () => {
    const { cleanGenericIdea, MAX_GENERIC_IDEA_TEXT } = await import('./gifts');
    expect(cleanGenericIdea('x'.repeat(1000))).toHaveLength(MAX_GENERIC_IDEA_TEXT);
  });
});

describe('tagging a name to a friend', () => {
  const list = [{ id: 'm', name: 'Mom' }, { id: 's', name: 'Sally Baldauf' }, { id: 'j', name: 'Jo Seo', email: 'jo@x.com' }];
  it('keys a person by name, then email', () => {
    expect(giftLinkKey({ name: '  Sally   Baldauf ' })).toBe('sally baldauf');
    expect(giftLinkKey({ name: '', email: 'A@x.com' })).toBe('a@x.com');
    expect(giftLinkKey(null)).toBe('');
  });
  it('tidies the saved map', () => {
    expect(giftFriendLinks({ ' Sally Baldauf': 'm', joanne: '', x: 3 })).toEqual({ 'sally baldauf': 'm' });
    expect(giftFriendLinks(['a'])).toEqual({});
    expect(giftFriendLinks(null)).toEqual({});
  });
  it('a tag wins over the name and email match', () => {
    expect(findFriend(list, { name: 'Sally Baldauf' }, { 'sally baldauf': 'm' }).id).toBe('m');
    expect(findFriend(list, { name: 'Joanne' }, { joanne: 'j' }).id).toBe('j');
    expect(taggedFriend(list, { name: 'Joanne' }, { joanne: 'j' }).id).toBe('j');
  });
  it('a tag to a contact that is gone falls back to matching', () => {
    expect(findFriend(list, { name: 'Sally Baldauf' }, { 'sally baldauf': 'gone' }).id).toBe('s');
    expect(taggedFriend(list, { name: 'Sally Baldauf' }, { 'sally baldauf': 'gone' })).toBeNull();
    expect(findFriend(list, { name: 'Joanne' }, { joanne: 'gone' })).toBeNull();
  });
});

describe('gift status', () => {
  it('keys a pick by its draw and anyone else by name', () => {
    expect(giftRowKey({ kind: 'pick', drawId: '' })).toBe('pick:main');
    expect(giftRowKey({ kind: 'pick', drawId: 'sibs' })).toBe('pick:sibs');
    expect(giftRowKey({ kind: 'person', name: '  Sally   Baldauf ' })).toBe('person:sally baldauf');
    expect(giftRowKey({ kind: 'person', name: '' })).toBe('');
  });

  it('reads one event-year, tidied', () => {
    const saved = { e1: { 2026: { 'pick:main': { got: true, wrapped: true, gift: '  Bourbon ' }, 'person:x': 'junk' }, 2025: { 'pick:main': { got: true } } } };
    expect(giftStatusFor(saved, 'e1', 2026)).toEqual({ 'pick:main': { got: true, wrapped: true, card: '', gift: 'Bourbon', arrivesFrom: '', arrivesTo: '' }, 'person:x': { got: false, wrapped: false, card: '', gift: '', arrivesFrom: '', arrivesTo: '' } });
    expect(giftStatusFor(saved, 'e1', 2024)).toEqual({});
    expect(giftStatusFor(null, 'e1', 2026)).toEqual({});
    expect(cleanGiftEntry({ got: 'yes', gift: 'x'.repeat(400) })).toEqual({ got: false, wrapped: false, card: '', gift: 'x'.repeat(300), arrivesFrom: '', arrivesTo: '' });
  });

  it('counts the ticked rows among the ones on the list', () => {
    const status = { a: { got: true }, b: { got: false }, gone: { got: true } };
    expect(giftsBought(status, ['a', 'b', 'c'])).toBe(1);
    expect(giftsBought(undefined, ['a'])).toBe(0);
  });

  it('tidies an arrival day or range, and names it', () => {
    expect(cleanArrives('2026-12-18', '')).toEqual({ arrivesFrom: '2026-12-18', arrivesTo: '' });
    expect(cleanArrives('2026-12-22', '2026-12-18')).toEqual({ arrivesFrom: '2026-12-18', arrivesTo: '2026-12-22' });
    expect(cleanArrives('2026-12-18', '2026-12-18')).toEqual({ arrivesFrom: '2026-12-18', arrivesTo: '' });
    expect(cleanArrives('', '2026-12-20')).toEqual({ arrivesFrom: '2026-12-20', arrivesTo: '' });
    expect(cleanArrives('2026-02-30', 'soon')).toEqual({ arrivesFrom: '', arrivesTo: '' });
    expect(giftArrivesText({ arrivesFrom: '2026-12-18' })).toBe('Dec 18');
    expect(giftArrivesText({ arrivesFrom: '2026-12-18', arrivesTo: '2026-12-22' })).toBe('Dec 18 – 22');
    expect(giftArrivesText({ arrivesFrom: '2026-12-30', arrivesTo: '2027-01-02' })).toBe('Dec 30 – Jan 2');
    expect(giftArrivesText({})).toBe('');
  });

  it('keeps whether a card is needed: yes, no, or not decided', () => {
    expect(cleanGiftEntry({ card: 'yes' }).card).toBe('yes');
    expect(cleanGiftEntry({ card: 'no' }).card).toBe('no');
    expect(cleanGiftEntry({}).card).toBe('');
    expect(cleanGiftEntry({ card: true }).card).toBe('');
    expect(giftRowState({ card: 'yes' })).toBe('');
  });
  it('counts the wrapped rows, and colours a row by its two ticks', () => {
    const status = { a: { got: true, wrapped: true }, b: { got: true }, gone: { wrapped: true } };
    expect(giftsWrapped(status, ['a', 'b', 'c'])).toBe(1);
    expect(giftRowState({ got: true, wrapped: true })).toBe('done');
    expect(giftRowState({ got: true })).toBe('half');
    expect(giftRowState({ wrapped: true })).toBe('half');
    expect(giftRowState({})).toBe('');
  });

  it('sorts rows untouched, then yellow, then green, keeping order within each', () => {
    const rows = [
      { n: 'a', got: true, wrapped: true }, { n: 'b', got: true }, { n: 'c' },
      { n: 'd', wrapped: true }, { n: 'e' }, { n: 'f', got: true, wrapped: true },
    ];
    expect(sortGiftRows(rows).map((r) => r.n)).toEqual(['c', 'e', 'b', 'd', 'a', 'f']);
    expect(sortGiftRows(rows, () => null).map((r) => r.n)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(sortGiftRows(undefined)).toEqual([]);
  });

  it('tidies the email settings', () => {
    expect(cleanGiftEmail(undefined)).toEqual({ enabled: false, frequency: 'weekly', sendWeekday: 0, sendWeekday2: 3, startDate: '', phases: [], timezone: 'America/New_York', lastSentDate: '' });
    expect(cleanGiftEmail({ frequency: 'every2weeks', startDate: '11-15' })).toMatchObject({ frequency: 'every2weeks', startDate: '11-15' });
    expect(cleanGiftEmail({ startDate: '02-29' }).startDate).toBe('02-29');
    for (const bad of ['02-30', '13-01', '11-5', 'Nov 15', 1115]) expect(cleanGiftEmail({ startDate: bad }).startDate).toBe('');
    expect(cleanGiftEmail({ enabled: true, frequency: 'daily', sendWeekday: 9, timezone: 'Asia/Seoul' }))
      .toMatchObject({ enabled: true, frequency: 'daily', sendWeekday: 0, timezone: 'Asia/Seoul' });
    expect(cleanGiftEmail({ frequency: 'twiceweekly', sendWeekday: 2, sendWeekday2: 2 })).toMatchObject({ frequency: 'twiceweekly', sendWeekday: 2, sendWeekday2: 5 });
    expect(cleanGiftEmail({ phases: [
      { from: '12-10', frequency: 'daily' },
      { from: '12-01', frequency: 'twiceweekly', sendWeekday: 1, sendWeekday2: 4 },
      { from: '12-01', frequency: 'weekly' }, // same day twice: first one kept
      { from: '13-01', frequency: 'daily' }, // not a day
      'junk',
    ] }).phases).toEqual([
      { from: '12-01', frequency: 'twiceweekly', sendWeekday: 1, sendWeekday2: 4 },
      { from: '12-10', frequency: 'daily', sendWeekday: 0, sendWeekday2: 3 },
    ]);
  });
});
