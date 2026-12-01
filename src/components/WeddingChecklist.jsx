import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { onSnapshot } from 'firebase/firestore';
import { saveWeddingFields } from '../lib/weddingSpace';
import {
  taskKey, normalizeChecklist, seedChecklist, totalTasks, totalSteps, toggleTask, isDone,
  phaseProgress, overallProgress, nextUp,
  toggleStep, stepDone, stepProgress, addStep, updateStep, removeStep,
  addTask, updateTask, removeTask, moveTask,
  addPhase, updatePhase, removePhase, movePhase, restoreSeed,
} from '../lib/weddingChecklist';
import styles from './WeddingChecklist.module.css';
import { useWeddingSpace } from '../hooks/useWeddingSpace';

/* The planning timeline, ticked off and edited in place.

   Sits beside the guest list on the Wedding tab and shares its storage: the
   whole checklist is one field on the owner's user document, next to
   `weddingContacts`. An account that predates editing has only ticks stored,
   and reads back against the built-in list — see normalizeChecklist. */
const CACHE_KEY = 'rally.weddingChecklist.v1';

function useChecklist(ref) {
  const [list, setList] = useState(() => {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (raw) return normalizeChecklist(JSON.parse(raw));
    } catch { /* ignore a corrupt cache */ }
    return null;
  });
  const [loaded, setLoaded] = useState(false);

  const localEdits = useRef(0);
  const syncedEdits = useRef(0);
  const appliedJson = useRef(null);
  const writeTimer = useRef(null);
  // The stored value this screen was last built on: a save replays only its
  // own changes onto what's stored now (saveWeddingFields), so the other
  // person's edits made meanwhile aren't overwritten.
  const serverBase = useRef(undefined);
  const pendingWrite = useRef(null);

  // After a save lands with nothing newer waiting: show what was actually
  // stored (it may hold the other person's changes too), and build on it.
  const adoptWritten = useCallback((written) => {
    if (!written) return;
    const v = normalizeChecklist(written?.weddingChecklist ?? null);
    serverBase.current = v;
    const json = JSON.stringify(v);
    if (json === appliedJson.current) return;
    appliedJson.current = json;
    setList(v);
    try { localStorage.setItem(CACHE_KEY, json); } catch { /* ignore */ }
  }, []);

  const flushWrite = useCallback(() => {
    if (writeTimer.current) { clearTimeout(writeTimer.current); writeTimer.current = null; }
    const next = pendingWrite.current;
    if (!next || !ref) return;
    pendingWrite.current = null;
    const version = localEdits.current;
    saveWeddingFields(ref, { weddingChecklist: next }, serverBase.current === undefined ? {} : { weddingChecklist: serverBase.current })
      .catch(() => {}) // offline: the local cache still holds the edit
      .then((written) => {
        syncedEdits.current = Math.max(syncedEdits.current, version);
        if (syncedEdits.current === localEdits.current) adoptWritten(written);
      });
  }, [ref, adoptWritten]);

  useEffect(() => {
    if (!ref) return;
    return onSnapshot(ref, (snap) => {
      setLoaded(true);
      if (snap.metadata.hasPendingWrites) return; // our own write echoing back
      if (localEdits.current !== syncedEdits.current) return; // unsent edit wins
      const remote = normalizeChecklist(snap.exists() ? snap.data()?.weddingChecklist : null);
      serverBase.current = remote;
      const json = JSON.stringify(remote);
      if (json === appliedJson.current) return;
      appliedJson.current = json;
      setList(remote);
      try { localStorage.setItem(CACHE_KEY, json); } catch { /* ignore */ }
    }, () => setLoaded(true) /* offline — the cached list stands */);
  }, [ref]);

  // The last edit would otherwise die with the debounce timer when the page
  // unmounts or the app is backgrounded on the phone.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flushWrite(); };
    document.addEventListener('visibilitychange', onHide);
    return () => { document.removeEventListener('visibilitychange', onHide); flushWrite(); };
  }, [flushWrite]);

  const update = useCallback((updater) => {
    setList((prev) => {
      const base = prev || seedChecklist();
      const next = normalizeChecklist(typeof updater === 'function' ? updater(base) : updater);
      const json = JSON.stringify(next);
      appliedJson.current = json;
      try { localStorage.setItem(CACHE_KEY, json); } catch { /* ignore */ }
      localEdits.current += 1;
      pendingWrite.current = next;
      if (writeTimer.current) clearTimeout(writeTimer.current);
      writeTimer.current = setTimeout(flushWrite, 600);
      return next;
    });
  }, [flushWrite]);

  return { list, loaded, update };
}

/* One task, with its steps underneath.

   The steps are the breakdown — the actual things you do, in order — so they
   show by default while the task is open, and fold away once it's finished:
   a done task needs its heading, not its instructions. The step count opens
   them again either way. */
function ReadTask({ task, phaseId, done, onToggle, onToggleStep }) {
  const key = taskKey(phaseId, task.id);
  const checked = isDone(done, key);
  const [open, setOpen] = useState(null);
  const showSteps = task.steps.length > 0 && (open ?? !checked);
  const { complete, total } = stepProgress(phaseId, task, done);
  return (
    <li className={task.milestone ? styles.taskMilestone : styles.task}>
      <div className={styles.taskRow}>
        <label className={styles.taskLabel}>
          <input type="checkbox" className={styles.checkbox} checked={checked} onChange={() => onToggle(key)} />
          <span className={styles.taskBody}>
            <span className={checked ? styles.taskTextDone : styles.taskText}>{task.text}</span>
            {task.note && !checked && <span className={styles.taskNote}>{task.note}</span>}
          </span>
        </label>
        {total > 0 && (
          <button
            type="button"
            className={styles.stepsToggle}
            aria-expanded={showSteps}
            title={showSteps ? 'Hide the steps' : 'Show the steps'}
            onClick={() => setOpen(!showSteps)}
          >
            <span className={complete === total ? styles.stepCountDone : styles.stepCount}>{complete}/{total} steps</span>
            <span aria-hidden="true">{showSteps ? '▾' : '▸'}</span>
          </button>
        )}
      </div>
      {showSteps && (
        <ol className={styles.steps}>
          {task.steps.map((step, i) => {
            const on = stepDone(done, phaseId, task, step.id);
            return (
              <li key={step.id} className={styles.step}>
                <label className={styles.stepLabel}>
                  <input
                    type="checkbox"
                    className={styles.stepCheckbox}
                    checked={on}
                    onChange={() => onToggleStep(step.id)}
                    aria-label={`Step ${i + 1}: ${step.text}`}
                  />
                  <span className={styles.stepNum}>{i + 1}.</span>
                  <span className={on ? styles.stepTextDone : styles.stepText}>{step.text}</span>
                </label>
              </li>
            );
          })}
        </ol>
      )}
    </li>
  );
}

/* One task, open for editing.

   The fields are uncontrolled and commit on blur rather than on every
   keystroke: the stored shape trims its strings, and rewriting state per
   character would eat the space the moment you typed it. */
function EditTask({ task, first, last, onChange, onRemove, onMove, onAddStep, onChangeStep, onRemoveStep }) {
  return (
    <li className={styles.editTask}>
      <div className={styles.editFields}>
        <input
          className={styles.editText}
          defaultValue={task.text}
          placeholder="What has to happen"
          aria-label="Task"
          onBlur={(e) => onChange({ text: e.target.value })}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } }}
        />
        <input
          className={styles.editNote}
          defaultValue={task.note}
          placeholder="Note (optional)"
          aria-label="Note"
          onBlur={(e) => onChange({ note: e.target.value })}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } }}
        />
        {task.steps.length > 0 && (
          <ol className={styles.editSteps}>
            {task.steps.map((step, i) => (
              <li key={step.id} className={styles.editStep}>
                <span className={styles.stepNum}>{i + 1}.</span>
                <input
                  className={styles.editStepText}
                  defaultValue={step.text}
                  placeholder="Step"
                  aria-label={`Step ${i + 1}`}
                  onBlur={(e) => onChangeStep(step.id, { text: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } }}
                />
                <button
                  type="button"
                  className={`${styles.iconBtnSmall} ${styles.iconBtnDanger}`}
                  title={`Delete step ${i + 1}`}
                  onClick={() => onRemoveStep(step.id)}
                >×</button>
              </li>
            ))}
          </ol>
        )}
        <button type="button" className={styles.addStep} onClick={onAddStep}>+ Add step</button>
      </div>
      <div className={styles.editTools}>
        <label className={styles.milestoneToggle} title="Mark as a milestone">
          <input
            type="checkbox"
            checked={task.milestone}
            onChange={(e) => onChange({ milestone: e.target.checked })}
          />
          Key
        </label>
        <button type="button" className={styles.iconBtn} title="Move up" disabled={first} onClick={() => onMove(-1)}>↑</button>
        <button type="button" className={styles.iconBtn} title="Move down" disabled={last} onClick={() => onMove(1)}>↓</button>
        <button
          type="button"
          className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
          title={`Delete “${task.text || 'this task'}”`}
          onClick={onRemove}
        >×</button>
      </div>
    </li>
  );
}

export function WeddingChecklist() {
  const space = useWeddingSpace();
  const { list, loaded, update } = useChecklist(space?.ref);
  const [hideDone, setHideDone] = useState(false);
  const [editing, setEditing] = useState(false);
  const [collapsed, setCollapsed] = useState({});

  const safe = useMemo(() => list || normalizeChecklist(null), [list]);
  const { phases, done } = safe;
  const progress = useMemo(() => overallProgress(safe), [safe]);
  const next = useMemo(() => nextUp(safe), [safe]);

  // Editing shows everything: a collapsed or hidden phase is one you can't fix.
  const isCollapsed = (phase) => {
    if (editing) return false;
    const explicit = collapsed[phase.id];
    if (explicit !== undefined) return explicit;
    return phaseProgress(phase, done).finished;
  };

  function handleRestore() {
    if (!window.confirm('Put the original checklist back? Tasks you added are removed, and edits to the built-in ones are undone. Ticks that still match a task are kept.')) return;
    update((l) => restoreSeed(l));
    // The edit fields are uncontrolled, so unmount them rather than leave the
    // old text sitting in the DOM.
    setEditing(false);
  }

  function handleRemoveTask(phase, task) {
    if (!window.confirm(`Delete “${task.text || 'this task'}”?`)) return;
    update((l) => removeTask(l, phase.id, task.id));
  }

  function handleRemovePhase(phase) {
    const n = phase.tasks.length;
    const warning = n
      ? `Delete “${phase.title || 'this section'}” and its ${n} task${n === 1 ? '' : 's'}?`
      : `Delete “${phase.title || 'this section'}”?`;
    if (window.confirm(warning)) update((l) => removePhase(l, phase.id));
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.progressCard}>
        <div className={styles.progressTop}>
          <div>
            <div className={styles.progressCount}>{progress.complete} of {progress.total} done</div>
            {next ? (
              <div className={styles.nextUp}>
                Next up: <strong>{next.text}</strong>
                {next.nextStep && (
                  <div className={styles.nextStep}>
                    Step {next.nextStep.number} of {next.nextStep.of}: {next.nextStep.text}
                  </div>
                )}
              </div>
            ) : (
              <div className={styles.nextUp}>
                {progress.total ? 'Everything is ticked off. Go get married.' : 'The list is empty. Add a section to start one.'}
              </div>
            )}
          </div>
          <div className={styles.progressPct}>{progress.pct}%</div>
        </div>
        <div className={styles.bar}>
          <div className={styles.barFill} style={{ width: `${progress.pct}%` }} />
        </div>
        <div className={styles.toolRow}>
          {!editing && (
            <label className={styles.hideDone}>
              <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} />
              Hide what’s done
            </label>
          )}
          <div className={styles.toolSpacer} />
          {editing && (
            <button type="button" className={styles.btn} onClick={handleRestore}>Restore original list</button>
          )}
          <button
            type="button"
            className={editing ? styles.btnPrimary : styles.btn}
            onClick={() => { setEditing((e) => !e); setHideDone(false); }}
          >{editing ? 'Done editing' : 'Edit list'}</button>
        </div>
      </div>

      {editing && (
        <p className={styles.editHint}>
          Editing the wording keeps a task or step ticked — ticks follow the item, not the words.
          Deleting one removes its tick too. Adding a step to a finished task reopens it.
        </p>
      )}

      {phases.map((phase, pi) => {
        const { complete, total, finished } = phaseProgress(phase, done);
        const folded = isCollapsed(phase);
        const tasks = hideDone && !editing
          ? phase.tasks.filter((t) => !isDone(done, taskKey(phase.id, t.id)))
          : phase.tasks;
        if (hideDone && !editing && tasks.length === 0) return null;

        return (
          <section key={phase.id} className={styles.phase}>
            {editing ? (
              <div className={styles.editPhaseHead}>
                <input
                  className={styles.editPhaseTitle}
                  defaultValue={phase.title}
                  placeholder="Section name"
                  aria-label="Section name"
                  onBlur={(e) => update((l) => updatePhase(l, phase.id, { title: e.target.value }))}
                />
                <input
                  className={styles.editPhaseWhen}
                  defaultValue={phase.when}
                  placeholder="Timing (optional)"
                  aria-label="Timing"
                  onBlur={(e) => update((l) => updatePhase(l, phase.id, { when: e.target.value }))}
                />
                <button
                  type="button" className={styles.iconBtn} title="Move section up"
                  disabled={pi === 0} onClick={() => update((l) => movePhase(l, phase.id, -1))}
                >↑</button>
                <button
                  type="button" className={styles.iconBtn} title="Move section down"
                  disabled={pi === phases.length - 1} onClick={() => update((l) => movePhase(l, phase.id, 1))}
                >↓</button>
                <button
                  type="button" className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
                  title="Delete section" onClick={() => handleRemovePhase(phase)}
                >×</button>
              </div>
            ) : (
              <button
                type="button"
                className={styles.phaseHead}
                aria-expanded={!folded}
                onClick={() => setCollapsed((c) => ({ ...c, [phase.id]: !folded }))}
              >
                <span className={styles.caret} aria-hidden="true">{folded ? '▸' : '▾'}</span>
                <span className={styles.phaseTitle}>{phase.title}</span>
                {phase.when && <span className={styles.phaseWhen}>{phase.when}</span>}
                <span className={finished ? styles.phaseCountDone : styles.phaseCount}>{complete}/{total}</span>
              </button>
            )}

            {!folded && (
              <ul className={styles.tasks}>
                {editing
                  ? phase.tasks.map((task, ti) => (
                    <EditTask
                      key={task.id}
                      task={task}
                      first={ti === 0}
                      last={ti === phase.tasks.length - 1}
                      onChange={(patch) => update((l) => updateTask(l, phase.id, task.id, patch))}
                      onMove={(d) => update((l) => moveTask(l, phase.id, task.id, d))}
                      onRemove={() => handleRemoveTask(phase, task)}
                      onAddStep={() => update((l) => addStep(l, phase.id, task.id, { text: '' }))}
                      onChangeStep={(stepId, patch) => update((l) => updateStep(l, phase.id, task.id, stepId, patch))}
                      onRemoveStep={(stepId) => update((l) => removeStep(l, phase.id, task.id, stepId))}
                    />
                  ))
                  : tasks.map((task) => (
                    <ReadTask
                      key={task.id}
                      task={task}
                      phaseId={phase.id}
                      done={done}
                      onToggle={(key) => update((l) => toggleTask(l, key))}
                      onToggleStep={(stepId) => update((l) => toggleStep(l, phase.id, task.id, stepId))}
                    />
                  ))}
                {editing && (
                  <li>
                    <button
                      type="button"
                      className={styles.addRow}
                      onClick={() => update((l) => addTask(l, phase.id, { text: '' }))}
                    >+ Add task</button>
                  </li>
                )}
              </ul>
            )}
          </section>
        );
      })}

      {editing && (
        <button
          type="button"
          className={styles.addPhase}
          onClick={() => update((l) => addPhase(l, { title: 'New section' }))}
        >+ Add section</button>
      )}

      {!loaded && !list && <p className={styles.footnote}>Loading…</p>}
      {!editing && phases.length > 0 && (
        <p className={styles.footnote}>
          {totalTasks(phases)} tasks, {totalSteps(phases)} steps. Ticking a task ticks all its steps; ticking the last step finishes the task.
          Saved as you go, and synced to your phone.
        </p>
      )}
    </div>
  );
}
