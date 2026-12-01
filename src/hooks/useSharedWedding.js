import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { normEmail } from '../lib/weddingSpaceCore';

// One look per address per load; the menu and the route gate both ask.
const cache = new Map();

/* Whether a wedding has been shared with the signed-in person
   (weddingShares/{their email}, lib/weddingSpaceCore.js): null while it's
   being checked, then true or false. Only a verified address counts. */
export function useSharedWedding() {
  const { user } = useAuth();
  const email = user?.emailVerified ? normEmail(user.email) : '';
  const [looked, setLooked] = useState({});
  useEffect(() => {
    if (!email || cache.has(email)) return undefined;
    let live = true;
    getDoc(doc(db, 'weddingShares', email))
      .then((snap) => snap.exists(), () => false)
      .then((v) => { cache.set(email, v); if (live) setLooked((l) => ({ ...l, [email]: v })); });
    return () => { live = false; };
  }, [email]);
  if (!email) return false;
  if (cache.has(email)) return cache.get(email);
  return email in looked ? looked[email] : null;
}
