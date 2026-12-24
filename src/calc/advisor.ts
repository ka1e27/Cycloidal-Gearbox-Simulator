// Design Advisor (CLAUDE.md Addition 3 and Addition 6): recommend a complete gearbox for the given loads and
// materials, optimizing only the variables that are not locked.
//
// Speed comes from scaling laws: ring-contact unit values depend only on (Zp, D, e, rr), so they are
// computed once per candidate geometry at E* = 1, L = 1, T = 1 and rescaled (p0 ~ sqrt(E*/L),
// forces independent of L and E*). Inner-pin forces are closed form; the bearing load reuses the
// per-theta ring force sums with a closed-form inner-pin table. The search runs on a coarse
// resolution; the pick and every alternative are re-verified with the full SPEC.md resolution.
//
// Locks (Addition 6): any variable can be fixed to a value. A locked variable collapses its search
// dimension to one value (returned exactly as given); free variables use the usual ranges. When the locks
// make the target unreachable the advisor returns the `closest` design (lowest maximum utilization within
// the locks) and `relaxHints`: for each lock, the result of re-running the search with only that lock released.

import {
  BEARINGS,
  ADVISOR_D_MAX,
  ADVISOR_D_MIN,
  ADVISOR_K1_MAX,
  ADVISOR_K1_MIN,
  ADVISOR_K1_STEP,
  INNER_PIN_OPTIONS,
  OUTER_PIN_OPTIONS,
  SHOULDER_BOLT_OPTIONS,
  OUTER_STANDOFF_OPTIONS,
  ZP_OPTIONS,
  ZW_OPTIONS,
} from './catalog';
import { bearingUnitLoad, CUSP_RHO, innerForceTable, ringUnit, standoffRingUnit } from './kernel';
import {
  checkGearbox,
  contactLimits,
  validateGearboxInputs,
  DEFAULT_NPF,
  DEFAULT_NTH,
  GEARBOX_MAX,
  innerPinSupportOf,
  STANDOFF_FIT_PREFIX,
  UTIL_CAP,
  utilText,
} from './gearbox';
import {
  discStockFor,
  effectiveModulus,
  innerPinBendingLimit,
  innerPinSectionModulus,
  outerPinBendingLimit,
  outerPinSectionModulus,
} from './materials';
import {
  filletClearanceCached,
  FILLET_CLEARANCE_MIN,
  INTEGRAL_RR_OPTIONS,
  integralGeometry,
  integralSpecOf,
  ringContactMaterial,
  toothRootStress,
} from './integral';
import { withResolvedKc } from './toleranceKc';
import { now, runAsync, runSync, SLICE_MS, type RunHooks } from './runner';
import type { GearboxInputs, GearboxResult } from './types';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Design variables that can be locked. `Zp` is the gear ratio (ratio = Zp - 1). */
export type AdvisorLockKey = 'Zp' | 'D' | 'e' | 'outerPin' | 'innerPin' | 'Zw' | 'L' | 'discs' | 'bearing';

export const ADVISOR_LOCK_KEYS: readonly AdvisorLockKey[] = [
  'Zp', 'D', 'e', 'outerPin', 'innerPin', 'Zw', 'L', 'discs', 'bearing',
];

/** The catalog an outer pin index points into: OUTER_PIN_OPTIONS, SHOULDER_BOLT_OPTIONS or OUTER_STANDOFF_OPTIONS. */
export type OuterPinFamily = 'pin' | 'shoulder' | 'standoff';

/**
 * Outer pin: a catalog entry (index into OUTER_PIN_OPTIONS; for a shoulder bolt, into SHOULDER_BOLT_OPTIONS; for an outer
 * standoff, into OUTER_STANDOFF_OPTIONS) or a custom OD (+ bolt shank for bolt + bushing). The advisor always reads the
 * index in the catalog of `inputs.outerPin.construction`; `family` is bookkeeping for the UI (which catalog the index was
 * taken from, so a stored lock can follow a change of construction) and is ignored here.
 */
export type OuterPinLock =
  | { kind: 'catalog'; index: number; family?: OuterPinFamily }
  | { kind: 'custom'; od: number; shank: number };

/** Inner pin: a catalog entry (index into INNER_PIN_OPTIONS) or a custom OD / bore (bore used by standoffs only). */
export type InnerPinLock =
  | { kind: 'catalog'; index: number }
  | { kind: 'custom'; od: number; bore: number };

/** Eccentric bearing: a catalog entry (index into BEARINGS) or custom ratings. `bore` (ID) is informational. */
export type BearingLock =
  | { kind: 'catalog'; index: number }
  | { kind: 'custom'; name?: string; bore?: number; OD: number; C: number; C0: number };

/** Every field is optional: present = locked to that value (mm, N), absent = free. */
export interface AdvisorLocks {
  /** Zp (ratio = Zp - 1) */
  Zp?: number;
  /** Pin circle diameter, mm (any value) */
  D?: number;
  /** Eccentricity, mm. With D free, K1 = e*Zp/Rp simply follows D. */
  e?: number;
  outerPin?: OuterPinLock;
  innerPin?: InnerPinLock;
  Zw?: number;
  /** Disc thickness, mm (any value) */
  L?: number;
  discs?: 1 | 2;
  bearing?: BearingLock;
  /** Constraint, not a variable: housing OD (D + 2 rr + 2 wall; 2 R_h + 2 wall for an integral ring) must not exceed this, mm */
  maxHousingOD?: number;
}

export interface AdvisorOptions {
  /** Utilization every check must stay under. Default 0.85 (green), clamped to 0.7..1.0. */
  target?: number;
  /** Let Zp vary over {12,...,26} instead of keeping the current ratio. Default false. Ignored when `locks.Zp` is set. */
  ratioVary?: boolean;
  /**
   * Restrict the searched Zp to exactly these integers ("ratio from motor", CLAUDE.md Addition 8; the UI builds the list
   * with motorZpSet). Takes the place of `ratioVary` (and its 12..26 even grid) but is itself not a lock: Zp counts as
   * optimized. Ignored when `locks.Zp` is set. Values must be integers from 8 to 200; others are dropped. An empty list
   * is ignored.
   */
  zpSet?: number[];
  Dmin?: number;
  Dmax?: number;
  /** Also search this many mm of housing OD beyond the best for "lightest" and "most margin". Default 15. */
  altWindowMm?: number;
  /** Extra housing-OD range searched for the best 1-disc / 2-disc when one of them is missing. Default 40. */
  discAltWindowMm?: number;
  /** Search resolution (coarse). Defaults 1500 / 120. */
  npfCoarse?: number;
  nthCoarse?: number;
  /** Verification resolution. Defaults to the SPEC.md 6000 / 240. */
  npfFull?: number;
  nthFull?: number;
  /** Minimum edge-to-edge clearance between neighbouring outer pins, mm. Default 1. */
  minPinClearance?: number;
  /** Variables fixed to user values, plus the optional maximum housing OD. Default: nothing locked. */
  locks?: AdvisorLocks;
  /** When nothing meets the target, search for the closest design. Default true. */
  closest?: boolean;
  /**
   * Tolerance Kc of the inputs when `useToleranceKc` is on (the worker client sends the main thread's cached value; null /
   * missing = this thread's cache, else the typed Kc). The search holds these factors fixed; the designs keep the switch.
   */
  toleranceKc?: { Kc: number; KcLife: number } | null;
  /** When nothing meets the target, compute the relax hints (one re-run per released lock). Default true. */
  hints?: boolean;
  /**
   * Shoulder bolt / outer standoff constructions: which SHOULDER_BOLT_OPTIONS / OUTER_STANDOFF_OPTIONS the search uses.
   * Default 'metric' (the UI passes 'inch' when the length unit is inches).
   */
  shoulderSystem?: 'metric' | 'inch' | 'both';
}

export interface AdvisorProgress {
  phase: 'search' | 'verify' | 'closest' | 'hints';
  /** 0..1, monotonic */
  fraction: number;
  /** Candidate designs evaluated so far */
  evaluated: number;
  /** Smallest housing OD found so far, mm (null until a feasible design exists) */
  bestHousingOD: number | null;
  /** D being searched, mm */
  D: number;
}

export type AdvisorSlot = 'best' | 'oneDisc' | 'twoDisc' | 'lightest' | 'mostMargin' | 'closest';

export interface AdvisorDesign {
  slot: AdvisorSlot;
  /** Complete inputs: pass to checkGearbox / the gearbox tab ("Apply to inputs") */
  inputs: GearboxInputs;
  /** Full-resolution SPEC.md check of `inputs` */
  result: GearboxResult;
  Zp: number;
  ratio: number;
  D: number;
  /** D + 2 rr + 2 wall (2 R_h + 2 wall for an integral ring), mm */
  housingOD: number;
  e: number;
  K1: number;
  /** Outer pin / bushing OD, mm (integral ring: twice the tooth radius rr) */
  outerPinOD: number;
  /** Bolt size label (bolt+bushing construction, catalog bolt only); a shoulder bolt: its thread (e.g. 'M5') */
  outerBolt: string | null;
  /** Bolt shank diameter, mm (bolt+bushing only) */
  shankDia: number | null;
  /** True when the outer pin size is a custom value, not a catalog entry */
  outerCustom: boolean;
  innerPinOD: number;
  innerPinBore: number | null;
  innerThread: string | null;
  innerCustom: boolean;
  Zw: number;
  Rw: number;
  L: number;
  discs: number;
  bearingName: string;
  bearingOD: number;
  /** Bearing ID, mm (null for a custom bearing entered without one) */
  bearingBore: number | null;
  bearingCustom: boolean;
  massTotal_g: number;
  /** Max utilization at full SPEC resolution */
  maxUtilization: number;
  /** Max utilization the coarse search saw (diagnostic; should be within ~3% of maxUtilization) */
  coarseMaxUtilization: number;
  governingLabel: string;
  /** True if this slot holds the same design as `best` */
  sameAsBest: boolean;
}

/**
 * "If you release this lock, a design that meets the target exists." `design` is a verified full-resolution
 * result of a real search with only this lock released (the other free variables are re-optimized), so the
 * statement is never a guess.
 */
export interface RelaxHint {
  /** The lock to release, or 'maxHousingOD' for the housing limit */
  key: AdvisorLockKey | 'maxHousingOD';
  /** Short name of the variable, e.g. "pin circle D" */
  name: string;
  /** The value the passing design uses for it, e.g. "52 mm" */
  value: string;
  /** Complete sentence in mm, e.g. "Unlock D: a pin circle of 52 mm passes (housing 61 mm, the highest check at 83%)." */
  text: string;
  /** The passing design found with this lock released */
  design: AdvisorDesign;
}

export interface AdvisorResult {
  valid: boolean;
  cancelled: boolean;
  errors: string[];
  warnings: string[];
  target: number;
  /** The recommended design (smallest housing OD), or null if no design meets the target */
  best: AdvisorDesign | null;
  alternatives: {
    /** Smallest design with one disc */
    oneDisc: AdvisorDesign | null;
    /** Smallest design with two discs */
    twoDisc: AdvisorDesign | null;
    /** Lowest disc mass within the search window */
    lightest: AdvisorDesign | null;
    /** Lowest maximum utilization within the search window */
    mostMargin: AdvisorDesign | null;
  };
  /** Variables that were fixed for this run (explicit locks, plus the ratio when it was not allowed to vary) */
  locked: AdvisorLockKey[];
  /** The housing OD limit used, mm, or null */
  maxHousingOD: number | null;
  /** The Zp values that were searched when the ratio was restricted with `zpSet`, else null */
  zpSearched: number[] | null;
  /** When `best` is null: the design with the lowest max utilization within the locks (null if none is even geometrically valid) */
  closest: AdvisorDesign | null;
  /** When `best` is null: which single lock to release for a passing design (empty if no single release helps) */
  relaxHints: RelaxHint[];
  /** Candidate designs evaluated at coarse resolution */
  evaluated: number;
  elapsedMs: number;
}

// ---------------------------------------------------------------------------
// Search space
// ---------------------------------------------------------------------------

interface OuterOpt { od: number; shank: number; bolt: string | null; custom: boolean; /** outer standoff catalog id */ standoffId?: string }
interface InnerOpt { od: number; bore: number; thread: string | null; custom: boolean }
interface BrgOpt { name: string; bore: number | null; OD: number; C: number; C0: number; custom: boolean }

interface Space {
  Zps: number[];
  /** Locked D (single value) or null for the grid */
  Dfixed: number | null;
  /** Locked e or null (K1 grid) */
  eFixed: number | null;
  outer: OuterOpt[];
  inner: InnerOpt[];
  Zws: number[];
  /** Locked L or null (stock thicknesses) */
  Lfixed: number | null;
  discs: number[];
  brgs: BrgOpt[];
  maxOD: number;
  locked: AdvisorLockKey[];
  allLocked: boolean;
}

interface Cand {
  od: number; mass: number; discs: number; util: number;
  Zp: number; D: number; K1: number; e: number;
  pinIdx: number; inIdx: number; Zw: number; L: number; brgIdx: number; Rw: number;
  /**
   * Ring geometry key "Zp|D|K1|outer pin|L|discs": everything the ring-level checks (ring contact, cusp, outer pin
   * bending, tooth root, tool fillet) depend on. Every variant (inner pin, Zw, bearing) of one key shares those checks.
   */
  gk: string;
}

const newCand = (): Cand => ({
  od: 0, mass: 0, discs: 0, util: 0, Zp: 0, D: 0, K1: 0, e: 0, pinIdx: 0, inIdx: 0, Zw: 0, L: 0, brgIdx: 0, Rw: 0, gk: '',
});

/** Checks whose value is the same for every variant (inner pin, Zw, bearing) of one ring geometry key. */
const RING_LEVEL_CHECKS: ReadonlySet<string> = new Set(['ringContactStrength', 'ringContactLife', 'cusp', 'boltBending', 'toothRoot', 'toolFillet']);
/** Checks that depend on the ring geometry, the inner pin and Zw only (not the bearing). */
const INNER_LEVEL_CHECKS: ReadonlySet<string> = new Set(['innerContactStrength', 'innerContactLife', 'ligamentHoles', 'standoffBending']);

/**
 * Coarse candidates that failed the full-resolution check, keyed by what the failing check depends on, so a re-run of
 * the coarse search skips exactly the designs that are known to fail (see targetPhase).
 */
interface Exclusions {
  /** ring geometry key: a ring-level check failed, so every variant of it fails */
  geom: Set<string>;
  /** geometry + inner pin + Zw: inner contact, ligament between holes or inner pin bending failed */
  gz: Set<string>;
  /** geometry + inner pin + bearing: ligament to bore failed */
  gb: Set<string>;
  /** the exact candidate: a bearing check failed */
  cand: Set<string>;
}

const newExclusions = (): Exclusions => ({ geom: new Set(), gz: new Set(), gb: new Set(), cand: new Set() });

/**
 * Record why a coarse candidate failed at full resolution. Returns true when the failure is ring-level (or the design is
 * invalid): every variant of its ring geometry fails too, so the verification may continue down the ranking.
 */
function excludeFailure(x: Exclusions, c: Cand, r: GearboxResult, target: number): boolean {
  if (!r.valid) { x.geom.add(c.gk); return true; }
  const failing = r.checks.filter((k) => k.utilization > target + 1e-9);
  if (failing.some((k) => RING_LEVEL_CHECKS.has(k.id))) { x.geom.add(c.gk); return true; }
  let any = false;
  for (const k of failing) {
    any = true;
    if (INNER_LEVEL_CHECKS.has(k.id)) x.gz.add(`${c.gk}|${c.inIdx}|${c.Zw}`);
    else if (k.id === 'ligamentBore') x.gb.add(`${c.gk}|${c.inIdx}|${c.brgIdx}`);
    else x.cand.add(`${c.gk}|${c.inIdx}|${c.Zw}|${c.brgIdx}`);
  }
  if (!any) x.cand.add(`${c.gk}|${c.inIdx}|${c.Zw}|${c.brgIdx}`);
  return false;
}

const TOL = 1e-9;
function cmpNum(a: number, b: number): number {
  return a < b - TOL ? -1 : a > b + TOL ? 1 : 0;
}
const cmpBest = (a: Cand, b: Cand) =>
  cmpNum(a.od, b.od) || cmpNum(a.mass, b.mass) || a.discs - b.discs || cmpNum(a.util, b.util);
const cmpLight = (a: Cand, b: Cand) =>
  cmpNum(a.mass, b.mass) || cmpNum(a.od, b.od) || a.discs - b.discs || cmpNum(a.util, b.util);
const cmpMargin = (a: Cand, b: Cand) =>
  cmpNum(a.util, b.util) || cmpNum(a.od, b.od) || cmpNum(a.mass, b.mass) || a.discs - b.discs;

class TopK {
  items: Cand[] = [];
  constructor(private cmp: (a: Cand, b: Cand) => number, private k: number, private key?: (c: Cand) => string) {}
  /** Insert a copy of `c` if it ranks within the top k (and, with a key, only the best entry per key is kept). */
  add(c: Cand) {
    const n = this.items.length;
    if (n >= this.k && this.cmp(c, this.items[n - 1]) >= 0) return;
    if (this.key) {
      const kc = this.key(c);
      const idx = this.items.findIndex((x) => this.key!(x) === kc);
      if (idx >= 0) {
        if (this.cmp(c, this.items[idx]) >= 0) return;
        this.items.splice(idx, 1);
      }
    }
    let i = this.items.length;
    while (i > 0 && this.cmp(c, this.items[i - 1]) < 0) i--;
    this.items.splice(i, 0, { ...c });
    if (this.items.length > this.k) this.items.pop();
  }
}

const TOPK = 8;
/** Distinct ring geometries kept for the recommended design (verified in order at full resolution). */
const TOPK_BEST = 16;
/** Coarse search + verification rounds before the target search gives up (each round skips the known failures). */
const MAX_VERIFY_ROUNDS = 5;
const CLOSEST_K = 24;
/** Utilization above this is "not a design" (ligament <= 0, undercut): the closest search ignores it. */
const CLOSEST_CAP = UTIL_CAP - 1;

function clampTarget(t: number | undefined): number {
  const v = t != null && Number.isFinite(t) ? t : 0.85;
  return Math.min(1.0, Math.max(0.7, v));
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

const catalogOuter = (i: number): OuterOpt => ({
  od: OUTER_PIN_OPTIONS[i].od, shank: OUTER_PIN_OPTIONS[i].shank, bolt: OUTER_PIN_OPTIONS[i].bolt, custom: false,
});
const catalogShoulder = (i: number): OuterOpt => ({
  od: SHOULDER_BOLT_OPTIONS[i].dia, shank: SHOULDER_BOLT_OPTIONS[i].dia, bolt: SHOULDER_BOLT_OPTIONS[i].thread, custom: false,
});
const catalogStandoff = (i: number): OuterOpt => ({
  od: OUTER_STANDOFF_OPTIONS[i].od, shank: OUTER_STANDOFF_OPTIONS[i].od, bolt: OUTER_STANDOFF_OPTIONS[i].thread, custom: false,
  standoffId: OUTER_STANDOFF_OPTIONS[i].id,
});
const catalogInner = (i: number): InnerOpt => ({
  od: INNER_PIN_OPTIONS[i].od, bore: INNER_PIN_OPTIONS[i].bore, thread: INNER_PIN_OPTIONS[i].thread, custom: false,
});
const catalogBearing = (i: number): BrgOpt => ({
  name: BEARINGS[i].name, bore: BEARINGS[i].bore, OD: BEARINGS[i].OD, C: BEARINGS[i].C, C0: BEARINGS[i].C0, custom: false,
});

/** Messages are plain text in mm / N so the UI can localize them. */
export function validateAdvisorLocks(inputs: GearboxInputs, locks: AdvisorLocks | undefined): string[] {
  const errors: string[] = [];
  if (!locks) return errors;
  const M = GEARBOX_MAX;
  const intIn = (v: unknown, name: string, lo: number, hi: number) => {
    if (!finite(v) || !Number.isInteger(v) || v < lo || v > hi) errors.push(`Locked ${name} must be an integer from ${lo} to ${hi}`);
  };
  const posIn = (v: unknown, name: string, max: number, unit: string) => {
    if (!finite(v) || v <= 0) errors.push(`Locked ${name} must be > 0 ${unit}`);
    else if (v > max) errors.push(`Locked ${name} must be at most ${max} ${unit}`);
  };
  if (locks.Zp !== undefined) intIn(locks.Zp, 'Zp', 8, 200);
  if (locks.D !== undefined) posIn(locks.D, 'D', M.D, 'mm');
  if (locks.e !== undefined) posIn(locks.e, 'e', M.e, 'mm');
  if (locks.L !== undefined) posIn(locks.L, 'L', M.L, 'mm');
  if (locks.Zw !== undefined) intIn(locks.Zw, 'Zw', 3, 60);
  if (locks.discs !== undefined && locks.discs !== 1 && locks.discs !== 2) errors.push('Locked disc count must be 1 or 2');
  if (locks.maxHousingOD !== undefined) posIn(locks.maxHousingOD, 'housing OD limit', M.D, 'mm');
  const o = locks.outerPin;
  if (o) {
    if (o.kind === 'catalog') {
      const n = inputs.outerPin?.construction === 'shoulderBolt' ? SHOULDER_BOLT_OPTIONS.length
        : inputs.outerPin?.construction === 'standoff' ? OUTER_STANDOFF_OPTIONS.length : OUTER_PIN_OPTIONS.length;
      if (!Number.isInteger(o.index) || o.index < 0 || o.index >= n) errors.push('Locked outer pin is not in the catalog');
    } else {
      posIn(o.od, 'outer pin OD', 2 * M.rr, 'mm');
      if (inputs.outerPin?.construction === 'boltBushing') {
        posIn(o.shank, 'bolt shank diameter', M.pinDia, 'mm');
      }
    }
  }
  const n = locks.innerPin;
  if (n) {
    if (n.kind === 'catalog') {
      if (!Number.isInteger(n.index) || n.index < 0 || n.index >= INNER_PIN_OPTIONS.length) errors.push('Locked inner pin is not in the catalog');
    } else {
      posIn(n.od, 'inner pin OD', 2 * M.rw, 'mm');
      if (inputs.innerPin?.construction === 'standoff') {
        if (!finite(n.bore) || n.bore < 0) errors.push('Locked standoff bore must be >= 0 mm');
        else if (finite(n.od) && n.bore >= n.od) errors.push('Locked standoff bore must be smaller than its OD');
      }
    }
  }
  const b = locks.bearing;
  if (b) {
    if (b.kind === 'catalog') {
      if (!Number.isInteger(b.index) || b.index < 0 || b.index >= BEARINGS.length) errors.push('Locked bearing is not in the catalog');
    } else {
      posIn(b.OD, 'bearing OD', M.Db, 'mm');
      posIn(b.C, 'bearing C', M.bearingN, 'N');
      posIn(b.C0, 'bearing C0', M.bearingN, 'N');
      if (b.bore !== undefined && b.bore !== null) {
        if (!finite(b.bore) || b.bore <= 0) errors.push('Locked bearing ID must be > 0 mm');
        else if (finite(b.OD) && b.bore >= b.OD) errors.push('Locked bearing ID must be smaller than its OD');
      }
    }
  }
  return errors;
}

function buildSpace(inputs: GearboxInputs, o: ResolvedOptions): Space {
  const lk = o.locks;
  const locked: AdvisorLockKey[] = [];
  const mark = (k: AdvisorLockKey, on: boolean) => { if (on) locked.push(k); };

  let Zps: number[];
  const zpLocked = lk.Zp !== undefined || (!o.ratioVary && !o.zpSet);
  if (lk.Zp !== undefined) Zps = [lk.Zp];
  else if (o.zpSet) Zps = [...o.zpSet];
  else Zps = o.ratioVary ? [...ZP_OPTIONS] : [inputs.Zp];

  let outer: OuterOpt[];
  const integral = inputs.outerPin.construction === 'integral';
  const shoulder = inputs.outerPin.construction === 'shoulderBolt';
  const standoffRing = inputs.outerPin.construction === 'standoff';
  if (lk.outerPin) {
    outer = [lk.outerPin.kind === 'catalog'
      ? (integral ? { ...catalogOuter(lk.outerPin.index), bolt: null }
        : shoulder ? catalogShoulder(lk.outerPin.index) : standoffRing ? catalogStandoff(lk.outerPin.index) : catalogOuter(lk.outerPin.index))
      : { od: lk.outerPin.od, shank: lk.outerPin.shank, bolt: null, custom: true }];
  } else if (integral) {
    // a machined ring has no catalog: the tooth radius is searched on a continuous grid
    outer = INTEGRAL_RR_OPTIONS.map((rr) => ({ od: 2 * rr, shank: 0, bolt: null, custom: false }));
  } else if (shoulder) {
    // shoulder bolts of the chosen unit system (metric by default), diameter ascending
    const sys = o.shoulderSystem;
    outer = SHOULDER_BOLT_OPTIONS.map((p, i) => ({ p, i }))
      .filter((x) => sys === 'both' || x.p.system === sys)
      .sort((a, b) => a.p.dia - b.p.dia)
      .map((x) => catalogShoulder(x.i));
  } else if (standoffRing) {
    // round standoffs of the chosen unit system (the shoulderSystem setting), OD ascending; for one OD the smaller bore
    // (stronger) first
    const sys = o.shoulderSystem;
    outer = OUTER_STANDOFF_OPTIONS.map((p, i) => ({ p, i }))
      .filter((x) => sys === 'both' || x.p.system === sys)
      .sort((a, b) => a.p.od - b.p.od || a.p.bore - b.p.bore)
      .map((x) => catalogStandoff(x.i));
  } else outer = OUTER_PIN_OPTIONS.map((_, i) => catalogOuter(i));

  let inner: InnerOpt[];
  if (lk.innerPin) {
    inner = [lk.innerPin.kind === 'catalog'
      ? catalogInner(lk.innerPin.index)
      : { od: lk.innerPin.od, bore: lk.innerPin.bore, thread: null, custom: true }];
  } else inner = INNER_PIN_OPTIONS.map((_, i) => catalogInner(i));

  let brgs: BrgOpt[];
  if (lk.bearing) {
    brgs = [lk.bearing.kind === 'catalog'
      ? catalogBearing(lk.bearing.index)
      : {
        name: lk.bearing.name?.trim() || `Custom ${lk.bearing.OD} mm`,
        bore: finite(lk.bearing.bore) ? lk.bearing.bore : null,
        OD: lk.bearing.OD, C: lk.bearing.C, C0: lk.bearing.C0, custom: true,
      }];
  } else brgs = BEARINGS.map((_, i) => catalogBearing(i));

  const space: Space = {
    Zps,
    Dfixed: lk.D !== undefined ? lk.D : null,
    eFixed: lk.e !== undefined ? lk.e : null,
    outer, inner,
    Zws: lk.Zw !== undefined ? [lk.Zw] : [...ZW_OPTIONS],
    Lfixed: lk.L !== undefined ? lk.L : null,
    discs: lk.discs !== undefined ? [lk.discs] : [1, 2],
    brgs,
    maxOD: lk.maxHousingOD !== undefined ? lk.maxHousingOD : Infinity,
    locked,
    allLocked: false,
  };
  mark('Zp', zpLocked);
  mark('D', space.Dfixed !== null);
  mark('e', space.eFixed !== null);
  mark('outerPin', !!lk.outerPin);
  mark('innerPin', !!lk.innerPin);
  mark('Zw', lk.Zw !== undefined);
  mark('L', space.Lfixed !== null);
  mark('discs', lk.discs !== undefined);
  mark('bearing', !!lk.bearing);
  space.allLocked = locked.length === ADVISOR_LOCK_KEYS.length;
  return space;
}

function buildInputs(base: GearboxInputs, sp: Space, c: Cand): GearboxInputs {
  const outer = sp.outer[c.pinIdx];
  const inner = sp.inner[c.inIdx];
  const brg = sp.brgs[c.brgIdx];
  return {
    ...base,
    Zp: c.Zp, Zw: c.Zw, D: c.D, e: c.e, L: c.L, rr: outer.od / 2, rw: inner.od / 2, Db: brg.OD,
    discs: c.discs, RwOverride: null, discShare: null,
    outerPin: {
      ...base.outerPin,
      shankDia: base.outerPin.construction === 'boltBushing' ? outer.shank : base.outerPin.shankDia,
      ...(base.outerPin.construction === 'standoff' && outer.standoffId ? { standoffId: outer.standoffId } : {}),
    },
    innerPin: {
      ...base.innerPin,
      od: base.innerPin.construction === 'standoff' ? inner.od : base.innerPin.od,
      bore: base.innerPin.construction === 'standoff' ? inner.bore : base.innerPin.bore,
    },
    bearing: { name: brg.name, C: brg.C, C0: brg.C0 },
  };
}

function makeDesign(slot: AdvisorSlot, base: GearboxInputs, sp: Space, c: Cand, result: GearboxResult): AdvisorDesign {
  const outer = sp.outer[c.pinIdx];
  const inner = sp.inner[c.inIdx];
  const brg = sp.brgs[c.brgIdx];
  const inputs = buildInputs(base, sp, c);
  const bolt = base.outerPin.construction === 'boltBushing';
  const shoulderBolt = base.outerPin.construction === 'shoulderBolt';
  const standoff = base.innerPin.construction === 'standoff';
  return {
    slot,
    inputs,
    result,
    Zp: c.Zp,
    ratio: c.Zp - 1,
    D: c.D,
    housingOD: result.derived.housingOD,
    e: c.e,
    K1: result.derived.K1,
    outerPinOD: outer.od,
    outerBolt: bolt || shoulderBolt || base.outerPin.construction === 'standoff' ? outer.bolt : null,
    shankDia: bolt ? outer.shank : null,
    outerCustom: outer.custom,
    innerPinOD: inner.od,
    innerPinBore: standoff ? inner.bore : null,
    innerThread: standoff ? inner.thread : null,
    innerCustom: inner.custom,
    Zw: c.Zw,
    Rw: result.derived.Rw,
    L: c.L,
    discs: c.discs,
    bearingName: brg.name,
    bearingOD: brg.OD,
    bearingBore: brg.bore,
    bearingCustom: brg.custom,
    massTotal_g: result.mass.total_g,
    maxUtilization: result.maxUtilization,
    coarseMaxUtilization: c.util,
    governingLabel: result.governing?.label ?? '',
    sameAsBest: false,
  };
}

function sameCand(a: Cand, b: Cand): boolean {
  return a.Zp === b.Zp && a.D === b.D && a.K1 === b.K1 && a.pinIdx === b.pinIdx && a.inIdx === b.inIdx &&
    a.Zw === b.Zw && a.L === b.L && a.brgIdx === b.brgIdx && a.discs === b.discs;
}

interface Group { Zp: number; D: number; pinIdx: number; od: number }

export function invalidAdvisor(errors: string[], target: number): AdvisorResult {
  return {
    valid: false, cancelled: false, errors, warnings: [], target, best: null,
    alternatives: { oneDisc: null, twoDisc: null, lightest: null, mostMargin: null },
    locked: [], maxHousingOD: null, zpSearched: null, closest: null, relaxHints: [],
    evaluated: 0, elapsedMs: 0,
  };
}

interface SearchOutcome {
  best: TopK; one: TopK; two: TopK; light: TopK; margin: TopK;
  evaluated: number;
}

interface ResolvedOptions {
  target: number;
  ratioVary: boolean;
  zpSet: number[] | null;
  Dmin: number; Dmax: number;
  altWindowMm: number; discAltWindowMm: number;
  npfCoarse: number; nthCoarse: number; npfFull: number; nthFull: number;
  minPinClearance: number;
  locks: AdvisorLocks;
  closest: boolean;
  hints: boolean;
  shoulderSystem: 'metric' | 'inch' | 'both';
}

/**
 * Progress of a run. `v` is the last fraction reported (never decreases); a coarse search maps its own 0..1 into
 * [lo, hi], the part of the whole run it occupies. `rings` / `maxRings` / `aborted`: the hint re-runs' work budget.
 */
interface ProgressState { v: number; lo: number; hi: number; rings?: number; maxRings?: number; aborted?: boolean }

/** Move the progress to `x` unless it is already past it (so the reported fraction never decreases); below 1. */
function bump(p: ProgressState, x: number): number {
  p.v = Math.max(p.v, Math.min(0.999, x));
  return p.v;
}

// ---------------------------------------------------------------------------
// The coarse search (generator so it can report progress and be cancelled).
//   mode 'target':  every check must be <= `target`; sorted by housing OD with early stop (the advisor proper)
//   mode 'closest': no target; branch-and-bound on the running k-th best max utilization
// ---------------------------------------------------------------------------

function* searchGen(
  base: GearboxInputs, sp: Space, o: ResolvedOptions, target: number, progressBase: ProgressState,
  mode: 'target' | 'closest' = 'target', excl?: Exclusions,
): Generator<AdvisorProgress, SearchOutcome, void> {
  const closestMode = mode === 'closest';
  const phase: AdvisorProgress['phase'] = closestMode ? 'closest' : 'search';
  // Every list keeps only the best entry per ring geometry: a near-limit geometry with many inner pin / Zw / bearing
  // variants cannot fill a list, so the full-resolution verification sees distinct geometries (the top entry of each
  // list is unchanged by this).
  const gkey = (c: Cand) => c.gk;
  const best = closestMode ? new TopK(cmpMargin, CLOSEST_K, gkey) : new TopK(cmpBest, TOPK_BEST, gkey);
  const one = new TopK(cmpBest, TOPK, gkey), two = new TopK(cmpBest, TOPK, gkey);
  const light = new TopK(cmpLight, TOPK, gkey), margin = new TopK(cmpMargin, TOPK, gkey);
  const exGeom = excl && excl.geom.size > 0 ? excl.geom : null;
  const exGz = excl && excl.gz.size > 0 ? excl.gz : null;
  const exGb = excl && excl.gb.size > 0 ? excl.gb : null;
  const exCand = excl && excl.cand.size > 0 ? excl.cand : null;

  // thr: the utilization every partial result must stay under. Fixed in target mode, shrinking in closest mode.
  let thr = closestMode ? CLOSEST_CAP : target;

  const Kc = base.Kc, Tdes = base.Tdes, Treq = base.Treq, KcLife = base.KcLife;
  const disc = base.discMaterial;
  const integral = base.outerPin.construction === 'integral';
  const ispec = integralSpecOf(base.outerPin);
  const EsRing = effectiveModulus(ringContactMaterial(base.outerPin), disc);
  const EsIn = effectiveModulus(base.innerPin.material, disc);
  const limRing = contactLimits(disc, ringContactMaterial(base.outerPin));
  const toothLim = Math.min(0.4 * ispec.housingMaterial.Sy, ispec.housingMaterial.sigmaF);
  const limIn = contactLimits(disc, base.innerPin.material);
  const boltLim = outerPinBendingLimit(base.outerPin);
  const soLim = innerPinBendingLimit(base.innerPin);
  // Inner pin bending model. The tied-ring moment per N*m is exactly M_hat(Zw, Zp, discs, L, gap) / Rw, so it is swept
  // once per (Zp, discs, L) for every Zw (at the coarse theta resolution) and rescaled by Rw inside the loops.
  const support = innerPinSupportOf(base);
  const ringHatCache = new Map<string, Float64Array>();
  const ringHat = (Zp: number, di: number, L: number): Float64Array => {
    const key = `${Zp}:${di}:${L}`;
    let h = ringHatCache.get(key);
    if (!h) {
      h = new Float64Array(64);
      for (const Zw of sp.Zws) {
        if (Zw < 0 || Zw >= 64) continue;
        const r = standoffRingUnit(Zw, Zp, o.nthCoarse, di, L, gap, 1);
        h[Zw] = support === 'ringPinned' ? r.pinned : r.clamped;
      }
      ringHatCache.set(key, h);
    }
    return h;
  };
  const stock = sp.Lfixed !== null
    ? [sp.Lfixed]
    : discStockFor(disc);
  const tMin = base.tMin, gap = base.gap, wall = base.wall;
  const rho = disc.density;
  let ligReq = tMin / thr;
  const Zps = sp.Zps;
  const allowOne = sp.discs.includes(1), allowTwo = sp.discs.includes(2);

  const K1s: number[] = [];
  for (let k = 0; ADVISOR_K1_MIN + k * ADVISOR_K1_STEP <= ADVISOR_K1_MAX + 1e-9; k++) {
    K1s.push(Math.round((ADVISOR_K1_MIN + k * ADVISOR_K1_STEP) * 1e6) / 1e6);
  }
  const nK = sp.eFixed !== null ? 1 : K1s.length;

  // Per-option precomputation
  const outerRr = sp.outer.map((p) => p.od / 2);
  const outerZ = sp.outer.map((p) =>
    outerPinSectionModulus({ ...base.outerPin, shankDia: p.shank, ...(p.standoffId ? { standoffId: p.standoffId } : {}) }, p.od / 2));
  const innerRw = sp.inner.map((p) => p.od / 2);
  const innerZ = sp.inner.map((p) =>
    innerPinSectionModulus({ ...base.innerPin, od: p.od, bore: p.bore }, p.od / 2));

  // Groups sorted by housing OD (then Zp, D, pin) so the target search can stop early and deterministically.
  // The closest search visits large housings first: they have the lowest utilization, so the bound tightens fast.
  const groups: Group[] = [];
  const Ds: number[] = [];
  if (sp.Dfixed !== null) Ds.push(sp.Dfixed);
  else for (let D = Math.ceil(o.Dmin); D <= o.Dmax; D++) Ds.push(D);
  for (const Zp of Zps) {
    for (const D of Ds) {
      const Rp = D / 2;
      for (let pi = 0; pi < sp.outer.length; pi++) {
        const rr = outerRr[pi];
        let od: number;
        if (integral) {
          // the housing grows with e (R_h = Rp + 2e - rr + c): the group carries the smallest one (lower bound)
          const eMin = sp.eFixed !== null ? sp.eFixed : (ADVISOR_K1_MIN * Rp) / Zp;
          od = 2 * (Rp + 2 * eMin - rr + ispec.rootClearance) + 2 * wall;
        } else {
          if (2 * Rp * Math.sin(Math.PI / Zp) - 2 * rr < o.minPinClearance) continue;
          od = D + 2 * rr + 2 * wall;
        }
        if (od > sp.maxOD + TOL) continue;
        groups.push({ Zp, D, pinIdx: pi, od });
      }
    }
  }
  if (closestMode) groups.sort((a, b) => b.od - a.od || a.Zp - b.Zp || a.D - b.D || a.pinIdx - b.pinIdx);
  else groups.sort((a, b) => a.od - b.od || a.Zp - b.Zp || a.D - b.D || a.pinIdx - b.pinIdx);

  let evaluated = 0;
  let bestOD = Infinity;     // housing OD of the best design found (target mode)
  let oneOD = Infinity, twoOD = Infinity;
  let lastYield = now();
  const cur = newCand();

  let planned = groups.length;
  for (let gi = 0; gi < groups.length; gi++) {
    if (progressBase.maxRings !== undefined && (progressBase.rings ?? 0) > progressBase.maxRings) { progressBase.aborted = true; break; }
    const grp = groups[gi];
    const od = grp.od;
    let wantOne = true, wantTwo = true;
    if (!closestMode) {
      // What does this group still have to contribute? A disc count with no design yet is searched up to
      // discAltWindowMm beyond the best; once it has one, only up to that design's housing OD (ties).
      const inWindow = od <= bestOD + o.altWindowMm + TOL;
      const inDiscWindow = od <= bestOD + o.discAltWindowMm + TOL;
      wantOne = allowOne && (bestOD === Infinity || inWindow || (oneOD === Infinity ? inDiscWindow : od <= oneOD + TOL));
      wantTwo = allowTwo && (bestOD === Infinity || inWindow || (twoOD === Infinity ? inDiscWindow : od <= twoOD + TOL));
      if (!wantOne && !wantTwo) {
        if (od > bestOD + o.discAltWindowMm) { planned = gi; break; }
        continue;
      }
      if (bestOD < Infinity && planned === groups.length) {
        // first time we know bestOD: estimate how many groups remain in range
        const lim = bestOD + (oneOD === Infinity || twoOD === Infinity ? o.discAltWindowMm : o.altWindowMm);
        let k = gi;
        while (k < groups.length && groups[k].od <= lim) k++;
        planned = k;
      }
    } else {
      wantOne = allowOne; wantTwo = allowTwo;
    }

    const { Zp, D, pinIdx } = grp;
    const Rp = D / 2;
    const rr = outerRr[pinIdx];
    const Zo = outerZ[pinIdx];

    for (let ki = 0; ki < nK; ki++) {
      let K1: number, e: number;
      if (sp.eFixed !== null) {
        e = sp.eFixed;
        K1 = (e * Zp) / Rp;
        if (!(K1 < 1)) continue;
      } else {
        K1 = K1s[ki];
        e = (K1 * Rp) / Zp;
      }
      const Rroot = Rp - e - rr;
      if (!(Rroot > 0)) continue;
      // integral ring: machinable teeth and the real housing OD of this eccentricity
      let candOD = od;
      let toothB = 0, toothH = 0, RhI = 0;
      let filletU = -1; // lazily computed per ring geometry
      if (integral) {
        const ig = integralGeometry(Zp, Rp, e, rr, ispec.rootClearance, ispec.toolRadius);
        if (!ig.protrudes || !ig.attached || !ig.separate || !ig.fillet.exists || !ig.fillet.fits) continue;
        candOD = 2 * ig.Rh + 2 * wall;
        if (candOD > sp.maxOD + TOL) continue;
        if (!closestMode && bestOD < Infinity && candOD > bestOD + o.discAltWindowMm + TOL) continue;
        toothB = ig.baseChord; toothH = ig.toothHeight; RhI = ig.Rh;
      }
      const filletUtil = (): number => {
        if (filletU < 0) {
          const c = filletClearanceCached(Zp, Rp, e, rr, RhI, ispec.toolRadius, o.nthCoarse, 64);
          filletU = c > 0 ? Math.min(UTIL_CAP, FILLET_CLEARANCE_MIN / c) : UTIL_CAP;
        }
        return filletU;
      };

      // Cheap geometric pre-scan: is there any inner pin / Zw / bearing that fits at all?
      let anyGeo = false;
      for (let ii = 0; ii < sp.inner.length && !anyGeo; ii++) {
        const dh = 2 * innerRw[ii] + 2 * e;
        const Rw = Rroot - dh / 2 - tMin;
        if (!(Rw > 0)) continue;
        for (let bi = 0; bi < sp.brgs.length && !anyGeo; bi++) {
          if (Rw - dh / 2 - sp.brgs[bi].OD / 2 < ligReq - TOL) continue;
          for (const Zw of sp.Zws) {
            if (2 * Rw * Math.sin(Math.PI / Zw) - dh >= ligReq - TOL) { anyGeo = true; break; }
          }
        }
      }
      if (!anyGeo) continue;

      const u = ringUnit(Zp, D, e, rr, o.npfCoarse, o.nthCoarse);
      if (progressBase.rings !== undefined) progressBase.rings++;
      if (u.undercut) continue;
      const cuspUtil = Number.isFinite(u.rhoMinConvex)
        ? (u.cusp ? Math.max(CUSP_RHO / u.rhoMinConvex, 1.0001) : CUSP_RHO / u.rhoMinConvex)
        : (u.cusp ? 1.0001 : 0);
      if (cuspUtil > thr) continue;

      for (let di = 1; di <= 2; di++) {
        if (di === 1 ? !wantOne : !wantTwo) continue;
        const s = di === 2 ? 0.55 : 1.0;
        const sStr = Math.sqrt(Kc * Tdes * s);
        const sLife = Math.sqrt(KcLife * Treq * s);
        const Fpk = u.F * Kc * Tdes * s;
        const Fstr = Kc * Tdes * s;
        for (const L of stock) {
          const p0 = u.P1 * Math.sqrt(EsRing / L);
          const uRS = (p0 * sStr) / limRing.strength;
          const uRL = (p0 * sLife) / limRing.life;
          if (uRS > thr || uRL > thr) continue;
          const span = di * L + (di + 1) * gap;
          const uBolt = integral
            ? toothRootStress(Fpk, L, toothB, toothH, ispec.housingMaterial).vonMises / toothLim
            : (Fpk * span / 4 / Zo) / boltLim;
          if (uBolt > thr) continue;
          const gk = `${Zp}|${D}|${K1}|${pinIdx}|${L}|${di}`;
          if (exGeom && exGeom.has(gk)) continue;
          const standoffArm = gap + (di - 1) * (L + gap) + L / 2;
          const hat = support === 'cantilever' ? null : ringHat(Zp, di, L);
          const base1 = Math.max(uRS, uRL, uBolt, cuspUtil);

          for (let ii = 0; ii < sp.inner.length; ii++) {
            const rw = innerRw[ii];
            const dh = 2 * rw + 2 * e;
            const Rw = Rroot - dh / 2 - tMin;
            if (!(Rw > 0)) continue;
            const invRin = 1 / rw - 1 / (dh / 2);
            const Zi = innerZ[ii];
            for (const Zw of sp.Zws) {
              const ligH = 2 * Rw * Math.sin(Math.PI / Zw) - dh;
              const uLH = ligH > 0 ? tMin / ligH : 99;
              if (uLH > thr) continue;
              const FIn = 4000 / (Zw * Rw);
              const p0In = Math.sqrt((FIn * EsIn * invRin) / (Math.PI * L));
              const uIS = (p0In * sStr) / limIn.strength;
              const uIL = (p0In * sLife) / limIn.life;
              if (uIS > thr || uIL > thr) continue;
              const uSO = (hat === null
                ? (FIn * Fstr * standoffArm) / Zi
                : ((Zw < 64 ? hat[Zw] : standoffRingUnit(Zw, Zp, o.nthCoarse, di, L, gap, 1)[support === 'ringPinned' ? 'pinned' : 'clamped'])
                  / Rw) * Fstr / Zi) / soLim;
              if (uSO > thr) continue;
              if (exGz && exGz.has(`${gk}|${ii}|${Zw}`)) continue;
              const base2 = Math.max(base1, uLH, uIS, uIL, uSO);

              const g = innerForceTable(Zw, Zp, o.nthCoarse);
              const Fb = bearingUnitLoad(u.sweep, g, Rw);
              const peak = Fb * Tdes * s;
              const working = Fb * Treq * s;
              const netBase = u.area - Zw * Math.PI * (dh / 2) * (dh / 2);

              for (let bi = 0; bi < sp.brgs.length; bi++) {
                const brg = sp.brgs[bi];
                const ligB = Rw - dh / 2 - brg.OD / 2;
                const uLB = ligB > 0 ? tMin / ligB : 99;
                if (uLB > thr) continue;
                const uBS = peak / brg.C0;
                if (uBS > thr) continue;
                let uBL = 0;
                if (working > 0 && base.reqLifeH > 0) {
                  const L10h = (Math.pow(brg.C / working, 3) * 1e6) / (60 * base.rpm);
                  uBL = base.reqLifeH / L10h;
                }
                if (uBL > thr) continue;
                const uF = integral ? filletUtil() : 0;
                if (uF > thr) continue;
                if (exGb && exGb.has(`${gk}|${ii}|${bi}`)) continue;
                if (exCand && exCand.has(`${gk}|${ii}|${Zw}|${bi}`)) continue;
                evaluated++;
                cur.util = Math.max(base2, uLB, uBS, uBL, uF);
                const net = netBase - Math.PI * (brg.OD / 2) * (brg.OD / 2);
                cur.mass = (Math.max(0, net) * L * rho / 1000) * di;
                cur.od = candOD; cur.discs = di;
                cur.Zp = Zp; cur.D = D; cur.K1 = K1; cur.e = e;
                cur.pinIdx = pinIdx; cur.inIdx = ii; cur.Zw = Zw; cur.L = L; cur.brgIdx = bi; cur.Rw = Rw; cur.gk = gk;
                best.add(cur);
                if (closestMode) {
                  if (best.items.length >= CLOSEST_K) {
                    const t2 = best.items[CLOSEST_K - 1].util;
                    if (t2 < thr) { thr = t2; ligReq = tMin / thr; }
                  }
                  continue;
                }
                (di === 1 ? one : two).add(cur);
                if (candOD <= bestOD + o.altWindowMm + TOL || bestOD === Infinity) {
                  light.add(cur);
                  margin.add(cur);
                }
                if (candOD < bestOD) bestOD = candOD;
                if (di === 1 && candOD < oneOD) oneOD = candOD;
                if (di === 2 && candOD < twoOD) twoOD = candOD;
              }
            }
          }
        }
      }
    }

    if (now() - lastYield > SLICE_MS) {
      lastYield = now();
      // The target search is about to be followed by the closest search and hints if nothing is found yet,
      // so it only claims 4/9 of its range (0.4 of the 0..0.9 of a first search) until a design exists.
      const local = ((gi + 1) / Math.max(planned, 1)) * (closestMode || bestOD < Infinity ? 1 : 4 / 9);
      const frac = bump(progressBase, progressBase.lo + (progressBase.hi - progressBase.lo) * Math.min(1, local));
      yield {
        phase, fraction: frac, evaluated,
        bestHousingOD: bestOD < Infinity ? bestOD : null, D,
      };
    }
  }
  if (!closestMode) {
    // Keep the window semantics of light/margin: drop entries beyond the final window
    const limit = bestOD + o.altWindowMm + TOL;
    light.items = light.items.filter((c) => c.od <= limit);
    margin.items = margin.items.filter((c) => c.od <= limit);
  }
  return { best, one, two, light, margin, evaluated };
}

// ---------------------------------------------------------------------------
// Target search + full-resolution verification
// ---------------------------------------------------------------------------

interface Verified { c: Cand; r: GearboxResult }

interface TargetOutcome {
  best?: Verified; one?: Verified; two?: Verified; light?: Verified; margin?: Verified;
  evaluated: number;
  warnings: string[];
}

function* targetPhase(
  inputs: GearboxInputs, sp: Space, o: ResolvedOptions, progress: ProgressState, bestOnly: boolean,
): Generator<AdvisorProgress, TargetOutcome, void> {
  const target = o.target;
  const fullCheck = (c: Cand): GearboxResult =>
    checkGearbox(buildInputs(inputs, sp, c), { npf: o.npfFull, nth: o.nthFull });
  const passes = (r: GearboxResult) => r.valid && r.maxUtilization <= target + 1e-9;

  let evaluated = 0;
  const warnings: string[] = [];
  let verified: Omit<TargetOutcome, 'evaluated' | 'warnings'> = {};

  // The coarse ranking is verified in order at full resolution. A candidate that fails is excluded (by what its failing
  // check depends on) and the ranking is walked further, re-running the coarse search when the next candidates are not
  // known yet, so the recommendation is the first design in coarse order that passes at full resolution. The target
  // itself never moves.
  const excl = newExclusions();
  let capped = false;
  for (let round = 0; round < MAX_VERIFY_ROUNDS; round++) {
    if (round > 0) { progress.lo = progress.v; progress.hi = progress.v + (0.99 - progress.v) * 0.5; }
    const outcome: SearchOutcome = yield* searchGen(inputs, sp, o, target, progress, 'target', excl);
    evaluated += outcome.evaluated;
    verified = {};
    const lastRound = round === MAX_VERIFY_ROUNDS - 1 || !!progress.aborted;
    const list = outcome.best.items;
    // A ring-level failure rules out every variant of that geometry, so the next entry is still the next candidate in
    // coarse order. Any other failure leaves unseen variants of the geometry that may rank before the next entry: search
    // again without the failed ones (on the last round the walk just goes on).
    let variantFail = false;
    for (const c of list) {
      const r = fullCheck(c);
      if (passes(r)) { verified.best = { c, r }; break; }
      if (!excludeFailure(excl, c, r, target)) {
        variantFail = true;
        if (!lastRound) break;
      }
    }
    // a full list that failed entirely: geometries beyond it have not been looked at yet
    const more = !verified.best && (variantFail || list.length >= TOPK_BEST);
    if (more && lastRound && !progress.aborted) capped = true;

    // an empty search is not worth reporting verification progress for
    const nLists = bestOnly ? 1 : 5;
    const vlo = Math.max(progress.v, progress.hi);
    const verifyStep = (k: number): AdvisorProgress => ({
      phase: 'verify', fraction: bump(progress, vlo + (0.99 - vlo) * (k / nLists)), evaluated,
      bestHousingOD: list[0]?.od ?? null, D: list[0]?.D ?? 0,
    });
    if (list.length) yield verifyStep(1);
    if (verified.best && !bestOnly) {
      const b = verified.best;
      const pickFirst = (l: TopK): Verified | undefined => {
        for (const c of l.items) {
          if (sameCand(c, b.c)) return b;
          if (isExcluded(excl, c)) continue;
          const r = fullCheck(c);
          if (passes(r)) return { c, r };
        }
        return undefined;
      };
      const alts: ['one' | 'two' | 'light' | 'margin', TopK][] = [
        ['one', outcome.one], ['two', outcome.two], ['light', outcome.light], ['margin', outcome.margin],
      ];
      for (let k = 0; k < alts.length; k++) {
        verified[alts[k][0]] = pickFirst(alts[k][1]);
        yield verifyStep(k + 2);
      }
    }
    if (verified.best || !more || lastRound) break;
  }
  if (capped) {
    warnings.push(`The search stopped after ${MAX_VERIFY_ROUNDS} rounds: the best candidates of the quick screen kept failing the full-resolution check.`);
  }
  return { ...verified, evaluated, warnings };
}

/** A candidate the full-resolution check already rejected (see excludeFailure). */
function isExcluded(x: Exclusions, c: Cand): boolean {
  return x.geom.has(c.gk) || x.gz.has(`${c.gk}|${c.inIdx}|${c.Zw}`) || x.gb.has(`${c.gk}|${c.inIdx}|${c.brgIdx}`) ||
    x.cand.has(`${c.gk}|${c.inIdx}|${c.Zw}|${c.brgIdx}`);
}

/** Closest design within the locks: the lowest full-resolution max utilization among the best coarse candidates. */
function* closestPhase(
  inputs: GearboxInputs, sp: Space, o: ResolvedOptions, progress: ProgressState,
): Generator<AdvisorProgress, { v: Verified | null; evaluated: number }, void> {
  // its own part of the bar, after whatever the target search used
  progress.lo = progress.v;
  progress.hi = progress.v < 0.9 ? 0.9 : progress.v + (0.999 - progress.v) * 0.5;
  const outcome: SearchOutcome = yield* searchGen(inputs, sp, o, o.target, progress, 'closest');
  let pick: Verified | null = null;
  for (const c of outcome.best.items) {
    const r = checkGearbox(buildInputs(inputs, sp, c), { npf: o.npfFull, nth: o.nthFull });
    if (!r.valid) continue;
    const cand: Cand = { ...c, util: r.maxUtilization };
    if (!pick || cmpMargin(cand, { ...pick.c, util: pick.r.maxUtilization }) < 0) pick = { c, r };
  }
  return { v: pick, evaluated: outcome.evaluated };
}

// ---------------------------------------------------------------------------
// Relax hints
// ---------------------------------------------------------------------------

const LOCK_NAMES: Record<AdvisorLockKey | 'maxHousingOD', string> = {
  Zp: 'gear ratio', D: 'pin circle D', e: 'eccentricity e', outerPin: 'outer pin size', innerPin: 'inner pin size',
  Zw: 'inner pin count Zw', L: 'disc thickness L', discs: 'number of discs', bearing: 'eccentric bearing',
  maxHousingOD: 'housing OD limit',
};

const trimNum = (x: number, dp: number) => String(parseFloat(x.toFixed(dp)));

function hintFor(key: AdvisorLockKey | 'maxHousingOD', d: AdvisorDesign): { value: string; sentence: string } {
  const outer = d.inputs.outerPin.construction === 'integral'
    ? `machined teeth of radius ${trimNum(d.outerPinOD / 2, 2)} mm`
    : d.inputs.outerPin.construction === 'solid'
    ? `${trimNum(d.outerPinOD, 2)} mm solid pins`
    : d.inputs.outerPin.construction === 'shoulderBolt'
    ? `${trimNum(d.outerPinOD, 3)} mm shoulder bolts${d.outerBolt ? ` (${d.outerBolt})` : ''}`
    : d.inputs.outerPin.construction === 'standoff'
    ? `${trimNum(d.outerPinOD, 3)} mm round standoffs${d.outerBolt ? ` (${d.outerBolt})` : ''}`
    : d.outerBolt ? `${trimNum(d.outerPinOD, 2)} mm bushings on ${d.outerBolt} bolts` : `${trimNum(d.outerPinOD, 2)} mm bushings`;
  const inner = d.inputs.innerPin.construction === 'solid'
    ? `${trimNum(d.innerPinOD, 2)} mm solid pins`
    : d.innerThread ? `${trimNum(d.innerPinOD, 2)} mm ${d.innerThread} standoffs` : `${trimNum(d.innerPinOD, 2)} mm standoffs`;
  switch (key) {
    case 'Zp': return { value: `${d.ratio}:1`, sentence: `a ratio of ${d.ratio}:1 (Zp ${d.Zp}) passes` };
    case 'D': return { value: `${trimNum(d.D, 1)} mm`, sentence: `a pin circle of ${trimNum(d.D, 1)} mm passes` };
    case 'e': return { value: `${trimNum(d.e, 3)} mm`, sentence: `e = ${trimNum(d.e, 3)} mm (K1 ${trimNum(d.K1, 3)}) passes` };
    case 'outerPin': return { value: outer, sentence: `${outer} pass` };
    case 'innerPin': return { value: inner, sentence: `${inner} pass` };
    case 'Zw': return { value: String(d.Zw), sentence: `${d.Zw} inner pins pass` };
    case 'L': return { value: `${trimNum(d.L, 3)} mm`, sentence: `${trimNum(d.L, 3)} mm passes` };
    case 'discs': return { value: String(d.discs), sentence: `${d.discs} disc${d.discs > 1 ? 's' : ''} pass${d.discs > 1 ? '' : 'es'}` };
    case 'bearing': return { value: d.bearingName, sentence: `the ${d.bearingName} bearing passes` };
    case 'maxHousingOD': return { value: `${trimNum(d.housingOD, 1)} mm`, sentence: `a housing of ${trimNum(d.housingOD, 1)} mm passes` };
  }
}

function releasedOptions(o: ResolvedOptions, key: AdvisorLockKey | 'maxHousingOD'): ResolvedOptions {
  const locks: AdvisorLocks = { ...o.locks };
  let ratioVary = o.ratioVary;
  if (key === 'maxHousingOD') delete locks.maxHousingOD;
  else if (key === 'Zp') { delete locks.Zp; ratioVary = true; }
  else delete locks[key];
  const zpSet = key === 'Zp' ? null : o.zpSet;
  // alternatives are not needed for a hint: stop as soon as the best housing OD is settled
  // ...and the screening can be coarser (half resolution, about 4x faster): every hint is verified at full resolution
  return {
    ...o, locks, ratioVary, zpSet, altWindowMm: 0, discAltWindowMm: 0,
    npfCoarse: Math.max(200, Math.round(o.npfCoarse / 2)), nthCoarse: Math.max(24, Math.round(o.nthCoarse / 2)),
  };
}

/**
 * Work cap for all hint re-runs together, in ring-contact evaluations (the unit of search cost, about 15-30 us
 * each at the hint resolution). Deterministic, unlike a wall-clock limit. Roughly 3 s; a re-run that cannot finish
 * inside it is reported as skipped, never as "no hint".
 */
const HINT_RING_BUDGET = 150000;

function* hintsPhase(
  inputs: GearboxInputs, sp: Space, o: ResolvedOptions, progress: ProgressState,
): Generator<AdvisorProgress, { hints: RelaxHint[]; evaluated: number; skipped: (AdvisorLockKey | 'maxHousingOD')[] }, void> {
  // the ratio re-run is the most expensive (8 values of Zp), so it goes last and gets what is left of the budget
  const keys: (AdvisorLockKey | 'maxHousingOD')[] = sp.locked.filter((k) => k !== 'Zp');
  if (sp.maxOD < Infinity) keys.push('maxHousingOD');
  if (sp.locked.includes('Zp') || (o.zpSet && o.locks.Zp === undefined)) keys.push('Zp');
  const hints: RelaxHint[] = [];
  const skipped: (AdvisorLockKey | 'maxHousingOD')[] = [];
  let evaluated = 0;
  let ringsLeft = HINT_RING_BUDGET;
  const lo = progress.v;
  const span = Math.max(0, 0.999 - lo);
  for (let ki = 0; ki < keys.length; ki++) {
    const key = keys[ki];
    const ro = releasedOptions(o, key);
    const sp2 = buildSpace(inputs, ro);
    const sub: ProgressState = { v: 0, lo: 0, hi: 0.9, rings: 0, maxRings: ringsLeft };
    const gen = targetPhase(inputs, sp2, ro, sub, true);
    let out: TargetOutcome;
    for (;;) {
      const step = gen.next();
      if (step.done) { out = step.value; break; }
      const p = step.value;
      yield { ...p, phase: 'hints', fraction: bump(progress, lo + span * ((ki + Math.min(1, p.fraction)) / keys.length)) };
    }
    evaluated += out.evaluated;
    ringsLeft = Math.max(0, ringsLeft - (sub.rings ?? 0));
    if (sub.aborted && !out.best) skipped.push(key);
    if (out.best) {
      const d = makeDesign('best', inputs, sp2, out.best.c, out.best.r);
      const h = hintFor(key, d);
      const verb = key === 'maxHousingOD' ? 'Raise the housing limit' : `Unlock ${LOCK_NAMES[key]}`;
      hints.push({
        key,
        name: LOCK_NAMES[key],
        value: h.value,
        text: `${verb}: ${h.sentence} (housing ${trimNum(d.housingOD, 1)} mm, the highest check at ${utilText(d.maxUtilization)}).`,
        design: d,
      });
    }
    bump(progress, lo + span * ((ki + 1) / keys.length));
  }
  hints.sort((a, b) => a.design.housingOD - b.design.housingOD || keys.indexOf(a.key) - keys.indexOf(b.key));
  return { hints, evaluated, skipped };
}

// ---------------------------------------------------------------------------
// Main generator
// ---------------------------------------------------------------------------

/** Sorted, unique integers from 8 to 200, or null when nothing usable was given. */
function cleanZpSet(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  const out = [...new Set(v.filter((z): z is number => finite(z) && Number.isInteger(z) && z >= 8 && z <= 200))].sort((a, b) => a - b);
  return out.length ? out : null;
}

function resolveOptions(opts: AdvisorOptions): ResolvedOptions {
  return {
    target: clampTarget(opts.target),
    ratioVary: opts.ratioVary ?? false,
    zpSet: cleanZpSet(opts.zpSet),
    Dmin: opts.Dmin ?? ADVISOR_D_MIN,
    Dmax: opts.Dmax ?? ADVISOR_D_MAX,
    altWindowMm: opts.altWindowMm ?? 15,
    discAltWindowMm: opts.discAltWindowMm ?? 40,
    npfCoarse: opts.npfCoarse ?? 1500,
    nthCoarse: opts.nthCoarse ?? 120,
    npfFull: opts.npfFull ?? DEFAULT_NPF,
    nthFull: opts.nthFull ?? DEFAULT_NTH,
    // outer pins that overlap are never a design, whatever gap is asked for
    minPinClearance: Math.max(0, finite(opts.minPinClearance) ? opts.minPinClearance : 1),
    locks: { ...(opts.locks ?? {}) },
    closest: opts.closest ?? true,
    hints: opts.hints ?? true,
    shoulderSystem: opts.shoulderSystem === 'inch' || opts.shoulderSystem === 'both' ? opts.shoulderSystem : 'metric',
  };
}

/** True when the minimum outer pin gap alone rules out every (Zp, D, outer pin) combination of the space. */
function pinGapBlocksAll(inputs: GearboxInputs, sp: Space, o: ResolvedOptions): boolean {
  if (inputs.outerPin.construction === 'integral') return false;
  const Ds: number[] = [];
  if (sp.Dfixed !== null) Ds.push(sp.Dfixed);
  else for (let D = Math.ceil(o.Dmin); D <= o.Dmax; D++) Ds.push(D);
  if (!Ds.length || !sp.outer.length) return false;
  for (const Zp of sp.Zps) {
    for (const D of Ds) {
      for (const p of sp.outer) if (D * Math.sin(Math.PI / Zp) - p.od >= o.minPinClearance) return false;
    }
  }
  return true;
}

/** The single candidate of a fully locked space. */
function onlyCand(inputs: GearboxInputs, sp: Space): Cand {
  const Zp = sp.Zps[0];
  const D = sp.Dfixed as number;
  const e = sp.eFixed as number;
  const c = newCand();
  c.Zp = Zp; c.D = D; c.e = e; c.K1 = (e * Zp) / (D / 2);
  c.pinIdx = 0; c.inIdx = 0; c.Zw = sp.Zws[0]; c.L = sp.Lfixed as number; c.brgIdx = 0; c.discs = sp.discs[0];
  c.od = D + sp.outer[0].od + 2 * inputs.wall;
  if (inputs.outerPin.construction === 'integral') {
    const ig = integralSpecOf(inputs.outerPin);
    c.od = 2 * (D / 2 + 2 * e - sp.outer[0].od / 2 + ig.rootClearance) + 2 * inputs.wall;
  }
  return c;
}

function* adviseGen(inputs: GearboxInputs, opts: AdvisorOptions): Generator<AdvisorProgress, AdvisorResult, void> {
  const t0 = now();
  const target = clampTarget(opts.target);
  const v = validateGearboxInputsForAdvisor(inputs);
  if (v.errors.length) return invalidAdvisor(v.errors, target);
  const lockErrors = validateAdvisorLocks(inputs, opts.locks);
  if (lockErrors.length) return invalidAdvisor(lockErrors, target);

  const o = resolveOptions(opts);
  const sp = buildSpace(inputs, o);
  const warnings: string[] = [...v.warnings];
  const progress: ProgressState = { v: 0, lo: 0, hi: 0.9 };
  let evaluated = 0;

  const res: AdvisorResult = {
    valid: true, cancelled: false, errors: [], warnings, target, best: null,
    alternatives: { oneDisc: null, twoDisc: null, lightest: null, mostMargin: null },
    locked: sp.locked, maxHousingOD: Number.isFinite(sp.maxOD) ? sp.maxOD : null,
    zpSearched: o.zpSet && o.locks.Zp === undefined ? [...o.zpSet] : null,
    closest: null, relaxHints: [], evaluated: 0, elapsedMs: 0,
  };
  const motorRatio = o.zpSet != null && o.locks.Zp === undefined;
  const anyLock = sp.locked.some((k) => k !== 'Zp') || o.locks.Zp !== undefined || Number.isFinite(sp.maxOD) || motorRatio;

  let tgt: TargetOutcome = { evaluated: 0, warnings: [] };
  let closestV: Verified | null = null;

  if (sp.allLocked) {
    // Everything is fixed: just evaluate that one design at full resolution.
    const c = onlyCand(inputs, sp);
    const r = checkGearbox(buildInputs(inputs, sp, c), { npf: o.npfFull, nth: o.nthFull });
    evaluated = 1;
    if (!r.valid) {
      warnings.push(`These locked values do not make a valid gearbox: ${r.errors[0] ?? 'check the inputs'}.`);
    } else if (inputs.outerPin.construction !== 'integral' && r.derived.pinClearance < o.minPinClearance - TOL) {
      // the same rule the search applies to every (Zp, D, outer pin) it tries
      warnings.push(`The locked outer pins are ${trimNum(r.derived.pinClearance, 2)} mm apart edge to edge; the advisor needs at least ${trimNum(o.minPinClearance, 2)} mm.`);
    } else if (r.derived.housingOD > sp.maxOD + TOL) {
      warnings.push(`The locked design has a housing OD of ${trimNum(r.derived.housingOD, 1)} mm, above the ${trimNum(sp.maxOD, 1)} mm limit.`);
    } else if (r.maxUtilization <= target + 1e-9) {
      tgt = { best: { c: { ...c, util: r.maxUtilization }, r }, evaluated: 1, warnings: [] };
    } else {
      closestV = { c: { ...c, util: r.maxUtilization }, r };
    }
  } else {
    tgt = yield* targetPhase(inputs, sp, o, progress, false);
    evaluated += tgt.evaluated;
    warnings.push(...tgt.warnings);
  }

  const bestV = tgt.best;
  if (bestV) res.best = makeDesign('best', inputs, sp, bestV.c, bestV.r);
  const mk = (slot: AdvisorSlot, x?: Verified): AdvisorDesign | null => {
    if (!x) return null;
    const d = makeDesign(slot, inputs, sp, x.c, x.r);
    d.sameAsBest = !!bestV && sameCand(x.c, bestV.c);
    return d;
  };
  if (sp.allLocked) {
    // one design: it is every alternative that applies
    if (bestV) {
      const only = (slot: AdvisorSlot): AdvisorDesign => ({ ...makeDesign(slot, inputs, sp, bestV.c, bestV.r), sameAsBest: true });
      res.alternatives.oneDisc = bestV.c.discs === 1 ? only('oneDisc') : null;
      res.alternatives.twoDisc = bestV.c.discs === 2 ? only('twoDisc') : null;
      res.alternatives.lightest = only('lightest');
      res.alternatives.mostMargin = only('mostMargin');
    }
  } else {
    res.alternatives.oneDisc = mk('oneDisc', tgt.one);
    res.alternatives.twoDisc = mk('twoDisc', tgt.two);
    res.alternatives.lightest = mk('lightest', tgt.light);
    res.alternatives.mostMargin = mk('mostMargin', tgt.margin);
  }

  if (!res.best) {
    // Nothing meets the target: find the closest design within the locks.
    if (!sp.allLocked && o.closest) {
      const cl = yield* closestPhase(inputs, sp, o, progress);
      evaluated += cl.evaluated;
      closestV = cl.v;
      // A coarse-resolution false negative: the closest design may actually pass at full resolution.
      if (closestV && closestV.r.maxUtilization <= target + 1e-9) {
        res.best = makeDesign('best', inputs, sp, closestV.c, closestV.r);
        closestV = null;
      }
    }
    if (closestV) res.closest = makeDesign('closest', inputs, sp, closestV.c, closestV.r);
  }

  if (!res.best) {
    warnings.push(
      anyLock
        ? `No design meets the target utilization ${utilText(target)} with these locks.`
        : `No design up to D = ${o.Dmax} mm meets the target utilization ${utilText(target)}. ` +
          'Try a higher target, lower loads, a stronger disc material or allow the ratio to vary.',
    );
    if (res.closest) {
      warnings.push(
        `The closest design reaches a maximum utilization of ${utilText(res.closest.maxUtilization)}, governed by ${res.closest.governingLabel}.`,
      );
    } else if (!sp.allLocked) {
      warnings.push(pinGapBlocksAll(inputs, sp, o)
        ? `No geometrically valid design exists within these locks: the outer pins would be less than ${trimNum(o.minPinClearance, 2)} mm apart edge to edge at every pin circle and pin size allowed.`
        : 'No geometrically valid design exists within these locks.');
    }
    if (motorRatio) {
      const z = o.zpSet as number[];
      warnings.push(`The ratio was limited to Zp ${z.length > 1 ? `${z[0]} to ${z[z.length - 1]}` : z[0]} by the motor.`);
    }
    if (o.hints && sp.locked.length + (Number.isFinite(sp.maxOD) ? 1 : 0) + (motorRatio ? 1 : 0) > 0) {
      const h = yield* hintsPhase(inputs, sp, o, progress);
      evaluated += h.evaluated;
      res.relaxHints = h.hints;
      if (h.skipped.length) {
        warnings.push(`Too large to check quickly, so no hint was computed for: ${h.skipped.map((k) => LOCK_NAMES[k]).join(', ')}.`);
      }
    }
  }

  if (inputs.discShare != null) {
    warnings.push('A manual disc share is ignored by the advisor: it uses 1.0 for one disc and 0.55 for two.');
  }
  res.evaluated = evaluated;
  res.elapsedMs = now() - t0;
  return res;
}

function validateGearboxInputsForAdvisor(inp: GearboxInputs): { errors: string[]; warnings: string[] } {
  try {
    const v = validateGearboxInputs({ ...inp, D: 400, e: 0.5, RwOverride: null });
    // the standoff fit depends on e (and the advisor picks the inner pins): every design is checked in full anyway
    return { errors: v.errors.filter((m) => !m.startsWith(STANDOFF_FIT_PREFIX)), warnings: [] };
  } catch (err) {
    return { errors: [`Input could not be read: ${err instanceof Error ? err.message : String(err)}`], warnings: [] };
  }
}

/** A result object meaning "the job was cancelled". */
export function cancelledAdvisorResult(target: number): AdvisorResult {
  return { ...invalidAdvisor([], target), cancelled: true };
}

/**
 * "Use tolerance Kc": the search runs with the tolerance factors written into Kc / Kc_life (switch off), and every design
 * it returns gets the user's typed factors and the switch back, so applying a design keeps the setting.
 */
function kcFor(inputs: GearboxInputs, opts: AdvisorOptions): { inp: GearboxInputs; restore: (r: AdvisorResult) => AdvisorResult } {
  if (inputs.useToleranceKc !== true) return { inp: inputs, restore: (r) => r };
  const inp = withResolvedKc(inputs, opts.toleranceKc);
  const back = (d: AdvisorDesign | null) => {
    if (d) d.inputs = { ...d.inputs, Kc: inputs.Kc, KcLife: inputs.KcLife, useToleranceKc: true };
  };
  return {
    inp,
    restore: (r) => {
      back(r.best);
      back(r.closest);
      for (const d of Object.values(r.alternatives)) back(d);
      for (const h of r.relaxHints) back(h.design);
      return r;
    },
  };
}

/** Synchronous advisor (tests, small jobs). Never throws. */
export function adviseDesign(
  inputsIn: GearboxInputs, opts: AdvisorOptions = {}, hooks?: RunHooks<AdvisorProgress>,
): AdvisorResult {
  try {
    const { inp: inputs, restore } = kcFor(inputsIn, opts);
    const r = runSync(adviseGen(inputs, opts), hooks);
    return r ? restore(r) : cancelledAdvisorResult(clampTarget(opts.target));
  } catch (err) {
    return invalidAdvisor([`Advisor failed: ${err instanceof Error ? err.message : String(err)}`], clampTarget(opts.target));
  }
}

/** Async advisor: yields to the event loop between slices so it can be cancelled. Never throws. */
export async function adviseDesignAsync(
  inputsIn: GearboxInputs, opts: AdvisorOptions = {}, hooks?: RunHooks<AdvisorProgress>,
): Promise<AdvisorResult> {
  try {
    const { inp: inputs, restore } = kcFor(inputsIn, opts);
    const r = await runAsync(adviseGen(inputs, opts), hooks);
    return r ? restore(r) : cancelledAdvisorResult(clampTarget(opts.target));
  } catch (err) {
    return invalidAdvisor([`Advisor failed: ${err instanceof Error ? err.message : String(err)}`], clampTarget(opts.target));
  }
}
