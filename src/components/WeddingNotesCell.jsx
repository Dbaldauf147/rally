import { useRef, useState } from 'react';
import styles from './WeddingNotesCell.module.css';

/* The guest table's Notes cell: type anything, on as many lines as it takes.
   Leaving the cell saves it; Esc puts it back. If the save fails, what was
   typed stays in the cell so it isn't lost. */
export function WeddingNotesCell({ value, onCommit, label }) {
  // What's typed while you're in the cell; null the rest of the time, when the
  // saved value shows.
  const [draft, setDraft] = useState(null);
  const cancelled = useRef(false);
  const text = draft ?? (value || '');

  const onBlur = async () => {
    if (cancelled.current) { cancelled.current = false; setDraft(null); return; }
    const next = text.trim();
    setDraft(null);
    if (next === (value || '').trim()) return;
    try {
      await onCommit(next);
    } catch (err) {
      console.error('Saving notes failed:', err);
      setDraft((d) => d ?? text);
    }
  };

  return (
    <div className={styles.wrap} data-text={text}>
      <textarea
        className={styles.input}
        rows={1}
        value={text}
        placeholder="—"
        aria-label={label}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          cancelled.current = true;
          e.currentTarget.blur();
        }}
        onBlur={onBlur}
      />
    </div>
  );
}
