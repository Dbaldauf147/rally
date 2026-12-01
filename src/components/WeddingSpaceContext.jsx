import { useEffect, useState } from 'react';
import { doc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { resolveWeddingSpace } from '../lib/weddingSpace';
import { WeddingSpaceContext } from '../lib/weddingSpaceContext';

/* Which wedding the Wedding page is showing (lib/weddingSpaceCore.js):
     { id, role: 'owner' | 'editor' | 'legacy', path, ref }
   — `ref` is the document every wedding field is read from and written to,
   `path` the same as segments (the guest lists sit under it). Resolved once
   per sign-in; the page waits for it rather than showing an empty wedding.
   Read it with hooks/useWeddingSpace. */

export function WeddingSpaceProvider({ children, fallback = null }) {
  const { user } = useAuth();
  const [space, setSpace] = useState(null);
  const uid = user?.uid;

  useEffect(() => {
    if (!user) return undefined;
    let live = true;
    setSpace(null);
    resolveWeddingSpace(user)
      .then((s) => { if (live) setSpace(s); })
      .catch((err) => {
        console.warn('Could not work out which wedding to show; using your own:', err?.message);
        if (live) setSpace({ id: user.uid, role: 'legacy', path: ['users', user.uid], ref: doc(db, 'users', user.uid) });
      });
    return () => { live = false; };
    // Once per account: resolving can copy the wedding across, which must not run twice at once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid]);

  if (!user) return children;
  if (!space) return fallback;
  return <WeddingSpaceContext.Provider value={space}>{children}</WeddingSpaceContext.Provider>;
}
