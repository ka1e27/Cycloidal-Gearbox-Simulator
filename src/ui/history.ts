// Undo and redo for the design: the arm, its gearboxes and the Design Advisor settings. What you look at (selection, view,
// theme, units) is not a step and stays as it is. Pure functions around the session reducer; store.tsx wires them up.
import type { ArmInputs, ArmJoint, GearboxInputs } from '../calc';
import { CUSTOM, reconcileSession, slotLabel, type Session } from './session';

const PARTS = ['arm', 'gearboxes', 'presetBase', 'useArmLoads', 'advisor', 'advisorLocks'] as const;
/** The part of a session that undo and redo bring back */
export type Design = Pick<Session, (typeof PARTS)[number]>;
/** A design to go back (or forward) to, across one step. */
export interface Snapshot extends Design {
  /** What the step is called, when "the pin circle of J2" would not say it ("the import") */
  name?: string;
  /** The DXF export settings of that moment, when the step replaced them too (reset, import) */
  dxf?: unknown;
}

export interface Timeline {
  now: Session;
  /** Designs to go back to, oldest first */
  past: readonly Snapshot[];
  /** Designs to go forward to, nearest first */
  future: readonly Snapshot[];
  /** What the last step changed and when: typing a number or dragging a slider is one step, not one per key or pixel */
  last: { what: string; at: number } | null;
  /** Goes up with every step, undo and redo */
  n: number;
}

export const MAX_STEPS = 100;
/** Changes to the same value within this time of each other are one step, ms */
export const JOIN_MS = 1500;

export const startTimeline = (now: Session): Timeline => ({ now, past: [], future: [], last: null, n: 0 });

export function designOf(s: Design): Design {
  return { arm: s.arm, gearboxes: s.gearboxes, presetBase: s.presetBase, useArmLoads: s.useArmLoads, advisor: s.advisor, advisorLocks: s.advisorLocks };
}

type Path = string[];
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

/** The joints of an arm keyed by id, or null when it is not a list of joints */
function byId(list: unknown[]): Map<string, unknown> | null {
  const m = new Map<string, unknown>();
  for (const x of list) {
    if (!isObj(x) || typeof x.id !== 'string') return null;
    m.set(x.id, x);
  }
  return m;
}

/** The values that differ, as paths (["gearboxes", "J2", "D"], ["arm", "joints", "J3", "mass_g"]). Empty: nothing changed. */
export function changes(a: unknown, b: unknown, at: Path = []): Path[] {
  if (Object.is(a, b)) return [];
  if (!isObj(a) || !isObj(b) || Array.isArray(a) !== Array.isArray(b)) return [at];
  if (Array.isArray(a) && Array.isArray(b)) {
    const ma = byId(a), mb = byId(b);
    if (!ma || !mb || [...ma.keys()].join('\n') !== [...mb.keys()].join('\n')) return JSON.stringify(a) === JSON.stringify(b) ? [] : [at];
    return [...ma.keys()].flatMap((id) => changes(ma.get(id), mb.get(id), [...at, id]));
  }
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => changes(a[k], b[k], [...at, k]));
}

/**
 * The timeline after an action gave `next`. A change of the design is a new step (and there is nothing to redo any more),
 * unless it goes on changing the same value. `auto`: a background job finishing an earlier step (a clearance fit), so it
 * belongs to that step. `name` and `dxf`: see Snapshot.
 */
export function record(t: Timeline, next: Session, o: { at: number; auto?: boolean; name?: string; dxf?: unknown }): Timeline {
  if (next === t.now) return t;
  const before = designOf(t.now);
  const paths = changes(before, designOf(next));
  if (!paths.length || o.auto) return { ...t, now: next };
  const what = paths.map((p) => p.join('\t')).join('\n');
  const prev = t.past[t.past.length - 1];
  if (prev && t.last && t.last.what === what && o.at - t.last.at < JOIN_MS) {
    // back at the value it started from: nothing to undo
    if (!changes(designOf(prev), designOf(next)).length) return { ...t, now: next, past: t.past.slice(0, -1), last: null, n: t.n + 1 };
    return { ...t, now: next, last: { what, at: o.at } };
  }
  const step: Snapshot = { ...before, ...(o.name ? { name: o.name } : {}), ...('dxf' in o ? { dxf: o.dxf } : {}) };
  return { now: next, past: [...t.past, step].slice(-MAX_STEPS), future: [], last: { what, at: o.at }, n: t.n + 1 };
}

const bring = (s: Session, to: Snapshot): Session => reconcileSession({ ...s, ...designOf(to) });
/** The design being left, for the way back. `dxf`: the DXF export settings right now, kept when the step replaces them. */
const leave = (s: Session, to: Snapshot, dxf: unknown): Snapshot => ({
  ...designOf(s), ...(to.name ? { name: to.name } : {}), ...('dxf' in to ? { dxf } : {}),
});

/** One step back. The same timeline when there is none. */
export function undo(t: Timeline, dxf?: unknown): Timeline {
  const to = t.past[t.past.length - 1];
  if (!to) return t;
  return { now: bring(t.now, to), past: t.past.slice(0, -1), future: [leave(t.now, to, dxf), ...t.future], last: null, n: t.n + 1 };
}

/** One step forward again. The same timeline when there is none. */
export function redo(t: Timeline, dxf?: unknown): Timeline {
  const to = t.future[0];
  if (!to) return t;
  return { now: bring(t.now, to), past: [...t.past, leave(t.now, to, dxf)], future: t.future.slice(1), last: null, n: t.n + 1 };
}

// ---------------------------------------------------------------------------
// What a step did, in words
// ---------------------------------------------------------------------------

const ARM_WORD: Partial<Record<keyof ArmInputs, string>> = { payload_g: 'payload', SF: 'service factor', TdesFloor: 'lowest design torque' };
const JOINT_WORD: Partial<Record<keyof ArmJoint, string>> = {
  name: 'name', motion: 'joint type', drive: 'drive', mass_g: 'mass', alpha: 'acceleration', linkOffset_mm: 'bearing offset',
  length_mm: 'link length', linkMass_g: 'link mass', override: 'typed torque', motor: 'motor', limits: 'angle limits',
};
const GEAR_WORD: Partial<Record<keyof GearboxInputs, string>> = {
  Zp: 'number of outer pins', Zw: 'number of inner pins', D: 'pin circle', e: 'eccentricity', L: 'disc thickness', rr: 'outer pin size',
  rw: 'inner pin size', Db: 'center bore', tMin: 'smallest wall', discs: 'number of discs', gap: 'gap between the discs', RwOverride: 'inner pin circle',
  wall: 'housing wall', innerPinSupport: 'inner pin support', discMaterial: 'disc material', outerPin: 'outer pins', innerPin: 'inner pins',
  Treq: 'working torque', Tdes: 'design torque', Kc: 'load factor', KcLife: 'load factor for life', discShare: 'load share of a disc',
  bearing: 'bearing', rpm: 'input speed', reqLifeH: 'bearing life', tolerance: 'tolerances', useToleranceKc: 'load factor source',
};

/** The item a changed value belongs to (a joint id, 'arm' or Custom; null: the whole design) and what the value is called. */
function place(p: Path): { item: string | null; word: string | null } {
  if (p[0] === 'arm') {
    if (p[1] === 'joints' && p[2]) return { item: p[2], word: JOINT_WORD[p[3] as keyof ArmJoint] ?? null };
    return { item: 'arm', word: ARM_WORD[p[1] as keyof ArmInputs] ?? null };
  }
  if (p[0] === 'gearboxes') return { item: p[1], word: GEAR_WORD[p[2] as keyof GearboxInputs] ?? null };
  if (p[0] === 'advisorLocks') return { item: p[1], word: 'values you set for the Design Advisor' };
  if (p[0] === 'useArmLoads') return { item: p[1], word: 'source of the torque' };
  if (p[0] === 'advisor') return { item: null, word: 'search settings of the Design Advisor' };
  return { item: p[1] ?? null, word: null };
}

/**
 * What a step changed, from the design before and after it, and the item it belongs to (null: the whole design):
 * "the pin circle of J2 shoulder pitch", "removing J6 roll". It follows "Undo:", "Undone:" and "Redone:".
 */
export function describeStep(before: Design, after: Design): { text: string; item: string | null } {
  const added = after.arm.joints.filter((j) => !before.arm.joints.some((x) => x.id === j.id));
  const gone = before.arm.joints.filter((j) => !after.arm.joints.some((x) => x.id === j.id));
  if (added.length + gone.length === 1) {
    return added.length ? { text: `adding ${slotLabel(after.arm, added[0].id)}`, item: added[0].id }
      : { text: `removing ${slotLabel(before.arm, gone[0].id)}`, item: gone[0].id };
  }
  if (added.length + gone.length > 1) return { text: 'the whole arm', item: null };
  if (before.arm.joints.some((j, i) => after.arm.joints[i]?.id !== j.id)) return { text: 'the order of the joints', item: null };

  const places = changes(designOf(before), designOf(after)).map(place);
  const items = [...new Set(places.map((p) => p.item))];
  if (items.length !== 1) return { text: `changes to ${items.length} parts of the design`, item: null };
  const item = items[0];
  const who = item === null || item === 'arm' ? '' : item === CUSTOM ? 'the Custom gearbox' : slotLabel(after.arm, item);
  const words = [...new Set(places.map((p) => p.word))];
  if (words.includes(null)) return { text: `the last change to ${who || 'the arm'}`, item };
  const what = words.length > 2 ? `${words.length} values` : `the ${words.join(' and the ')}`;
  return { text: who ? `${what} of ${who}` : what, item };
}

/** What the next undo (or redo) takes back (or does again); null when there is no such step. */
export function nextStep(t: Timeline, kind: 'undo' | 'redo'): { text: string; item: string | null } | null {
  const to = kind === 'undo' ? t.past[t.past.length - 1] : t.future[0];
  if (!to) return null;
  const d = kind === 'undo' ? describeStep(to, t.now) : describeStep(t.now, to);
  return to.name ? { ...d, text: to.name } : d;
}
