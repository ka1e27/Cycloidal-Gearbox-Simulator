// One store for the whole session: React context + reducer, persisted to localStorage (try/catch everywhere).

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  getCalcClient,
  type AdvisorProgress,
  type AdvisorResult,
  type ArmInputs,
  type ArmResult,
  type CalcJob,
  type GearboxInputs,
  type SolverResult,
} from '../calc';
import {
  armToggle,
  clampAdvisorOptions,
  computeArmResult,
  defaultAdvisorOptions,
  defaultSession,
  effectiveInputs,
  exportSession,
  gearboxOf,
  importSession,
  loadSession,
  loadsFromArm,
  locksOf,
  ownGet,
  reconcileSession,
  revertUndo,
  saveSession,
  storedDxfOptions,
  writeDxfOptions,
  slotExists,
  undoEntryFor,
  waitsForArm,
  clearSavedSession,
  type AdvisorUiOptions,
  type Session,
  type Slot,
  type ThemePref,
  type UndoEntry,
  CUSTOM,
} from './session';
import { MORE_SECTIONS, type SectionId, type StageTab, type WorkbenchState } from './workbench/wbState';
import { nextStep, record, redo, startTimeline, undo, type Timeline } from './history';
import { toEngineLocks, type AdvisorLockState } from './advisorLocks';
import { ratioPlanFor } from './motorUi';
import { makeU, type U, type UnitPrefs } from './units';

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

type Action =
  | { type: 'wb'; patch: Partial<WorkbenchState> }
  /** Select the Arm item, Custom or a joint; a gearbox slot (cycloidal joint or Custom) also becomes the selected slot */
  | { type: 'wbSelect'; sel: string }
  | { type: 'wbOpen'; id: SectionId; open: boolean }
  | { type: 'theme'; theme: ThemePref }
  | { type: 'pose'; pose: Session['armPose'] }
  | { type: 'poseView'; value: Session['poseView'] }
  | { type: 'units'; units: UnitPrefs }
  | { type: 'select'; slot: Slot }
  | { type: 'arm'; fn: (a: ArmInputs) => ArmInputs }
  | { type: 'gearbox'; slot: Slot; fn: (g: GearboxInputs) => GearboxInputs }
  | { type: 'useArm'; joint: string; value: boolean }
  | { type: 'advisorOpts'; patch: Partial<AdvisorUiOptions> }
  | { type: 'locks'; slot: Slot; fn: (l: AdvisorLockState) => AdvisorLockState }
  /** A hint has been seen or a guide step done (`seen: false` forgets it, so it shows again) */
  | { type: 'hint'; key: string; seen?: boolean }
  | { type: 'replace'; session: Session }
  | { type: 'reset' };

/** The session reducer (exported for tests). Per-joint actions for a joint that no longer exists are ignored. */
export function sessionReducer(s: Session, a: Action): Session {
  switch (a.type) {
    case 'wb': {
      const keys = Object.keys(a.patch) as (keyof WorkbenchState)[];
      if (keys.every((k) => s.wb[k] === a.patch[k])) return s;
      // a view the user picks stays: there is nothing to go back to any more
      const backTo = a.patch.stage ? null : s.wb.backTo;
      return { ...s, wb: { ...s.wb, backTo, ...a.patch } };
    }
    case 'wbSelect': {
      const isJoint = s.arm.joints.some((j) => j.id === a.sel);
      if (a.sel !== 'arm' && a.sel !== CUSTOM && !isJoint) return s;
      const cyc = a.sel === CUSTOM || s.arm.joints.some((j) => j.id === a.sel && j.drive === 'cycloidal');
      const selected = cyc ? a.sel : s.selected;
      if (s.wb.sel === a.sel && s.selected === selected) return s;
      const wb = { ...s.wb, sel: a.sel };
      if (a.sel === CUSTOM && (wb.stage === '3d' || wb.stage === 'schematic')) { wb.backTo = wb.stage; wb.stage = 'disc'; }
      else if (a.sel !== CUSTOM && wb.backTo) { if (wb.stage === 'disc') wb.stage = wb.backTo; wb.backTo = null; }
      return { ...s, selected, wb };
    }
    case 'wbOpen': {
      // opening a specialist section also unfolds the group it sits in
      const more = a.open && MORE_SECTIONS.includes(a.id) ? true : s.wb.more;
      return !!s.wb.open[a.id] === a.open && more === s.wb.more ? s
        : { ...s, wb: { ...s.wb, more, open: { ...s.wb.open, [a.id]: a.open } } };
    }
    case 'theme': return { ...s, theme: a.theme };
    case 'pose': return s.armPose === a.pose ? s : { ...s, armPose: a.pose };
    case 'poseView': return s.poseView === a.value ? s : { ...s, poseView: a.value };
    case 'units': return { ...s, units: a.units };
    case 'select': return { ...s, selected: a.slot };
    // Editing the arm can add or remove joints: keep the per-joint gearbox / advisor state in step with it.
    case 'arm': return reconcileSession({ ...s, arm: a.fn(s.arm) });
    // a late update (an Undo toast, a background fit, a stale closure) for a removed joint must not leave an orphan entry
    // behind that a later joint with the same id would inherit
    case 'gearbox': return slotExists(s, a.slot) ? { ...s, gearboxes: { ...s.gearboxes, [a.slot]: a.fn(gearboxOf(s, a.slot)) } } : s;
    case 'useArm': return s.arm.joints.some((j) => j.id === a.joint) ? { ...s, useArmLoads: { ...s.useArmLoads, [a.joint]: a.value } } : s;
    case 'advisorOpts': return { ...s, advisor: { ...s.advisor, ...a.patch } };
    case 'locks': return slotExists(s, a.slot) ? { ...s, advisorLocks: { ...s.advisorLocks, [a.slot]: a.fn(locksOf(s, a.slot)) } } : s;
    case 'hint': {
      const seen = a.seen ?? true;
      if (!!s.hintsSeen[a.key] === seen) return s;
      const { [a.key]: _, ...rest } = s.hintsSeen;
      return { ...s, hintsSeen: seen ? { ...rest, [a.key]: true } : rest };
    }
    case 'replace': return a.session;
    case 'reset': {
      const d = defaultSession();
      return reconcileSession({ ...d, theme: s.theme, units: s.units, hintsSeen: s.hintsSeen, wb: s.wb, armPose: s.armPose, poseView: s.poseView });
    }
    default: return s;
  }
}

type Step =
  /** `auto`: a background job finishing an earlier step, not a step of its own. `name`, `dxf`: see Snapshot in history.ts. */
  | { type: 'do'; action: Action; at: number; auto?: boolean; name?: string; dxf?: unknown }
  | { type: 'undo' | 'redo'; dxf: unknown };

/** The session with the designs to go back and forward to (exported for tests) */
export function timelineReducer(t: Timeline, s: Step): Timeline {
  if (s.type !== 'do') return s.type === 'undo' ? undo(t, s.dxf) : redo(t, s.dxf);
  return record(t, sessionReducer(t.now, s.action), s);
}

// ---------------------------------------------------------------------------
// Advisor run state (lives in the store so it survives switching tabs)
// ---------------------------------------------------------------------------

export interface AdvisorRun {
  status: 'idle' | 'running' | 'done';
  slot: Slot | null;
  progress: AdvisorProgress | null;
  result: AdvisorResult | null;
  /** JSON of the inputs + options the result was computed for, to flag stale results */
  key: string;
  /** Options and inputs used for the run */
  usedTarget: number;
}

/** Tag of the messages about a change of the design, its undo and its redo: only the latest one shows */
const STEP = 'step';

const idleRun: AdvisorRun = { status: 'idle', slot: null, progress: null, result: null, key: '', usedTarget: 0.85 };

export type ToastKind = 'info' | 'success' | 'error';
/** A button on a toast (e.g. "Undo"). */
export interface ToastAction { label: string; run: () => void }
/** `tag`: a new message with the same tag takes the place of the old one */
export interface Toast { id: number; kind: ToastKind; text: string; action?: ToastAction; tag?: string }

/** Shoulder bolt sizes the advisor searches: inch when lengths show in inches, else metric. */
export function shoulderSystemFor(units: { length?: string } | undefined): 'metric' | 'inch' {
  return units?.length === 'in' ? 'inch' : 'metric';
}

export function advisorKey(inputs: GearboxInputs, opts: AdvisorUiOptions, locks?: unknown): string {
  // discShare is ignored by the advisor; Treq/Tdes matter. `locks` is what the advisor was given (toEngineLocks).
  const { discShare: _ignored, ...rest } = inputs;
  void _ignored;
  return JSON.stringify([rest, opts, locks ?? null]);
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

interface StoreValue {
  state: Session;
  dispatch: (a: Action) => void;
  /** Unit helpers bound to the chosen display units */
  u: U;
  arm: ArmResult;
  /** Inputs actually checked for a slot (arm torques applied when the toggle is on). */
  effective: (slot: Slot) => GearboxInputs;
  fromArm: (slot: Slot) => boolean;
  /** Select a gearbox slot (a cycloidal joint or Custom) in the workbench. */
  select: (slot: Slot) => void;
  /** Select the Arm item ('arm'), Custom or any joint in the workbench. */
  selectItem: (sel: string) => void;
  setStage: (tab: StageTab) => void;
  patchWb: (patch: Partial<WorkbenchState>) => void;
  /** Open or close one inspector section (remembered per section). */
  setSectionOpen: (id: SectionId, open: boolean) => void;
  /** Open a section and bring it into view (switches to the Details tab on narrow screens). `sel` selects first. */
  openSection: (id: SectionId, sel?: string) => void;
  /** Last minimum-size solver result per slot (kept while the app is open, not saved) with the inputs key it was run for */
  solverMemo: Record<Slot, { res: SolverResult; key: string }>;
  rememberSolver: (slot: Slot, res: SolverResult, key: string) => void;
  /** The last openSection request, for the inspector to scroll to (n increments on every request) */
  jump: { id: SectionId; n: number } | null;
  updateArm: (fn: (a: ArmInputs) => ArmInputs) => void;
  /** `auto`: a background job finishing an earlier change, so undo treats the two as one */
  updateGearbox: (slot: Slot, fn: (g: GearboxInputs) => GearboxInputs, auto?: boolean) => void;
  /** Change the advisor lock state of a joint */
  updateLocks: (slot: Slot, fn: (l: AdvisorLockState) => AdvisorLockState) => void;
  storageOk: boolean;
  resolvedTheme: 'light' | 'dark';
  advisorRun: AdvisorRun;
  /** Run the advisor. `change` first edits the lock state (e.g. "unlock D") and the run uses the edited state. */
  runAdvisor: (slot: Slot, change?: (l: AdvisorLockState) => AdvisorLockState) => void;
  cancelAdvisor: () => void;
  toasts: Toast[];
  notify: (kind: ToastKind, text: string, action?: ToastAction, tag?: string) => void;
  /** What the next undo and redo are about ("the pin circle of J2 shoulder pitch"), or null when there is nothing to undo / redo */
  canUndo: string | null;
  canRedo: string | null;
  /** One step back or forward in the design. Shows the joint it happened to and says what changed. */
  undo: () => void;
  redo: () => void;
  /** Make one change that replaces a lot at once, and show `message` with an Undo button. */
  undoable: (message: string, change: () => void) => void;
  /**
   * The same for a slot's gearbox inputs (a fix, an advisor design, the recommended ratio). Its Undo button also works
   * after other values have been changed: it brings back only what this change replaced.
   */
  applyGearboxChange: (slot: Slot, fn: (g: GearboxInputs) => GearboxInputs, message: string) => void;
  /** Undo the last applyGearboxChange (no-op when there is none). */
  undoLast: () => void;
  dismissToast: (id: number) => void;
  exportJson: () => void;
  importJson: (text: string) => void;
  resetAll: () => void;
}

const Ctx = createContext<StoreValue | null>(null);

export function useStore(): StoreValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('StoreProvider missing');
  return v;
}

/** An empty id-keyed map without a prototype (an id such as "constructor" reads nothing, "__proto__" stays a key). */
function emptyMemo<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}
/** A copy of an id-keyed map with one entry set. */
function withEntry<T>(m: Record<string, T>, key: string, value: T): Record<string, T> {
  const n = Object.assign(emptyMemo<T>(), m);
  n[key] = value;
  return n;
}
/** A copy of an id-keyed map without the keys `drop` says to drop (the same object when nothing goes). */
function without<T>(m: Record<string, T>, drop: (key: string) => boolean): Record<string, T> {
  const gone = Object.keys(m).filter(drop);
  if (!gone.length) return m;
  const n = Object.assign(emptyMemo<T>(), m);
  for (const k of gone) delete n[k];
  return n;
}

function systemPrefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [time, send] = useReducer(timelineReducer, undefined, () => startTimeline(loadSession()));
  const state = time.now;
  const timeRef = useRef(time);
  timeRef.current = time;
  const dispatch = useCallback((action: Action) => send({ type: 'do', action, at: Date.now() }), []);
  const [storageOk, setStorageOk] = useState(true);
  const [sysDark, setSysDark] = useState(systemPrefersDark);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [advisorRun, setAdvisorRun] = useState<AdvisorRun>(idleRun);
  const stateRef = useRef(state);
  stateRef.current = state;
  const advisorRunRef = useRef(advisorRun);
  advisorRunRef.current = advisorRun;
  const toastId = useRef(1);
  const jobRef = useRef<CalcJob<AdvisorResult> | null>(null);
  // Bumped by Import and Reset: results of work started before (a solver run still in flight) are dropped on arrival
  const [epoch, setEpoch] = useState(0);
  const epochRef = useRef(0);

  // Persist (debounced)
  useEffect(() => {
    const t = window.setTimeout(() => setStorageOk(saveSession(state)), 250);
    return () => window.clearTimeout(t);
  }, [state]);

  // Theme: follow the OS unless the user picked one
  useEffect(() => {
    let mq: MediaQueryList | null = null;
    try {
      mq = window.matchMedia('(prefers-color-scheme: dark)');
    } catch {
      return;
    }
    const on = () => setSysDark(mq!.matches);
    mq.addEventListener('change', on);
    return () => mq!.removeEventListener('change', on);
  }, []);
  const resolvedTheme: 'light' | 'dark' = state.theme === 'system' ? (sysDark ? 'dark' : 'light') : state.theme;
  useEffect(() => {
    const el = document.documentElement;
    if (state.theme === 'system') el.removeAttribute('data-theme');
    else el.setAttribute('data-theme', state.theme);
  }, [state.theme]);

  const arm = useMemo(() => computeArmResult(state.arm), [state.arm]);
  const u = useMemo(() => makeU(state.units), [state.units]);

  const effective = useCallback((slot: Slot) => effectiveInputs(state, slot, arm), [arm, state]);
  const fromArm = useCallback((slot: Slot) => loadsFromArm(state, slot, arm), [arm, state]);

  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  // Toasts takes each message away again after a while
  const notify = useCallback((kind: ToastKind, text: string, action?: ToastAction, tag?: string) => {
    const id = toastId.current++;
    setToasts((t) => [...t.filter((x) => !tag || x.tag !== tag).slice(-2), { id, kind, text, ...(action ? { action } : {}), ...(tag ? { tag } : {}) }]);
  }, []);

  // The Undo button on the message of an applied fix, advisor design, recommended ratio or clearance. It reverts only the
  // fields that change touched (a field edited again since keeps the newer value).
  const undoRef = useRef<(UndoEntry & { id: number; step: number }) | null>(null);
  const undoId = useRef(0);
  const forgetUndo = useCallback(() => {
    undoRef.current = null;
    setToasts((t) => t.filter((x) => !x.action));
  }, []);
  // one step back or forward: the design changes, the view stays, and the joint it happened to is shown
  const travel = useCallback((kind: 'undo' | 'redo') => {
    const t = timeRef.current;
    const what = nextStep(t, kind);
    const to = kind === 'undo' ? t.past[t.past.length - 1] : t.future[0];
    if (!what || !to) return;
    send({ type: kind, dxf: storedDxfOptions() });
    if ('dxf' in to) writeDxfOptions((to.dxf ?? null) as Parameters<typeof writeDxfOptions>[0]);
    forgetUndo();
    if (what.item && what.item !== t.now.wb.sel) dispatch({ type: 'wbSelect', sel: what.item });
    notify('info', `${kind === 'undo' ? 'Undone' : 'Redone'}: ${what.text}.`, undefined, STEP);
  }, [dispatch, forgetUndo, notify]);
  const undoStep = useCallback(() => travel('undo'), [travel]);
  const redoStep = useCallback(() => travel('redo'), [travel]);
  const undoable = useCallback((message: string, change: () => void) => {
    const step = timeRef.current.n + 1;
    change();
    notify('success', message, {
      label: 'Undo',
      run: () => {
        const n = timeRef.current.n;
        if (n === step) travel('undo');
        else notify('info', n < step ? 'Nothing to undo.' : 'You changed more since then. The Undo button at the top goes back one step at a time.', undefined, STEP);
      },
    }, STEP);
  }, [notify, travel]);

  const undoLast = useCallback(() => {
    const u = undoRef.current;
    if (!u) return;
    forgetUndo();
    // nothing else changed since: a step back, so that it can be redone
    if (timeRef.current.n === u.step) { travel('undo'); return; }
    const s = stateRef.current;
    if (!slotExists(s, u.slot)) {
      notify('info', 'Nothing to undo: that joint has been removed.', undefined, STEP);
      return;
    }
    const r = revertUndo(gearboxOf(s, u.slot), u);
    if (!r.reverted.length) {
      notify('info', 'Nothing to undo: those values have been changed again since.', undefined, STEP);
      return;
    }
    dispatch({ type: 'gearbox', slot: u.slot, fn: (g) => revertUndo(g, u).next });
    notify('info', r.kept.length ? 'Undone, except the values you changed again since.' : 'Undone: the previous values are back.', undefined, STEP);
  }, [dispatch, notify, forgetUndo, travel]);
  const applyGearboxChange = useCallback((slot: Slot, fn: (g: GearboxInputs) => GearboxInputs, message: string) => {
    const s = stateRef.current;
    if (!slotExists(s, slot)) return;
    const before = gearboxOf(s, slot);
    const id = ++undoId.current;
    undoRef.current = { ...undoEntryFor(slot, before, fn(before)), id, step: timeRef.current.n + 1 };
    dispatch({ type: 'gearbox', slot, fn });
    notify('success', message, {
      label: 'Undo',
      run: () => { if (undoRef.current?.id === id) undoLast(); },
    }, STEP);
  }, [dispatch, notify, undoLast]);

  const [jump, setJump] = useState<{ id: SectionId; n: number } | null>(null);
  // keyed by joint id: a null-prototype map, so no id ever reads an Object.prototype member
  const [solverMemo, setSolverMemo] = useState<Record<Slot, { res: SolverResult; key: string }>>(emptyMemo);
  const rememberSolver = useCallback((slot: Slot, res: SolverResult, key: string) => {
    // a run started before the last Import / Reset belongs to the old session
    if (epoch !== epochRef.current || !slotExists(stateRef.current, slot)) return;
    setSolverMemo((m) => withEntry(m, slot, { res, key }));
  }, [epoch]);
  const newEpoch = useCallback(() => {
    epochRef.current += 1;
    setEpoch(epochRef.current);
  }, []);
  const select = useCallback((slot: Slot) => dispatch({ type: 'wbSelect', sel: slot }), [dispatch]);
  const selectItem = useCallback((sel: string) => dispatch({ type: 'wbSelect', sel }), [dispatch]);
  const setStage = useCallback((stage: StageTab) => dispatch({ type: 'wb', patch: { stage } }), [dispatch]);
  const patchWb = useCallback((patch: Partial<WorkbenchState>) => dispatch({ type: 'wb', patch }), [dispatch]);
  const setSectionOpen = useCallback((id: SectionId, open: boolean) => dispatch({ type: 'wbOpen', id, open }), [dispatch]);
  const openSection = useCallback((id: SectionId, sel?: string) => {
    if (sel) dispatch({ type: 'wbSelect', sel });
    dispatch({ type: 'wbOpen', id, open: true });
    dispatch({ type: 'wb', patch: { mobile: 'details' } });
    setJump((j) => ({ id, n: (j?.n ?? 0) + 1 }));
  }, [dispatch]);
  const updateArm = useCallback((fn: (a: ArmInputs) => ArmInputs) => dispatch({ type: 'arm', fn }), [dispatch]);
  const updateGearbox = useCallback((slot: Slot, fn: (g: GearboxInputs) => GearboxInputs, auto?: boolean) => {
    send({ type: 'do', action: { type: 'gearbox', slot, fn }, at: Date.now(), ...(auto ? { auto } : {}) });
  }, []);

  const updateLocks = useCallback(
    (slot: Slot, fn: (l: AdvisorLockState) => AdvisorLockState) => dispatch({ type: 'locks', slot, fn }), [dispatch]);

  const cancelAdvisor = useCallback(() => {
    jobRef.current?.cancel();
    jobRef.current = null;
    setAdvisorRun((r) => (r.status === 'running' ? { ...r, status: r.result ? 'done' : 'idle', progress: null } : r));
  }, []);

  const runAdvisor = useCallback((slot: Slot, change?: (l: AdvisorLockState) => AdvisorLockState) => {
    const s = stateRef.current;
    if (!slotExists(s, slot)) return;
    const armNow = computeArmResult(s.arm);
    if (waitsForArm(s, slot, armNow)) return; // the panel says which value of the arm to fix first
    jobRef.current?.cancel();
    const inputs = effectiveInputs(s, slot, armNow);
    const o = s.advisor;
    // out-of-range search limits show an inline error; the run uses what a reload would give back
    const oc = clampAdvisorOptions(o);
    const lockState = change ? change(locksOf(s, slot)) : locksOf(s, slot);
    if (change) dispatch({ type: 'locks', slot, fn: () => lockState });
    // ratio mode "from motor": only the motor-feasible Zp are searched (Addition 8)
    const plan = ratioPlanFor(s.arm.joints.find((j) => j.id === slot), inputs, lockState);
    const engine = toEngineLocks(lockState, inputs, plan.mode === 'motor' ? plan.zps : null);
    const { locks, ratioVary, zpSet } = engine;
    const shoulderSystem = shoulderSystemFor(s.units);
    const key = advisorKey(inputs, o, inputs.outerPin.construction === 'shoulderBolt' || inputs.outerPin.construction === 'standoff' ? { ...engine, shoulderSystem } : engine);
    setAdvisorRun((r) => ({ ...r, status: 'running', slot, progress: null, usedTarget: oc.target }));
    const job = getCalcClient().advise(
      inputs,
      { target: oc.target, ratioVary, zpSet, locks, Dmin: oc.Dmin, Dmax: oc.Dmax, minPinClearance: oc.minPinClearance, altWindowMm: oc.altWindowMm, shoulderSystem },
      (p) => setAdvisorRun((r) => (jobRef.current === job ? { ...r, progress: p } : r)),
    );
    jobRef.current = job;
    void job.promise.then((res) => {
      if (jobRef.current !== job) return; // superseded or cancelled
      jobRef.current = null;
      if (res.cancelled) {
        setAdvisorRun((r) => ({ ...r, status: r.result ? 'done' : 'idle', progress: null }));
        return;
      }
      setAdvisorRun({ status: 'done', slot, progress: null, result: res, key, usedTarget: oc.target });
    });
  }, [dispatch]);

  useEffect(() => () => { jobRef.current?.cancel(); }, []);

  // A removed joint takes its advisor run (cancelled if it is still running) and its solver result with it, so a joint
  // added later under the same id starts clean.
  const jointIds = state.arm.joints.map((j) => j.id).join('\u0000');
  useEffect(() => {
    const ids = new Set(stateRef.current.arm.joints.map((j) => j.id));
    const gone = (slot: Slot | null) => slot != null && slot !== CUSTOM && !ids.has(slot);
    setSolverMemo((m) => without(m, gone));
    if (gone(advisorRunRef.current.slot)) {
      if (advisorRunRef.current.status === 'running') {
        jobRef.current?.cancel();
        jobRef.current = null;
      }
      setAdvisorRun(idleRun);
    }
  }, [jointIds]);

  const exportJson = useCallback(() => {
    try {
      // the DXF export settings travel with the design
      const blob = new Blob([exportSession(stateRef.current, storedDxfOptions())], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'cycloidal-gearbox-session.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      notify('success', 'Session exported as cycloidal-gearbox-session.json');
    } catch {
      notify('error', 'Could not create the download in this browser.');
    }
  }, [notify]);

  const importJson = useCallback((text: string) => {
    const out = importSession(text, stateRef.current);
    if (!out.ok) {
      notify('error', out.error);
      return;
    }
    // nothing from the old session may land in the new one: a running advisor, a solver run in flight, an Undo
    jobRef.current?.cancel();
    jobRef.current = null;
    forgetUndo();
    newEpoch();
    const done = out.issues.length ? `Imported, but some values need attention. ${out.issues.slice(0, 2).join(' ')}` : 'Session imported.';
    undoable(done, () => {
      // a file that carries DXF settings brings them along; an older file without them leaves the current ones
      send({ type: 'do', action: { type: 'replace', session: out.session }, at: Date.now(), name: 'the import', ...(out.dxfOptions ? { dxf: storedDxfOptions() } : {}) });
      if (out.dxfOptions) writeDxfOptions(out.dxfOptions);
    });
    setAdvisorRun(idleRun);
    setSolverMemo(emptyMemo());
  }, [notify, undoable, forgetUndo, newEpoch]);

  const resetAll = useCallback(() => {
    jobRef.current?.cancel();
    jobRef.current = null;
    forgetUndo();
    newEpoch();
    undoable('Everything is back to the default values.', () => {
      send({ type: 'do', action: { type: 'reset' }, at: Date.now(), name: 'the reset', dxf: storedDxfOptions() });
      clearSavedSession();
      writeDxfOptions(null);
    });
    setAdvisorRun(idleRun);
    setSolverMemo(emptyMemo());
  }, [undoable, forgetUndo, newEpoch]);

  const canUndo = useMemo(() => nextStep(time, 'undo')?.text ?? null, [time]);
  const canRedo = useMemo(() => nextStep(time, 'redo')?.text ?? null, [time]);
  const value = useMemo<StoreValue>(() => ({
    state, dispatch, u, arm, effective, fromArm, select, selectItem, setStage, patchWb, setSectionOpen, openSection, jump, solverMemo, rememberSolver,
    updateArm, updateGearbox, updateLocks, storageOk,
    resolvedTheme, advisorRun, runAdvisor, cancelAdvisor, toasts, notify, dismissToast, exportJson,
    importJson, resetAll, applyGearboxChange, undoLast, undoable, undo: undoStep, redo: redoStep, canUndo, canRedo,
  }), [applyGearboxChange, undoLast, undoable, undoStep, redoStep, canUndo, canRedo, dispatch, state, u, arm, effective, fromArm, select, selectItem, setStage, patchWb, setSectionOpen, openSection, jump, solverMemo, rememberSolver,
    updateArm, updateGearbox, updateLocks, storageOk, resolvedTheme,
    advisorRun, runAdvisor, cancelAdvisor, toasts, notify, dismissToast, exportJson, importJson, resetAll]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export { defaultAdvisorOptions };

/** Stored inputs of a slot with the arm torques applied when its toggle is on. Stable identity between renders. */
export function useEffectiveInputs(slot: Slot): GearboxInputs {
  const { state, arm } = useStore();
  const g = ownGet(state.gearboxes, slot);
  const flag = armToggle(state, slot);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => effectiveInputs(state, slot, arm), [g, flag, arm, slot]);
}

/** Unit helpers for the current display units. */
export function useU(): U {
  return useStore().u;
}
