import { useEffect, useState } from 'react';
import { onSnapshot } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { useWeddingSpace } from '../hooks/useWeddingSpace';
import { setWeddingEditors } from '../lib/weddingSpace';
import { cleanEditors, isEmail, normEmail } from '../lib/weddingSpaceCore';

const bar = {
  display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.4rem 0.6rem',
  margin: '0 auto', padding: '0.5rem 1rem', maxWidth: '1400px', boxSizing: 'border-box',
  fontSize: '0.82rem', color: 'var(--color-text-secondary)',
};
const chip = {
  display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.15rem 0.3rem 0.15rem 0.6rem',
  borderRadius: '999px', border: '1px solid var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text)',
};
const xBtn = { border: 'none', background: 'none', cursor: 'pointer', color: 'var(--color-text-muted)', fontSize: '0.95rem', lineHeight: 1, padding: '0 0.2rem' };
const input = { padding: '0.25rem 0.5rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontFamily: 'inherit', fontSize: '0.82rem', minWidth: 0, width: '14rem', maxWidth: '100%' };
const btn = { padding: '0.25rem 0.7rem', border: '1px solid var(--color-accent)', borderRadius: 'var(--radius-sm)', background: 'var(--color-accent)', color: '#fff', fontFamily: 'inherit', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer' };

/* Who the wedding is shared with (lib/weddingSpaceCore.js). The owner sees
   the people and can add or remove them; someone it's shared with sees whose
   wedding it is. Before the wedding has moved to its shared space (the
   database rules not published yet) the owner is told sharing is waiting. */
export function WeddingSharing() {
  const { user } = useAuth();
  const space = useWeddingSpace();
  const [wedding, setWedding] = useState(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const role = space?.role;

  useEffect(() => {
    if (!space || role === 'legacy') return undefined;
    return onSnapshot(space.ref, (snap) => {
      const d = snap.data() || {};
      setWedding({ editors: Array.isArray(d.editors) ? d.editors : [], ownerEmail: d.ownerEmail || '' });
    }, () => setWedding(null));
  }, [space, role]);

  if (!space) return null;

  if (role === 'editor') {
    return (
      <div style={bar} data-testid="wedding-shared-banner">
        <span aria-hidden="true">💍</span>
        <span>You’re planning this wedding with <strong>{wedding?.ownerEmail || 'its owner'}</strong> — changes either of you make show up for both, live.</span>
      </div>
    );
  }

  if (role === 'legacy') {
    // Only worth saying to someone who has a wedding to share.
    return null;
  }

  const editors = wedding?.editors || [];
  const save = async (next) => {
    setBusy(true);
    setError('');
    try {
      await setWeddingEditors(user, next, editors);
    } catch (err) {
      setError(`Couldn’t update sharing: ${err.message}`);
    } finally {
      setBusy(false);
    }
  };
  const add = async (e) => {
    e.preventDefault();
    const email = normEmail(draft);
    if (!isEmail(email)) { setError('That doesn’t look like an email address.'); return; }
    if (email === normEmail(user.email)) { setError('That’s you.'); return; }
    await save(cleanEditors([...editors, email], user.email));
    setDraft('');
  };
  const remove = (email) => {
    if (!window.confirm(`Stop sharing the wedding with ${email}? They’ll lose access straight away.`)) return;
    save(editors.filter((e) => e !== email));
  };

  return (
    <form style={bar} onSubmit={add} data-testid="wedding-sharing">
      <span aria-hidden="true">💍</span>
      <span>{editors.length ? 'Shared with' : 'Only you can see this wedding.'}</span>
      {editors.map((e) => (
        <span key={e} style={chip} data-testid="wedding-editor">
          {e}
          <button type="button" style={xBtn} onClick={() => remove(e)} disabled={busy} aria-label={`Stop sharing with ${e}`} title="Stop sharing">×</button>
        </span>
      ))}
      <input
        style={input}
        type="email"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="Share with (email)…"
        aria-label="Share the wedding with this email address"
        data-testid="wedding-share-input"
      />
      <button type="submit" style={btn} disabled={busy || !draft.trim()} data-testid="wedding-share-add">Share</button>
      {error && <span role="status" style={{ color: 'var(--color-danger, #b91c1c)' }}>{error}</span>}
    </form>
  );
}
