import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { doc, onSnapshot, updateDoc, FieldPath } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { secretSantaEnabled } from '../lib/secretSanta';
import { wishlistPeople, whoAmI, memberKeyByEmail, cleanWish, cleanLink, wishlistLink, wishlistPath, MAX_WISHES, MAX_WISH_TEXT } from '../lib/wishlist';
import styles from './WishlistPage.module.css';

// /wishlist/:eventId — the Secret Santa wishlist page (lib/wishlist.js).
// No sign-in, like the poll page: a guest taps their name, writes what they
// would like, and can look at everybody else's. Every list but your own is a
// wrapped present until it is clicked, so having one open on screen says
// nothing about who you drew — and it can be wrapped up again.

const rememberKey = (eventId) => `rally_wishlist_me_${eventId}`;
function remembered(eventId) {
  try { return localStorage.getItem(rememberKey(eventId)) || ''; } catch { return ''; }
}
function remember(eventId, key) {
  try {
    if (key) localStorage.setItem(rememberKey(eventId), key);
    else localStorage.removeItem(rememberKey(eventId));
  } catch { /* private window: asked again next visit */ }
}

function Shell({ children }) {
  return (
    <div className={styles.page}>
      <div className={styles.snow} aria-hidden="true" />
      <div className={styles.lights} aria-hidden="true">
        {Array.from({ length: 12 }, (_, i) => <span key={i} className={styles.bulb} />)}
      </div>
      <div className={styles.inner}>{children}</div>
    </div>
  );
}

function Notice({ emoji, title, children }) {
  return (
    <Shell>
      <div className={`${styles.card} ${styles.notice}`}>
        <div className={styles.tree} aria-hidden="true">{emoji}</div>
        <h1 className={styles.cardTitle} style={{ marginTop: '0.6rem' }}>{title}</h1>
        <p className={styles.cardHint} style={{ marginBottom: 0 }}>{children}</p>
      </div>
    </Shell>
  );
}

// `claims` (somebody else's list only): { claimed: Set of wish ids, mine: Set, busyId, setClaimed }.
function WishItems({ wishes, onRemove, busy, claims }) {
  return (
    <ul className={styles.wishes}>
      {wishes.map((w) => (
        <li key={w.id} className={styles.wish} data-testid="wish">
          <span className={styles.wishDot} aria-hidden="true">🎁</span>
          <div className={styles.wishBody}>
            <div className={styles.wishText}>{w.text}</div>
            {w.link && (
              <a className={styles.wishLink} href={w.link} target="_blank" rel="noopener noreferrer">
                {linkLabel(w.link)} ↗
              </a>
            )}
          </div>
          {claims && <ClaimControl wish={w} claims={claims} />}
          {onRemove && (
            <button type="button" className={styles.removeBtn} disabled={busy} onClick={() => onRemove(w.id)} aria-label={`Remove ${w.text}`} title="Remove">×</button>
          )}
        </li>
      ))}
    </ul>
  );
}

function ClaimControl({ wish, claims }) {
  const busy = claims.busyId !== null;
  if (claims.mine.has(wish.id)) {
    return (
      <span className={styles.claim} data-testid={`claimed-mine-${wish.id}`}>
        <span className={`${styles.claimBadge} ${styles.claimMine}`}>✓ You claimed this</span>
        <button type="button" className={styles.linkBtn} disabled={busy} onClick={() => claims.setClaimed(wish.id, false)} aria-label={`Undo your claim on ${wish.text}`} data-testid={`unclaim-${wish.id}`}>Undo</button>
      </span>
    );
  }
  if (claims.claimed.has(wish.id)) {
    return <span className={styles.claim}><span className={styles.claimBadge} data-testid={`claimed-${wish.id}`}>Claimed</span></span>;
  }
  return (
    <span className={styles.claim}>
      <button type="button" className={styles.claimBtn} disabled={busy} onClick={() => claims.setClaimed(wish.id, true)} aria-label={`Claim ${wish.text}`} data-testid={`claim-${wish.id}`}>Claim</button>
    </span>
  );
}

// Claimed gifts (lib/wishlistClaims.js). The server says which gifts on other
// people's lists are taken; which of those are *yours* only this browser
// knows, from the tokens it keeps: { [target]: { [wishId]: token } }.
const claimsKey = (eventId, meKey) => `rally_wishlist_claims_${eventId}_${meKey}`;
function loadClaimTokens(eventId, meKey) {
  try {
    const v = JSON.parse(localStorage.getItem(claimsKey(eventId, meKey)) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
function newClaimToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

function useWishlistClaims(eventId, meKey) {
  const [loaded, setLoaded] = useState(null); // { me, claimed: { [target]: [wishId] } }
  const [failed, setFailed] = useState(false);
  const [tokens, setTokens] = useState({});
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null); // { key, message }
  const latest = useRef(0); // only the newest read counts

  const refresh = useCallback(async () => {
    const n = ++latest.current;
    if (!meKey) return;
    try {
      const r = await fetch(`/api/wishlist-claim?eventId=${encodeURIComponent(eventId)}&me=${encodeURIComponent(meKey)}`);
      const d = await r.json();
      if (!r.ok || !d.claimed) throw new Error(d.error || `HTTP ${r.status}`);
      if (n !== latest.current) return;
      setLoaded({ me: meKey, claimed: d.claimed });
      setFailed(false);
    } catch {
      if (n === latest.current) setFailed(true);
    }
  }, [eventId, meKey]);

  useEffect(() => {
    setTokens(meKey ? loadClaimTokens(eventId, meKey) : {});
    setError(null);
    setFailed(false);
    refresh();
    const onShow = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [eventId, meKey, refresh]);

  function keepToken(target, wishId, token) {
    const next = { ...tokens, [target]: { ...tokens[target], [wishId]: token } };
    if (!token) delete next[target][wishId];
    setTokens(next);
    try { localStorage.setItem(claimsKey(eventId, meKey), JSON.stringify(next)); } catch { /* private window: kept until it closes */ }
  }

  async function setClaimed(target, wishId, on) {
    if (busyId || !meKey) return;
    setBusyId(wishId);
    setError(null);
    try {
      const token = tokens[target]?.[wishId] || newClaimToken();
      // Kept before asking, so a claim whose answer gets lost can still be undone.
      if (on) keepToken(target, wishId, token);
      const r = await fetch('/api/wishlist-claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(on ? { eventId, me: meKey, target, wishId, token, on: true } : { token, on: false }),
      });
      const d = await r.json().catch(() => ({}));
      if (on && r.status >= 400 && r.status < 500) keepToken(target, wishId, null);
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      if (!on) keepToken(target, wishId, null);
    } catch (err) {
      setError({ key: target, message: err.message || 'That didn’t work — try again.' });
    }
    await refresh();
    setBusyId(null);
  }

  /** What to show on one person's list, or null until the server has answered. */
  function forList(target) {
    if (!loaded || loaded.me !== meKey) return null;
    const claimed = new Set(loaded.claimed[target] || []);
    return {
      claimed,
      mine: new Set(Object.keys(tokens[target] || {}).filter((id) => claimed.has(id))),
      busyId,
      setClaimed: (wishId, on) => setClaimed(target, wishId, on),
    };
  }

  return { forList, failed, error, refresh };
}

// Following someone's list (lib/wishlistWatch.js). Which lists you follow is
// kept in this browser, with each follow's token: the server has no way to
// read follows back out, so nobody — not even the person followed — can learn
// who follows a list. On a new device the button reads "Get updates" again;
// tapping it finds the existing follow rather than starting a second one.
const followsKey = (eventId, meKey) => `rally_wishlist_follows_${eventId}_${meKey}`;
function loadFollows(eventId, meKey) {
  try {
    const v = JSON.parse(localStorage.getItem(followsKey(eventId, meKey)) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
function saveFollows(eventId, meKey, follows) {
  try { localStorage.setItem(followsKey(eventId, meKey), JSON.stringify(follows)); } catch { /* private window */ }
}

function useWishlistWatch(eventId, meKey, canEmail) {
  const [follows, setFollows] = useState({}); // { [targetKey]: token }
  const [busyKey, setBusyKey] = useState(null);
  const [error, setError] = useState(null); // { key, message }

  useEffect(() => {
    setFollows(meKey ? loadFollows(eventId, meKey) : {});
    setError(null);
  }, [eventId, meKey]);

  async function setWatching(target, on) {
    if (busyKey || !meKey) return;
    setBusyKey(target);
    setError(null);
    try {
      const body = on ? { eventId, me: meKey, target, on: true } : { token: follows[target], on: false };
      const r = await fetch('/api/wishlist-watch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      const next = { ...loadFollows(eventId, meKey) };
      if (on) next[target] = d.token; else delete next[target];
      saveFollows(eventId, meKey, next);
      setFollows(next);
    } catch (err) {
      setError({ key: target, message: err.message || 'That didn’t work — try again.' });
    } finally {
      setBusyKey(null);
    }
  }

  return { watching: new Set(Object.keys(follows)), canEmail, busyKey, error, setWatching };
}

// After the owner adds a gift, ask the server to email the list's followers.
// Held for a short quiet spell so a run of adds makes one email, and sent at
// once if the page is hidden or closed first. `keepalive` lets it outlive the page.
const NOTIFY_DELAY_MS = 20 * 1000;
function useNotifyFollowers(eventId) {
  const pending = useRef(null); // { target, timer }
  const flush = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    clearTimeout(p.timer);
    pending.current = null;
    fetch('/api/wishlist-watch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId, target: p.target, notify: true }),
      keepalive: true,
    }).catch(() => { /* the daily sweep catches it */ });
  }, [eventId]);
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);
  return useCallback((target) => {
    if (pending.current && pending.current.target !== target) flush();
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = { target, timer: setTimeout(flush, NOTIFY_DELAY_MS) };
  }, [flush]);
}

function WatchToggle({ person, watch }) {
  const first = person.name.split(/\s+/)[0];
  const on = watch.watching.has(person.key);
  const busy = watch.busyKey === person.key;
  const error = watch.error?.key === person.key ? watch.error.message : null;
  if (!watch.canEmail && !on) {
    return <p className={styles.watchNote} data-testid={`watch-noemail-${person.key}`}>🔔 To get emailed when {first}’s list changes, ask the organizer to add your email to the guest list.</p>;
  }
  return (
    <div className={styles.watchRow}>
      <button
        type="button"
        className={`${styles.watchBtn} ${on ? styles.watchOn : ''}`}
        disabled={busy}
        aria-pressed={on}
        onClick={() => watch.setWatching(person.key, !on)}
        data-testid={`watch-${person.key}`}
      >
        {on ? '🔔 Following' : '🔔 Get updates'}
      </button>
      <span className={styles.watchNote}>
        {on
          ? <>We’ll email you when {first} adds something to this list. Only you can see this · <button type="button" className={styles.linkBtn} disabled={busy} onClick={() => watch.setWatching(person.key, false)} data-testid={`unwatch-${person.key}`}>Stop updates</button></>
          : <>Get an email when {first} adds or removes something. Nobody — {first} included — can see who follows a list.</>}
      </span>
      {error && <p role="status" className={`${styles.status} ${styles.statusError}`} data-testid={`watch-error-${person.key}`}>{error}</p>}
    </div>
  );
}

function linkLabel(link) {
  try { return new URL(link).hostname.replace(/^www\./, ''); } catch { return 'Link'; }
}

export function WishlistPage() {
  const { eventId } = useParams();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();

  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    const unsub = onSnapshot(doc(db, 'events', eventId), (snap) => {
      if (snap.exists()) setEvent({ id: snap.id, ...snap.data() });
      else setMissing(true);
      setLoading(false);
    }, () => {
      setMissing(true);
      setLoading(false);
    });
    return unsub;
  }, [eventId]);

  if (loading) return <Shell><p className={styles.lede} style={{ marginTop: '4rem', textAlign: 'center' }}>Loading…</p></Shell>;
  if (missing || !event) {
    return <Notice emoji="❄️" title="We couldn’t find that event">The link may be wrong, or the event may have been deleted. Ask whoever sent it to you for a new one.</Notice>;
  }
  if (!secretSantaEnabled(event) || event.cancelled) {
    return <Notice emoji="🎅" title="No wishlists here yet">{event.title ? <><strong>{event.title}</strong> doesn’t</> : 'This event doesn’t'} have a Secret Santa set up{event.cancelled ? ' — it was cancelled' : ''}. Check back once the organizer has started one.</Notice>;
  }

  return (
    <Shell>
      <header className={styles.header}>
        <div className={styles.tree} aria-hidden="true">🎄</div>
        <p className={styles.eyebrow}>Secret Santa wishlists</p>
        <h1 className={styles.title}>{event.title || 'Secret Santa'}</h1>
        <p className={styles.lede}>Tell your Secret Santa what you’d love, and peek at what everyone else is hoping for.</p>
      </header>

      <Wishlists event={event} eventId={eventId} user={user} linkedMe={searchParams.get('me')} />

      <p className={styles.footer}>Made with Rally · Merry everything 🎁</p>
    </Shell>
  );
}

// The event page's "Wishlists" tab: the same lists, inside the app, under a
// way out to the standalone page (the one guests are sent) and its link.
export function WishlistsTab({ event, eventId, user }) {
  const [copied, setCopied] = useState(false);
  const url = wishlistLink(eventId);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy the wishlist link', url);
    }
  }

  return (
    <div className={`${styles.page} ${styles.embedded}`} data-testid="wishlists-tab">
      <div className={styles.inner}>
        <header className={styles.header}>
          <p className={styles.eyebrow}>🎄 Secret Santa wishlists</p>
          <p className={styles.lede}>Write what you’d love, and peek at what everyone else is hoping for. Guests don’t need an account — send them the standalone page.</p>
          <div className={styles.tabLinks}>
            <a className={styles.pageLink} href={wishlistPath(eventId)} target="_blank" rel="noopener noreferrer" data-testid="wishlists-tab-open">Open the standalone page ↗</a>
            <button type="button" className={styles.copyLink} onClick={copy} data-testid="wishlists-tab-copy">{copied ? 'Copied ✓' : 'Copy link'}</button>
          </div>
        </header>
        <Wishlists event={event} eventId={eventId} user={user} />
      </div>
    </div>
  );
}

// Everybody's lists for one event: yours to write, the rest wrapped. `linkedMe`
// is the guest a link named (?me=), which outranks what was remembered.
function Wishlists({ event, eventId, user, linkedMe = null }) {
  // The name tapped on this visit; '' after "not you?", which also stops the
  // page from guessing again.
  const [chosen, setChosen] = useState(null);
  const [open, setOpen] = useState(() => new Set());
  const [text, setText] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(null); // { type: 'ok' | 'error', message }

  const people = useMemo(() => wishlistPeople(event), [event]);
  const meKey = chosen !== null
    ? whoAmI(people, [chosen])
    : whoAmI(people, [linkedMe, remembered(eventId), user?.uid, memberKeyByEmail(event, user?.email)]);
  const me = people.find((p) => p.key === meKey) || null;
  const others = people.filter((p) => p.key !== meKey);
  const watch = useWishlistWatch(eventId, meKey, String(event.members?.[meKey]?.email || '').includes('@'));
  const notifyFollowers = useNotifyFollowers(eventId);
  const claims = useWishlistClaims(eventId, meKey);
  // Signed in, your own list says nothing about claims even while the page is
  // open under somebody else's name.
  const accountKey = whoAmI(people, [user?.uid, memberKeyByEmail(event, user?.email)]);

  function pick(key) {
    setChosen(key);
    remember(eventId, key);
    setStatus(null);
  }

  async function save(items, okMessage) {
    setBusy(true);
    setStatus(null);
    try {
      // A FieldPath, not a dotted string: a member key can hold a dot.
      await updateDoc(doc(db, 'events', eventId), new FieldPath('wishlists', meKey), { items, updatedAt: new Date().toISOString() });
      setStatus({ type: 'ok', message: okMessage });
      return true;
    } catch (err) {
      setStatus({ type: 'error', message: `That didn’t save — ${err.message || 'check your connection and try again.'}` });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function addWish(e) {
    e.preventDefault();
    if (!me || busy) return;
    const wish = cleanWish({ text, link });
    if (!wish) return;
    if (link.trim() && !cleanLink(link)) {
      setStatus({ type: 'error', message: 'That link doesn’t look like a web address — fix it, or leave it blank.' });
      return;
    }
    if (me.wishes.length >= MAX_WISHES) {
      setStatus({ type: 'error', message: `A list holds ${MAX_WISHES} wishes — take one off to add another.` });
      return;
    }
    if (await save([...me.wishes, wish], 'Added to your list.')) {
      notifyFollowers(meKey);
      setText('');
      setLink('');
    }
  }

  function removeWish(id) {
    if (!me || busy) return;
    save(me.wishes.filter((w) => w.id !== id), 'Taken off your list.');
  }

  function toggle(key) {
    if (!open.has(key)) claims.refresh();
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  const firstName = (me?.name || '').split(/\s+/)[0];
  const giftCount = people.reduce((n, p) => n + p.wishes.length, 0);
  const listsWithGifts = people.filter((p) => p.wishes.length > 0).length;

  return (
    <>
      {people.length > 0 && (
        <div className={styles.tally} data-testid="wishlist-tally">
          <span className={styles.tallyNum} data-testid="wishlist-tally-count">{giftCount}</span>
          <span className={styles.tallyText}>
            {giftCount === 1 ? 'gift saved' : 'gifts saved'}
            <span className={styles.tallySub}>on {listsWithGifts} of {people.length} {people.length === 1 ? 'wishlist' : 'wishlists'}</span>
          </span>
        </div>
      )}

      {!me ? (
        <section className={styles.card} data-testid="wishlist-who">
          <h2 className={styles.cardTitle}>Who are you?</h2>
          {people.length === 0 ? (
            <p className={styles.cardHint} style={{ marginBottom: 0 }}>Nobody is on the guest list yet. Check back once the organizer has added people.</p>
          ) : (
            <>
              <p className={styles.cardHint}>Tap your name to write your wishlist.</p>
              <div className={styles.names}>
                {people.map((p) => (
                  <button key={p.key} type="button" className={styles.nameBtn} onClick={() => pick(p.key)} data-testid={`wishlist-name-${p.key}`}>{p.name}</button>
                ))}
              </div>
              <p className={styles.cardHint} style={{ margin: '0.9rem 0 0' }}>Not on the list? Ask the organizer to add you to the event.</p>
            </>
          )}
        </section>
      ) : (
        <section className={styles.card} data-testid="wishlist-mine">
          <h2 className={styles.cardTitle}>{firstName ? `${firstName}’s wishlist` : 'Your wishlist'}</h2>
          <p className={styles.cardHint}>
            Writing as <strong>{me.name}</strong> · <button type="button" className={styles.linkBtn} onClick={() => pick('')} data-testid="wishlist-not-you">not you?</button>
          </p>

          {me.wishes.length === 0
            ? <p className={styles.empty}>Your list is empty. Add a few ideas so your Secret Santa isn’t guessing.</p>
            : <WishItems wishes={me.wishes} onRemove={removeWish} busy={busy} />}

          <form className={styles.addForm} onSubmit={addWish}>
            <input
              className={styles.input}
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={MAX_WISH_TEXT}
              placeholder="Something you’d love…"
              aria-label="A gift you would like"
              data-testid="wishlist-text"
            />
            <input
              className={styles.input}
              value={link}
              onChange={(e) => setLink(e.target.value)}
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              placeholder="Link (optional)"
              aria-label="A link to it (optional)"
              data-testid="wishlist-link"
            />
            <button type="submit" className={styles.addBtn} disabled={busy || !text.trim()} data-testid="wishlist-add">Add to my list</button>
          </form>
          {status && <p role="status" data-testid="wishlist-status" className={`${styles.status} ${status.type === 'error' ? styles.statusError : ''}`}>{status.message}</p>}
        </section>
      )}

      {others.length > 0 && (
        <section>
          <h2 className={styles.sectionTitle}>Under the tree</h2>
          <p className={styles.sectionHint}>Everyone’s list is wrapped. Tap a present to open it, and claim a gift you’re getting so nobody doubles up. Other guests see that it’s claimed, never by whom — and the person whose list it is isn’t shown claims at all.</p>
          <div className={styles.presents}>
            {others.map((p, i) => {
              const wrap = styles[`wrap${(i % 5) + 1}`];
              const shine = p.wishes.length > 0 ? styles.shine : '';
              if (!open.has(p.key)) {
                return (
                  <button
                    key={p.key}
                    type="button"
                    className={`${styles.present} ${wrap} ${shine}`}
                    onClick={() => toggle(p.key)}
                    aria-expanded="false"
                    aria-label={`Open ${p.name}’s wishlist${p.wishes.length ? ` (${p.wishes.length} ${p.wishes.length === 1 ? 'gift' : 'gifts'})` : ''}`}
                    data-testid={`present-${p.key}`}
                    data-has-gifts={p.wishes.length > 0 ? 'true' : undefined}
                  >
                    <span className={styles.bow} aria-hidden="true">🎀</span>
                    <span className={styles.tag}>
                      <span className={styles.tagName}>{p.name}</span>
                      <span className={styles.tagHint}>Tap to open</span>
                    </span>
                  </button>
                );
              }
              return (
                <div key={p.key} className={`${styles.opened} ${wrap} ${shine}`} data-testid={`opened-${p.key}`}>
                  <div className={styles.openedHead}>
                    <h3 className={styles.openedName}>{p.name}’s wishlist</h3>
                    <button type="button" className={styles.linkBtn} onClick={() => toggle(p.key)} aria-expanded="true" data-testid={`rewrap-${p.key}`}>Wrap it back up</button>
                  </div>
                  {me && <WatchToggle person={p} watch={watch} />}
                  {p.wishes.length === 0
                    ? <p className={styles.openedEmpty}>Nothing in here yet — {p.name.split(/\s+/)[0]} hasn’t written a list.</p>
                    : (
                      <>
                        <WishItems wishes={p.wishes} claims={p.key === accountKey ? null : claims.forList(p.key)} />
                        {!me && <p className={styles.watchNote}>Tap your name at the top to claim a gift or see what’s taken.</p>}
                        {me && p.key !== accountKey && claims.failed && (
                          <p role="status" className={`${styles.status} ${styles.statusError}`} data-testid={`claims-failed-${p.key}`}>We couldn’t check which gifts are claimed. <button type="button" className={styles.linkBtn} onClick={claims.refresh}>Try again</button></p>
                        )}
                        {claims.error?.key === p.key && <p role="status" className={`${styles.status} ${styles.statusError}`} data-testid={`claim-error-${p.key}`}>{claims.error.message}</p>}
                      </>
                    )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}
