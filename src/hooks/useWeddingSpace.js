import { useContext, useMemo } from 'react';
import { doc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { WeddingSpaceContext } from '../lib/weddingSpaceContext';

/* The wedding being shown: { id, role: 'owner' | 'editor' | 'legacy', path, ref }
   (lib/weddingSpaceCore.js). Outside the provider (nothing should be), the
   signed-in user's own document, as before. */
export function useWeddingSpace() {
  const space = useContext(WeddingSpaceContext);
  const { user } = useAuth();
  const uid = user?.uid;
  const fallback = useMemo(
    () => (uid ? { id: uid, role: 'legacy', path: ['users', uid], ref: doc(db, 'users', uid) } : null),
    [uid],
  );
  return space || fallback;
}
