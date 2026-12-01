import { useEffect, useState, useRef } from 'react';
import { onSnapshot } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { normalizeAreas } from '../lib/venueAreas';
import { normalizeVenue } from '../lib/weddingVenues';
import { VenueAreasEditor } from './VenueAreasEditor';
import styles from './WeddingPage.module.css';
import { useWeddingSpace } from '../hooks/useWeddingSpace';
import { saveWeddingFields } from '../lib/weddingSpace';

/* Wedding → Locations: the places the wedding could be in, which every venue
   is matched to (the Area column on Venues). Saved as weddingVenueAreas. */
export function WeddingLocations() {
  const { user } = useAuth();
  const space = useWeddingSpace();
  const [areas, setAreas] = useState([]);
  const [venues, setVenues] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // What this screen was built on, as of the last snapshot: a save replays only
  // its own changes onto what's stored now, so the other person's edits stay.
  const seen = useRef({});

  useEffect(() => {
    if (!user) return undefined;
    return onSnapshot(space.ref, (snap) => {
      const data = snap.data() || {};
      const areas = normalizeAreas(data.weddingVenueAreas);
      seen.current = { weddingVenueAreas: areas };
      setAreas(areas);
      setVenues(Array.isArray(data.weddingVenues) ? data.weddingVenues.map((v) => normalizeVenue(v)) : []);
      setLoading(false);
    }, () => setLoading(false));
  }, [user, space.ref]);

  const save = (next) => {
    setAreas(next);
    if (!user) return Promise.resolve();
    return saveWeddingFields(space.ref, { weddingVenueAreas: next }, seen.current)
      .then(() => setError(''))
      .catch((err) => setError(`Could not save: ${err.message}`));
  };

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.title}>Wedding</h1>
      </div>
      {error && <p className={styles.digestErrMsg} role="status">{error}</p>}
      {loading ? <p className={styles.muted}>Loading…</p> : <VenueAreasEditor areas={areas} venues={venues} onSave={save} />}
    </div>
  );
}
