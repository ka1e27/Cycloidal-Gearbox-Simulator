// Session model: everything the app remembers. Pure TypeScript (no React), so it is easy to test.

import {
  FALLBACK_PRESET,
  JOINT_IDS,
  PRESETS,
  closestPresetId,
  computeArm,
  defaultToleranceSpec,
  defaultArmInputs,
  defaultGearboxInputs,
  jointLabel,
  migrateOldTrialsDefaults,
  normalizeArmInputs,
  normalizeGearboxInputs,
  validateArmInputs,
  validateGearboxInputs,
  type ArmInputs,
  type ArmResult,
  type GearboxInputs,
  type JointId,
} from '../calc';
import { defaultLockState, normalizeLockState, type AdvisorLockState } from './advisorLocks';
import { plainError } from './plainError';
import { METRIC, normalizeUnits, type UnitPrefs } from './units';
import type { PoseMode } from './viz/armLayout';
import { VIEW_PRESETS, ZOOM_MAX, ZOOM_MIN } from './viz/view3d';
import { defaultWorkbench, normalizeWorkbench, workbenchFromStep, type WorkbenchState } from './workbench/wbState';

/** A gearbox slot: the id of a cycloidal joint of the arm (ArmJoint.id), or 'custom'. */
export type Slot = string;
export const CUSTOM: Slot = 'custom';
export type ThemePref = 'system' | 'light' | 'dark';

export const STORAGE_KEY = 'cgd.session.v1';
export const APP_ID = 'cycloidal-gearbox-designer';

export interface AdvisorUiOptions {
  target: number;
  /** Legacy (sessions from before the design-variable locks): true meant the ratio was free. The lock state is the source of truth now. */
  ratioVary: boolean;
  Dmin: number;
  Dmax: number;
  minPinClearance: number;
  altWindowMm: number;
}

/** Pose explorer display state. Angles in degrees keyed by joint id; a joint without one uses the ready pose. */
export interface PoseViewState {
  angles: Record<string, number>;
  /** Camera azimuth and elevation, degrees (0, 0 = side view) */
  az: number;
  el: number;
  /** Show the weight arrows */
  weights: boolean;
  /** The simple drawing instead of the detailed 3D model */
  plain?: true;
  /** The covers of the gearboxes are see-through */
  inside?: true;
  /** View zoom (0.25..8) and pan (px) on top of the fitted frame */
  zoom: number;
  px: number;
  py: number;
}
/** First load: the three-quarter view, so the arm reads as 3D (the weight arrows are in the view's Show menu). */
export const defaultPoseView = (): PoseViewState => ({ angles: {}, az: VIEW_PRESETS.iso.az, el: VIEW_PRESETS.iso.el, weights: false, zoom: 1, px: 0, py: 0 });
/** The first-load view of earlier versions (side view, arrows on): saved sessions still on it move to today's once. */
const OLD_DEFAULT_VIEW = { az: 0, el: 0, weights: true, zoom: 1, px: 0, py: 0 } as const;

/** Safe pose view state from anything. Angles wrapped to (-180, 180], camera clamped. */
export function normalizePoseView(raw: unknown): PoseViewState {
  const d = defaultPoseView();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return d;
  const r = raw as Record<string, unknown>;
  const f = (v: unknown, lo: number, hi: number, dflt: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt);
  const angles: Record<string, number> = {};
  if (r.angles && typeof r.angles === 'object' && !Array.isArray(r.angles)) {
    for (const [k, v] of Object.entries(r.angles as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && k.length <= 24) angles[k] = Math.max(-180, Math.min(180, v));
    }
  }
  return {
    angles, az: f(r.az, -180, 180, d.az), el: f(r.el, 0, 90, d.el), weights: typeof r.weights === 'boolean' ? r.weights : d.weights,
    ...(r.plain === true ? { plain: true } : {}), ...(r.inside === true ? { inside: true } : {}),
    zoom: f(r.zoom, ZOOM_MIN, ZOOM_MAX, d.zoom), px: f(r.px, -1e5, 1e5, d.px), py: f(r.py, -1e5, 1e5, d.py),
  };
}

export interface Session {
  version: 2;
  /**
   * Workbench layout: selection, stage tab, open inspector sections, panel sizes. Display only, never exported.
   * Replaces the old `step` (1..4) field, which old sessions still carry and is migrated on load.
   */
  wb: WorkbenchState;
  theme: ThemePref;
  /** Which pose the arm drawing shows. Display only: the torques always use the worst case. Not exported. */
  armPose: PoseMode;
  /** Pose explorer: joint angles, camera and toggles. Display only (the checks use the worst case). Not exported. */
  poseView: PoseViewState;
  /** Display units only. Everything stored in this session stays SI (mm, g, N, N*m, MPa). */
  units: UnitPrefs;
  arm: ArmInputs;
  /**
   * Stored gearbox inputs, keyed by joint id, plus the Custom slot. Torques here are the manual ones. A joint that
   * is switched to a servo keeps its entry (hidden), so switching back restores it; removing a joint deletes it.
   */
  gearboxes: Record<Slot, GearboxInputs>;
  /** Which SPEC preset a joint without a preset of its own (an added joint) started from. Joints J1..J4 use their own. */
  presetBase: Record<string, JointId>;
  /** "Loads from arm model" toggle per joint id (Custom is always manual). */
  useArmLoads: Record<string, boolean>;
  selected: Slot;
  advisor: AdvisorUiOptions;
  /** Design Advisor locks per joint id (and Custom): which variables are locked, and their values */
  advisorLocks: Record<Slot, AdvisorLockState>;
  /** Steps whose first-visit hint was dismissed */
  hintsSeen: Record<string, boolean>;
}

/** The cycloidal joints of the arm, in order: these are the joints that get a gearbox. */
export const gearboxJoints = (arm: ArmInputs) => arm.joints.filter((j) => j.drive === 'cycloidal');
/** Gearbox slots of the arm: its cycloidal joint ids in order, then Custom. */
export const slotsOfArm = (arm: ArmInputs): Slot[] => [...gearboxJoints(arm).map((j) => j.id), CUSTOM];
export const slotsOf = (s: Pick<Session, 'arm'>): Slot[] => slotsOfArm(s.arm);

/** "J3 elbow pitch" for a slot, "Custom" for Custom, or the id when the joint no longer exists. */
export function slotLabel(arm: ArmInputs, slot: Slot): string {
  if (slot === CUSTOM) return 'Custom';
  const i = arm.joints.findIndex((j) => j.id === slot);
  return i < 0 ? slot : jointLabel(arm.joints[i], i);
}
/** "J3" (position only) for a slot, "custom" for Custom. */
export function slotShort(arm: ArmInputs, slot: Slot): string {
  if (slot === CUSTOM) return 'custom';
  const i = arm.joints.findIndex((j) => j.id === slot);
  return i < 0 ? slot : `J${i + 1}`;
}

export const defaultAdvisorLocks = (): Record<Slot, AdvisorLockState> => {
  const out = {} as Record<Slot, AdvisorLockState>;
  for (const s of slotsOfArm(defaultArmInputs())) out[s] = defaultLockState();
  return out;
};

export const defaultAdvisorOptions = (): AdvisorUiOptions => ({
  target: 0.85, ratioVary: false, Dmin: 30, Dmax: 150, minPinClearance: 1, altWindowMm: 15,
});

// ---------------------------------------------------------------------------
// Id-keyed maps (gearboxes, locks, toggles, preset base, solver results ...) are plain objects keyed by joint id. A read
// must never reach Object.prototype (an id such as "constructor" or "toString" would read a function), and a write must
// stay an own property even for the key "__proto__" (a plain assignment would replace the object's prototype).
// ---------------------------------------------------------------------------

/** Own-property read of an id-keyed map (undefined when the key is not its own). */
export function ownGet<T>(map: Readonly<Record<string, T>> | null | undefined, key: string): T | undefined {
  return map != null && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

/** Own-property write of an id-keyed map, safe for every key. */
export function ownSet<T>(map: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(map, key, { value, writable: true, enumerable: true, configurable: true });
}

/** True for Custom and for every joint of the arm (servo joints too: they keep a hidden gearbox). */
export function slotExists(s: Pick<Session, 'arm'>, slot: Slot): boolean {
  return slot === CUSTOM || s.arm.joints.some((j) => j.id === slot);
}

/**
 * Ranges of the Design Advisor search options. The session clamps stored values to them (normalizeSession), the Design
 * Advisor fields show an inline error outside them and the store runs the advisor with clamped values, so what is typed,
 * what runs and what a reload or an import gives back always agree.
 */
export const ADVISOR_OPTION_LIMITS = {
  target: [0.7, 1.0],
  Dmin: [10, 400],
  Dmax: [10, 400],
  minPinClearance: [0, 20],
  altWindowMm: [0, 100],
} as const satisfies Record<string, readonly [number, number]>;
type AdvisorLimitKey = keyof typeof ADVISOR_OPTION_LIMITS;

const ADVISOR_OPTION_TEXT: Record<AdvisorLimitKey, { name: string; unit: string }> = {
  target: { name: 'The highest load allowed', unit: '' },
  Dmin: { name: 'The smallest pin circle', unit: ' mm' },
  Dmax: { name: 'The largest pin circle', unit: ' mm' },
  minPinClearance: { name: 'The minimum gap between outer pins', unit: ' mm' },
  altWindowMm: { name: 'The alternatives search window', unit: ' mm' },
};

/** Inline messages for advisor options outside their range (lengths written in mm, so the unit switch converts them). */
export function validateAdvisorOptions(o: AdvisorUiOptions): Partial<Record<AdvisorLimitKey, string>> {
  const out: Partial<Record<AdvisorLimitKey, string>> = {};
  for (const k of Object.keys(ADVISOR_OPTION_LIMITS) as AdvisorLimitKey[]) {
    const [lo, hi] = ADVISOR_OPTION_LIMITS[k];
    const v = o[k];
    if (!(typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi)) {
      const t = ADVISOR_OPTION_TEXT[k];
      out[k] = `${t.name} must be between ${lo}${t.unit} and ${hi}${t.unit}`;
    }
  }
  return out;
}

/** The options clamped to their ranges: what a reload would give back, and what the advisor runs with. */
export function clampAdvisorOptions(o: AdvisorUiOptions): AdvisorUiOptions {
  const d = defaultAdvisorOptions();
  const out = { ...o };
  for (const k of Object.keys(ADVISOR_OPTION_LIMITS) as AdvisorLimitKey[]) {
    const [lo, hi] = ADVISOR_OPTION_LIMITS[k];
    out[k] = fin(o[k], d[k], lo, hi);
  }
  return out;
}

const isPresetId = (x: unknown): x is JointId => typeof x === 'string' && (JOINT_IDS as readonly string[]).includes(x);

/** The SPEC preset a slot is based on: J1..J4 use their own, an added joint the one it started from (J3 if unknown). */
export function presetIdFor(slot: Slot, presetBase: Record<string, JointId> = {}): JointId {
  if (isPresetId(slot)) return slot;
  const b = ownGet(presetBase, slot);
  return isPresetId(b) ? b : FALLBACK_PRESET;
}

/** The geometry/material preset a slot starts from (and is compared against for the "modified" dots). */
export function presetFor(slot: Slot, presetBase: Record<string, JointId> = {}): GearboxInputs {
  return slot === CUSTOM ? defaultGearboxInputs() : PRESETS[presetIdFor(slot, presetBase)];
}

/** Stored inputs of a slot; a joint that has none (a transient state) reads as its preset. */
export function gearboxOf(s: Pick<Session, 'gearboxes' | 'presetBase'>, slot: Slot): GearboxInputs {
  return ownGet(s.gearboxes, slot) ?? presetFor(slot, s.presetBase);
}

/** Advisor lock state of a slot (the defaults when it has none). */
export function locksOf(s: Pick<Session, 'advisorLocks'>, slot: Slot): AdvisorLockState {
  return ownGet(s.advisorLocks, slot) ?? defaultLockState();
}

// ---------------------------------------------------------------------------
// Applying a Design Advisor design (CLAUDE.md Additions 3 and 6)
// ---------------------------------------------------------------------------

/**
 * Put an advisor design onto the current gearbox inputs. Only the variables the advisor chooses are taken from the design
 * (ratio, D, e, pins, Zw, L, discs, bearing and the centre bore, with the Rw override cleared as the design was checked);
 * everything else (materials, construction, tolerances, loads, speed, life, Kc, wall) stays as it is now, so edits made
 * after the run survive. A manual disc share is kept while the disc count stays; with a new count it goes back to auto.
 */
export function applyAdvisorDesign(g: GearboxInputs, design: GearboxInputs): GearboxInputs {
  const d = design;
  return {
    ...g,
    Zp: d.Zp, Zw: d.Zw, D: d.D, e: d.e, L: d.L, rr: d.rr, rw: d.rw, Db: d.Db, discs: d.discs, RwOverride: d.RwOverride,
    discShare: d.discs === g.discs ? g.discShare : d.discShare,
    outerPin: {
      ...g.outerPin,
      shankDia: d.outerPin.shankDia,
      ...(d.outerPin.standoffId !== undefined ? { standoffId: d.outerPin.standoffId } : {}),
    },
    innerPin: { ...g.innerPin, od: d.innerPin.od, bore: d.innerPin.bore },
    bearing: { ...d.bearing },
  };
}

/** True when the gearbox already has every design variable of this advisor design (applying it would change nothing). */
export function designApplied(g: GearboxInputs, design: GearboxInputs): boolean {
  const n = applyAdvisorDesign(g, design);
  return (['Zp', 'Zw', 'D', 'e', 'L', 'rr', 'rw', 'Db', 'discs', 'RwOverride', 'discShare'] as const).every((k) => n[k] === g[k])
    && n.outerPin.shankDia === g.outerPin.shankDia && n.outerPin.standoffId === g.outerPin.standoffId
    && n.innerPin.od === g.innerPin.od && n.innerPin.bore === g.innerPin.bore
    && n.bearing.name === g.bearing.name && n.bearing.C === g.bearing.C && n.bearing.C0 === g.bearing.C0;
}

// ---------------------------------------------------------------------------
// One-step undo of an applied change (a fix, the recommended ratio, a clearance): only the fields it changed
// ---------------------------------------------------------------------------

export interface UndoEntry {
  slot: Slot;
  /** The changed top-level fields as they were before (undefined = the field did not exist) */
  before: Partial<Record<keyof GearboxInputs, unknown>>;
  /** The same fields right after the change */
  after: Partial<Record<keyof GearboxInputs, unknown>>;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What an undo needs: the top-level fields a change touched, before and after. */
export function undoEntryFor(slot: Slot, before: GearboxInputs, after: GearboxInputs): UndoEntry {
  const b: UndoEntry['before'] = {};
  const a: UndoEntry['after'] = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof GearboxInputs>;
  for (const k of keys) {
    if (same(before[k], after[k])) continue;
    b[k] = before[k];
    a[k] = after[k];
  }
  return { slot, before: b, after: a };
}

/**
 * Undo a change on the current inputs: every field it changed goes back, unless that field was edited again since (then
 * the newer value stays). `reverted` / `kept` list the fields.
 */
export function revertUndo(g: GearboxInputs, u: UndoEntry): { next: GearboxInputs; reverted: string[]; kept: string[] } {
  const next = { ...g } as Record<string, unknown>;
  const reverted: string[] = [];
  const kept: string[] = [];
  for (const k of Object.keys(u.after) as (keyof GearboxInputs)[]) {
    if (!same(g[k], u.after[k])) { kept.push(k); continue; }
    if (u.before[k] === undefined) delete next[k]; else next[k] = u.before[k];
    reverted.push(k);
  }
  return { next: next as unknown as GearboxInputs, reverted, kept };
}

export function defaultSession(): Session {
  const arm = defaultArmInputs();
  const gearboxes = {} as Record<Slot, GearboxInputs>;
  for (const s of slotsOfArm(arm)) gearboxes[s] = structuredClone(presetFor(s));
  const useArmLoads: Record<string, boolean> = {};
  for (const j of gearboxJoints(arm)) useArmLoads[j.id] = true;
  return {
    version: 2,
    wb: defaultWorkbench(),
    theme: 'system',
    armPose: 'ready',
    poseView: defaultPoseView(),
    units: { ...METRIC },
    arm,
    gearboxes,
    presetBase: {},
    useArmLoads,
    selected: 'J2',
    advisor: defaultAdvisorOptions(),
    advisorLocks: defaultAdvisorLocks(),
    hintsSeen: {},
  };
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const fin = (x: unknown, fallback: number, lo: number, hi: number) =>
  typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : fallback;

/**
 * Make the per-joint parts of a session agree with its arm: every cycloidal joint has gearbox inputs (a new one starts
 * from the SPEC preset whose torque is closest to its arm-model T_req), a "loads from arm" flag and advisor locks;
 * entries of joints that no longer exist are dropped; the selected slot is one that exists. Servo joints keep their
 * gearbox entry (hidden) so switching back restores it. Pure: returns the same object when nothing changed.
 */
export function reconcileSession(s: Session): Session {
  const ids = new Set(s.arm.joints.map((j) => j.id));
  const cyc = gearboxJoints(s.arm);
  let changed = false;
  const gearboxes: Record<Slot, GearboxInputs> = {};
  const advisorLocks: Record<Slot, AdvisorLockState> = {};
  const useArmLoads: Record<string, boolean> = {};
  const presetBase: Record<string, JointId> = {};
  // own properties only, so an id that is also an Object.prototype name ("constructor") gets its own entries
  for (const [k, v] of Object.entries(s.gearboxes)) {
    if (k === CUSTOM || ids.has(k)) ownSet(gearboxes, k, v); else changed = true;
  }
  for (const [k, v] of Object.entries(s.advisorLocks)) {
    if (k === CUSTOM || ids.has(k)) ownSet(advisorLocks, k, v); else changed = true;
  }
  for (const [k, v] of Object.entries(s.useArmLoads)) {
    if (ids.has(k)) ownSet(useArmLoads, k, v); else changed = true;
  }
  for (const [k, v] of Object.entries(s.presetBase)) {
    if (ids.has(k) && !isPresetId(k)) ownSet(presetBase, k, v); else changed = true;
  }
  let arm: ArmResult | null = null;
  for (const j of cyc) {
    if (!ownGet(gearboxes, j.id)) {
      arm = arm ?? computeArm(s.arm);
      const load = arm.joints.find((x) => x.joint === j.id);
      const base = isPresetId(j.id) ? j.id : closestPresetId(arm.valid ? load?.Treq : null);
      if (!isPresetId(j.id)) ownSet(presetBase, j.id, base);
      ownSet(gearboxes, j.id, structuredClone(PRESETS[base]));
      changed = true;
    }
    if (!ownGet(advisorLocks, j.id)) { ownSet(advisorLocks, j.id, defaultLockState()); changed = true; }
    if (typeof ownGet(useArmLoads, j.id) !== 'boolean') { ownSet(useArmLoads, j.id, true); changed = true; }
  }
  if (!ownGet(gearboxes, CUSTOM)) { ownSet(gearboxes, CUSTOM, structuredClone(presetFor(CUSTOM))); changed = true; }
  if (!ownGet(advisorLocks, CUSTOM)) { ownSet(advisorLocks, CUSTOM, defaultLockState()); changed = true; }
  const slots = slotsOfArm(s.arm);
  let selected = s.selected;
  if (!slots.includes(selected)) { selected = slots[0]; changed = true; }
  // the workbench selection: the Arm item, Custom, or any joint (servo joints too)
  let wb = s.wb;
  if (wb.sel !== 'arm' && wb.sel !== CUSTOM && !ids.has(wb.sel)) { wb = { ...wb, sel: 'arm' }; changed = true; }
  return changed ? { ...s, gearboxes, advisorLocks, useArmLoads, presetBase, selected, wb } : s;
}

/** Build a full, safe Session from anything (localStorage, imported JSON). Never throws. */
export function normalizeSession(raw: unknown, base: Session = defaultSession()): Session {
  if (!isObj(raw)) return base;
  const out: Session = {
    ...base, gearboxes: { ...base.gearboxes }, useArmLoads: { ...base.useArmLoads }, advisorLocks: { ...base.advisorLocks },
    presetBase: { ...base.presetBase },
  };
  try {
    if (raw.theme === 'system' || raw.theme === 'light' || raw.theme === 'dark') out.theme = raw.theme;
    if (raw.armPose === 'ready' || raw.armPose === 'worst') out.armPose = raw.armPose;
    if ('poseView' in raw) out.poseView = normalizePoseView(raw.poseView);
    if ('units' in raw) out.units = normalizeUnits(raw.units);
    // An arm in the old fixed format (five joints) is converted here, with identical results; its joint ids are J1..J5,
    // so the old per-joint keys (gearboxes, locks, toggles) carry over unchanged.
    if ('arm' in raw) {
      out.arm = normalizeArmInputs(raw.arm);
      // the base session's per-joint entries belong to the base arm: keep only what the new arm still shares
      const keep = new Set(out.arm.joints.map((j) => j.id));
      for (const k of Object.keys(out.gearboxes)) if (k !== CUSTOM && !keep.has(k)) delete out.gearboxes[k];
      for (const k of Object.keys(out.advisorLocks)) if (k !== CUSTOM && !keep.has(k)) delete out.advisorLocks[k];
      for (const k of Object.keys(out.useArmLoads)) if (!keep.has(k)) delete out.useArmLoads[k];
      for (const k of Object.keys(out.presetBase)) if (!keep.has(k)) delete out.presetBase[k];
    }
    const ids = new Set(out.arm.joints.map((j) => j.id));
    const valid = (k: string) => k === CUSTOM || ids.has(k);
    if (isObj(raw.presetBase)) {
      for (const [k, v] of Object.entries(raw.presetBase)) if (ids.has(k) && !isPresetId(k) && isPresetId(v)) ownSet(out.presetBase, k, v);
    }
    if (isObj(raw.gearboxes)) {
      for (const s of Object.keys(raw.gearboxes)) {
        if (!valid(s)) continue; // a joint the arm no longer has
        const g = ownGet(raw.gearboxes, s);
        if (g !== undefined) {
          const n = normalizeGearboxInputs(g);
          // a missing or garbled geometry/load field falls back to this joint's preset, not the generic default
          const p = presetFor(s, out.presetBase);
          const have = isObj(g) ? g : {};
          for (const k of ['D', 'e', 'Treq', 'Tdes', 'discs'] as const) {
            if (!(typeof have[k] === 'number' && Number.isFinite(have[k]))) n[k] = p[k];
          }
          ownSet(out.gearboxes, s, n);
        }
      }
    }
    if (isObj(raw.useArmLoads)) {
      for (const j of Object.keys(raw.useArmLoads)) {
        if (ids.has(j) && typeof raw.useArmLoads[j] === 'boolean') ownSet(out.useArmLoads, j, raw.useArmLoads[j] as boolean);
      }
    }
    if (typeof raw.selected === 'string' && valid(raw.selected)) out.selected = raw.selected;
    if (isObj(raw.advisor)) {
      const a = raw.advisor;
      const d = defaultAdvisorOptions();
      out.advisor = {
        target: fin(a.target, d.target, ...ADVISOR_OPTION_LIMITS.target),
        ratioVary: typeof a.ratioVary === 'boolean' ? a.ratioVary : d.ratioVary,
        Dmin: fin(a.Dmin, d.Dmin, ...ADVISOR_OPTION_LIMITS.Dmin),
        Dmax: fin(a.Dmax, d.Dmax, ...ADVISOR_OPTION_LIMITS.Dmax),
        minPinClearance: fin(a.minPinClearance, d.minPinClearance, ...ADVISOR_OPTION_LIMITS.minPinClearance),
        altWindowMm: fin(a.altWindowMm, d.altWindowMm, ...ADVISOR_OPTION_LIMITS.altWindowMm),
      };
    }
    // Locks: sessions saved before they existed have none (every joint gets the defaults). Their old "let ratio vary"
    // switch becomes the ratio lock being off.
    const legacyVary = isObj(raw.advisor) && raw.advisor.ratioVary === true;
    const cycIds = new Set(gearboxJoints(out.arm).map((j) => j.id));
    for (const sl of [...ids, CUSTOM]) {
      const have = isObj(raw.advisorLocks) ? ownGet(raw.advisorLocks, sl) : undefined;
      if (have === undefined && sl !== CUSTOM && !cycIds.has(sl)) continue; // a servo joint has no advisor state of its own
      if (have === undefined && ownGet(out.advisorLocks, sl) && !legacyVary) continue;
      const st = normalizeLockState(have, defaultLockState());
      if (have === undefined && legacyVary) st.on.Zp = false;
      ownSet(out.advisorLocks, sl, st);
    }
    if (isObj(raw.hintsSeen)) {
      const h: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(raw.hintsSeen)) if (v === true) h[k] = true;
      out.hintsSeen = h;
    }
    // Workbench layout. A session from before it has a `step` (1..4) and a selected gearbox slot instead.
    if (isObj(raw.wb)) out.wb = normalizeWorkbench(raw.wb, base.wb);
    else if ('step' in raw) out.wb = workbenchFromStep(raw.step, out.selected);
  } catch {
    return base;
  }
  return reconcileSession(out);
}

// ---------------------------------------------------------------------------
// Persistence (every storage access is wrapped: the app must work when storage throws)
// ---------------------------------------------------------------------------

/** Where the DXF panel keeps its allowances (ExportDxfPanel). */
export const DXF_OPTIONS_KEY = 'cycloid-calc-dxf-options-v1';
/** Set once the stored DXF clearances have been moved into the gearbox inputs. */
export const TOLERANCE_MIGRATED_KEY = 'cgd.tolerance-migrated.v1';
/** Set once the old 400-build Monte Carlo default of the stored session has moved to today's default. */
export const TRIALS_MIGRATED_KEY = 'cgd.trials-migrated.v1';

/**
 * Once per browser: a stored spec still on the old 400-build default gets today's default. Guarded by a flag, so a 400
 * typed afterwards sticks. Imported files are taken as they are.
 */
function migrateTrialsOnce(s: Session): Session {
  try {
    if (window.localStorage.getItem(TRIALS_MIGRATED_KEY)) return s;
    window.localStorage.setItem(TRIALS_MIGRATED_KEY, '1');
    const gearboxes = migrateOldTrialsDefaults(s.gearboxes);
    return gearboxes === s.gearboxes ? s : { ...s, gearboxes };
  } catch {
    return s;
  }
}

/** Set once a session still on the old first-load 3D view (side view) has moved to today's. */
export const VIEW_MIGRATED_KEY = 'cgd.view-migrated.v1';

/** Once per browser: an untouched old default 3D view becomes today's three-quarter view; a view the user set stays. */
function migrateViewOnce(s: Session): Session {
  try {
    if (window.localStorage.getItem(VIEW_MIGRATED_KEY)) return s;
    window.localStorage.setItem(VIEW_MIGRATED_KEY, '1');
    const v = s.poseView;
    const o = OLD_DEFAULT_VIEW;
    const untouched = v.az === o.az && v.el === o.el && v.weights === o.weights && v.zoom === o.zoom && v.px === o.px && v.py === o.py;
    if (!untouched) return s;
    const d = defaultPoseView();
    return { ...s, poseView: { ...v, az: d.az, el: d.el, weights: d.weights } };
  } catch {
    return s;
  }
}

/**
 * Before Addition 13 the DXF panel held the profile clearance, the pin hole clearance and the disc hole clearance as its
 * own (app-wide) options. They are gearbox inputs now (tolerance.profileClearance, tolerance.holePlay = pin hole
 * clearance / 2, tolerance.innerHoleClearance). On load, every gearbox without a tolerance spec takes the stored DXF
 * values, so the drawings it exports stay the same. Gearboxes that have a spec, and sessions without stored DXF options,
 * are left as they are (a missing spec is the default: CNC mill with profile clearance 0).
 */
export function migrateDxfTolerance(s: Session, dxfRaw: unknown): Session {
  if (!isObj(dxfRaw)) return s;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  const pc = num(dxfRaw.profileClearance), ph = num(dxfRaw.pinHoleClearance), dh = num(dxfRaw.discHoleClearance);
  if (pc == null && ph == null && dh == null) return s;
  let changed = false;
  const gearboxes = { ...s.gearboxes };
  for (const [k, g] of Object.entries(gearboxes)) {
    if (g.tolerance !== undefined) continue;
    const t = defaultToleranceSpec();
    if (pc != null) t.profileClearance = pc;
    if (ph != null) t.holePlay = ph / 2;
    if (dh != null) t.innerHoleClearance = dh;
    ownSet(gearboxes, k, { ...g, tolerance: t });
    changed = true;
  }
  return changed ? { ...s, gearboxes } : s;
}

/** The DXF panel's stored options as parsed JSON (null when there are none or they cannot be read). */
export function storedDxfOptions(): unknown {
  try {
    const t = window.localStorage.getItem(DXF_OPTIONS_KEY);
    return t ? JSON.parse(t) : null;
  } catch {
    return null;
  }
}

/** Fired on window when the stored DXF options were replaced (Import JSON) or cleared (Reset): a mounted panel reloads. */
export const DXF_OPTIONS_EVENT = 'cgd-dxf-options';

/**
 * The DXF export options that belong to a design (cam shaft bore, plate outline, housing holes, pocket depth, curve
 * resolution ...). The length unit follows the app and the clearances are gearbox inputs, so neither is carried.
 */
const DXF_OPTION_KEYS = [
  'pointsPerLobe', 'maxChordError', 'discHoleClearance', 'shaftDia', 'bearingBore', 'housingCentreHole', 'housingCentreDia',
  'plateOutlineDia', 'outputCentreHole', 'outputCentreDia', 'housingHoleCount', 'housingHoleDia', 'standoffPocketDepth',
] as const;

/**
 * DXF options from a file or storage, reduced to the known keys with plain values (finite number, boolean or null).
 * The panel validates and normalizes them again when it loads them. Null for anything that is not an object.
 */
export function sanitizeDxfOptions(raw: unknown): Record<string, number | boolean | null> | null {
  if (!isObj(raw)) return null;
  const out: Record<string, number | boolean | null> = {};
  for (const k of DXF_OPTION_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, k)) continue;
    const v = raw[k];
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
  }
  return out;
}

/** Replace the stored DXF options (null: back to the defaults) and tell a mounted DXF panel. Never throws. */
export function writeDxfOptions(o: Record<string, number | boolean | null> | null): void {
  try {
    if (o == null) window.localStorage.removeItem(DXF_OPTIONS_KEY);
    else window.localStorage.setItem(DXF_OPTIONS_KEY, JSON.stringify(o));
  } catch { /* storage blocked: the panel keeps what it has */ }
  try { window.dispatchEvent(new Event(DXF_OPTIONS_EVENT)); } catch { /* no window */ }
}

export function loadSession(): Session {
  let s: Session;
  try {
    const txt = window.localStorage.getItem(STORAGE_KEY);
    s = txt ? normalizeSession(JSON.parse(txt)) : defaultSession();
  } catch {
    return defaultSession();
  }
  s = migrateViewOnce(migrateTrialsOnce(s));
  // once: later gearboxes (new joints) start from the default spec, not from the old DXF options
  try {
    if (window.localStorage.getItem(TOLERANCE_MIGRATED_KEY)) return s;
    const dxf = storedDxfOptions();
    window.localStorage.setItem(TOLERANCE_MIGRATED_KEY, '1');
    return migrateDxfTolerance(s, dxf);
  } catch {
    return s;
  }
}

export function saveSession(s: Session): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    return true;
  } catch {
    return false;
  }
}

export function clearSavedSession(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
}

// ---------------------------------------------------------------------------
// Export / import
// ---------------------------------------------------------------------------

/** Export format 2: the arm is a joint list. Format 1 files (fixed five-joint arm) still import. */
export const EXPORT_VERSION = 2;

/** `dxfOptions`: the DXF panel's stored options (storedDxfOptions()), written into the file when there are any. */
export function exportSession(s: Session, dxfOptions?: unknown): string {
  const { arm, gearboxes, presetBase, useArmLoads, selected, advisor, advisorLocks } = s;
  const dxf = sanitizeDxfOptions(dxfOptions);
  return JSON.stringify(
    {
      app: APP_ID,
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      note: 'All values in this file are SI: lengths in mm, masses in g, forces in N, torques in N*m, stresses in MPa, whatever display units were selected. The arm is an ordered list of joints; gearboxes, useArmLoads and advisorLocks are keyed by joint id. dxfOptions holds the DXF export settings.',
      arm, gearboxes, presetBase, useArmLoads, selected, advisor, advisorLocks,
      ...(dxf && Object.keys(dxf).length ? { dxfOptions: dxf } : {}),
    },
    null,
    2,
  );
}

/**
 * `dxfOptions`: the DXF export settings carried by the file (sanitized), or undefined when the file has none (older
 * exports), in which case the current settings stay.
 */
export type ImportOutcome =
  | { ok: true; session: Session; issues: string[]; dxfOptions?: Record<string, number | boolean | null> }
  | { ok: false; error: string };

/** Parse an exported file. Bad files give a friendly error; odd values are normalized and reported. */
export function importSession(text: string, current: Session): ImportOutcome {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'That file is not valid JSON. Choose a file exported from this app.' };
  }
  if (!isObj(raw)) return { ok: false, error: 'That file does not contain a saved session (expected a JSON object).' };
  if (!('arm' in raw) && !('gearboxes' in raw)) {
    return { ok: false, error: 'That file has no arm or gearbox data, so it does not look like a session exported from this app.' };
  }
  if (typeof raw.version === 'number' && raw.version > EXPORT_VERSION) {
    return { ok: false, error: `That file was saved by a newer version of the app (format ${raw.version}).` };
  }
  // Keep the importing user's own UI state (layout, theme, hints); take the engineering data from the file.
  const { wb, theme, hintsSeen, units, armPose, poseView } = current;
  const base = defaultSession();
  const { step: _oldStep, ...rest } = raw;
  void _oldStep;
  const merged = normalizeSession({ ...rest, wb, theme, hintsSeen, units, armPose, poseView }, { ...base, wb, theme, hintsSeen, units, armPose, poseView });
  const issues: string[] = [];
  const armErr = validateArmInputs(merged.arm).errors;
  if (armErr.length) issues.push(`Arm: ${plainError(armErr[0])}`);
  for (const s of slotsOf(merged)) {
    const e = validateGearboxInputs(gearboxOf(merged, s)).errors;
    if (e.length) issues.push(`${slotLabel(merged.arm, s)}: ${plainError(e[0])}`);
  }
  const dxf = isObj(raw) && 'dxfOptions' in raw ? sanitizeDxfOptions(raw.dxfOptions) : null;
  return { ok: true, session: merged, issues, ...(dxf ? { dxfOptions: dxf } : {}) };
}

// ---------------------------------------------------------------------------
// Derived helpers
// ---------------------------------------------------------------------------

export function computeArmResult(arm: ArmInputs): ArmResult {
  return computeArm(arm);
}

/** True when the "loads from arm" toggle of a slot is on (Custom is always manual). */
export const armToggle = (s: Pick<Session, 'useArmLoads'>, slot: Slot): boolean => slot !== CUSTOM && ownGet(s.useArmLoads, slot) !== false;

/**
 * True when a joint takes its torques from the arm while the arm has an input error. The engine then falls back on the
 * torques stored with the gearbox, which nobody typed for this arm, so the screen shows no result made from them.
 */
export const waitsForArm = (s: Pick<Session, 'useArmLoads'>, slot: Slot, arm: Pick<ArmResult, 'valid'>): boolean => armToggle(s, slot) && !arm.valid;

/** True when this slot takes T_req / T_des from the arm model right now. */
export function loadsFromArm(s: Session, slot: Slot, arm: ArmResult): boolean {
  return armToggle(s, slot) && arm.valid && arm.joints.some((j) => j.joint === slot);
}

/** The inputs that are actually checked: stored inputs with the arm torques applied when the toggle is on. */
export function effectiveInputs(s: Session, slot: Slot, arm: ArmResult): GearboxInputs {
  const g = gearboxOf(s, slot);
  if (!loadsFromArm(s, slot, arm)) return g;
  const load = arm.joints.find((j) => j.joint === slot)!;
  return { ...g, Treq: load.Treq, Tdes: load.Tdes };
}
