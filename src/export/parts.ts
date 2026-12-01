// Part geometry for the DXF export. Pure: GearboxInputs (+ allowances) in, entity lists out. All lengths in mm.
//
// Parts (each drawn about its own origin, one DXF layer per part, labels on NOTES):
//   DISC          profile polyline (SPEC "actual profile" = pin-centre path offset inward by rr + clearance),
//                 centre bore circle, Zw inner holes (dh = 2*rw + 2*e) on radius Rw
//   HOUSING       outline circle at the housing OD, Zp pin holes on the pin circle, optional centre hole; for an integral
//                 (machined) ring: the internal tooth profile with tool fillets as one closed polyline, the outline and
//                 optional mounting holes on a bolt circle in the middle of the wall
//   OUTPUT_PLATE  Zw holes on radius Rw, outline circle, optional centre hole (output plate and tie plate share it)
//   CAM           bearing-ID circle offset by e from the input-shaft hole (second cam at 180 deg for two discs)
//   PINS          cross-sections: outer bushing (or solid pin), bolt shank, inner standoff (or solid pin)

import {
  BEARINGS,
  INNER_PIN_OPTIONS,
  MATERIALS,
  createGearboxModel,
  dxfClearancesOf,
  dxfToleranceErrors,
  REAMED_HOLE_PLAY,
  STANDOFF_MATERIAL_LABEL,
  outerStandoffBore,
  outerStandoffFor,
  outerStandoffSpecOf,
  shoulderBoltFor,
  ringProfile,
  type GearboxInputs,
  type GearboxModel,
  type MaterialProps,
} from '../calc';
import {
  DEFAULT_LAYER_COLORS,
  IN_MM,
  NOTES_LAYER,
  asciiText,
  entityExtents,
  geometryExtents,
  textWidth,
  translateEntities,
  writeDxf,
  type DxfEntity,
  type DxfExtents,
  type DxfLayer,
  type DxfPoint,
  type DxfUnits,
} from './dxf';

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface ExportOptions {
  /** Unit of the written file. */
  units: DxfUnits;
  /**
   * Profile offset / clearance, mm. Positive shrinks the disc: the profile is offset by rr + clearance.
   * Mirrors the gearbox input `tolerance.profileClearance` (the one source of truth, CLAUDE.md Addition 13): buildParts
   * always takes it from the inputs and ignores this field. Kept so stored options and old callers still type-check.
   */
  profileClearance: number;
  /** Polyline points per lobe. null = choose the count from `maxChordError` instead. Default 120. */
  pointsPerLobe: number | null;
  /** Largest allowed gap between the polyline chords and the true profile, mm (used when pointsPerLobe is null). */
  maxChordError: number;
  /**
   * Extra diameter added to the disc centre bore, mm. Default 0. (The Zw inner holes take the gearbox input
   * `tolerance.innerHoleClearance` instead.)
   */
  discHoleClearance: number;
  /**
   * Extra diameter on pin / bolt holes in the plates and on the bushing bore, mm. Mirrors 2 x the gearbox input
   * `tolerance.holePlay` (radial): buildParts always takes it from the inputs and ignores this field.
   */
  pinHoleClearance: number;
  /** Input shaft diameter for the cam, mm. Default 5. */
  shaftDia: number;
  /** Eccentric bearing inner diameter (= cam outside diameter), mm. null = look up the bearing in the catalog. */
  bearingBore: number | null;
  /** Centre hole in the housing plate */
  housingCentreHole: boolean;
  housingCentreDia: number;
  /** Output / tie plate outline diameter, mm. null = 2*Rw + inner pin OD + 2*4 mm. */
  plateOutlineDia: number | null;
  outputCentreHole: boolean;
  outputCentreDia: number;
  /** Integral ring housing: mounting holes on a bolt circle in the middle of the wall (0 = none). Default 6. */
  housingHoleCount: number;
  /** Integral ring housing: mounting hole diameter, mm. Default 3.4 (M3 clearance). */
  housingHoleDia: number;
  /**
   * Outer standoffs located in pockets: pocket depth in each plate, mm (a note on the drawing). null = 1.5 mm, or 1/16"
   * (1.5875 mm) when the file is in inches.
   */
  standoffPocketDepth: number | null;
}

export const DEFAULT_EXPORT_OPTIONS: Readonly<ExportOptions> = Object.freeze({
  units: 'mm',
  profileClearance: 0,
  pointsPerLobe: 120,
  maxChordError: 0.005,
  discHoleClearance: 0,
  pinHoleClearance: 0.2,
  shaftDia: 5,
  bearingBore: null,
  housingCentreHole: false,
  housingCentreDia: 10,
  plateOutlineDia: null,
  outputCentreHole: false,
  outputCentreDia: 10,
  housingHoleCount: 6,
  housingHoleDia: 3.4,
  standoffPocketDepth: null,
});

/** Default standoff pocket depth: 1.5 mm, or 1/16" in an inch file. */
export function defaultPocketDepth(units: DxfUnits): number {
  return units === 'in' ? 25.4 / 16 : 1.5;
}

/** Margin of plate material around the inner pin holes for the default output plate outline, mm (each side). */
export const OUTPUT_PLATE_MARGIN = 4;
/** Hard limits that keep a typed number from producing an absurd file. */
export const EXPORT_LIMITS = { pointsPerLobe: [12, 2000], maxChordError: [0.0005, 1], maxClearance: 50, maxDia: 2000, maxTotalPoints: 100000 } as const;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Fill any missing or non-numeric field from the defaults (for localStorage / hand-edited input). */
export function normalizeExportOptions(raw: unknown): ExportOptions {
  const d: ExportOptions = { ...DEFAULT_EXPORT_OPTIONS };
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Record<string, unknown>;
  const num = <K extends keyof ExportOptions>(k: K) => { if (isNum(r[k])) (d as unknown as Record<string, unknown>)[k] = r[k]; };
  const bool = <K extends keyof ExportOptions>(k: K) => { if (typeof r[k] === 'boolean') (d as unknown as Record<string, unknown>)[k] = r[k]; };
  if (r.units === 'mm' || r.units === 'in') d.units = r.units;
  for (const k of ['profileClearance', 'maxChordError', 'discHoleClearance', 'pinHoleClearance', 'shaftDia', 'housingCentreDia', 'outputCentreDia', 'housingHoleCount', 'housingHoleDia'] as const) num(k);
  if (r.pointsPerLobe === null || isNum(r.pointsPerLobe)) d.pointsPerLobe = r.pointsPerLobe as number | null;
  if (r.bearingBore === null || isNum(r.bearingBore)) d.bearingBore = r.bearingBore as number | null;
  if (r.plateOutlineDia === null || isNum(r.plateOutlineDia)) d.plateOutlineDia = r.plateOutlineDia as number | null;
  if (r.standoffPocketDepth === null || isNum(r.standoffPocketDepth)) d.standoffPocketDepth = r.standoffPocketDepth as number | null;
  bool('housingCentreHole');
  bool('outputCentreHole');
  return d;
}

/** Messages per field, for inline validation. An empty object means the options are usable. */
export function validateExportOptions(o: ExportOptions): Partial<Record<keyof ExportOptions, string>> {
  const e: Partial<Record<keyof ExportOptions, string>> = {};
  const L = EXPORT_LIMITS;
  if (!isNum(o.profileClearance) || Math.abs(o.profileClearance) > L.maxClearance) e.profileClearance = `Enter a clearance between -${L.maxClearance} and ${L.maxClearance} mm`;
  if (o.pointsPerLobe !== null && (!isNum(o.pointsPerLobe) || o.pointsPerLobe < L.pointsPerLobe[0] || o.pointsPerLobe > L.pointsPerLobe[1])) {
    e.pointsPerLobe = `Points per lobe must be ${L.pointsPerLobe[0]} to ${L.pointsPerLobe[1]}`;
  }
  if (!isNum(o.maxChordError) || o.maxChordError < L.maxChordError[0] || o.maxChordError > L.maxChordError[1]) {
    e.maxChordError = `Chord error must be ${L.maxChordError[0]} to ${L.maxChordError[1]} mm`;
  }
  if (!isNum(o.discHoleClearance) || o.discHoleClearance < -1 || o.discHoleClearance > L.maxClearance) e.discHoleClearance = `Enter a clearance between -1 and ${L.maxClearance} mm`;
  if (!isNum(o.pinHoleClearance) || o.pinHoleClearance < 0 || o.pinHoleClearance > L.maxClearance) e.pinHoleClearance = `Enter a clearance between 0 and ${L.maxClearance} mm`;
  if (!isNum(o.shaftDia) || o.shaftDia <= 0 || o.shaftDia > L.maxDia) e.shaftDia = 'Shaft diameter must be greater than 0';
  if (o.bearingBore !== null && (!isNum(o.bearingBore) || o.bearingBore <= 0 || o.bearingBore > L.maxDia)) e.bearingBore = 'Bearing ID must be greater than 0';
  if (o.plateOutlineDia !== null && (!isNum(o.plateOutlineDia) || o.plateOutlineDia <= 0 || o.plateOutlineDia > L.maxDia)) e.plateOutlineDia = 'Outline diameter must be greater than 0';
  if (o.housingCentreHole && (!isNum(o.housingCentreDia) || o.housingCentreDia <= 0 || o.housingCentreDia > L.maxDia)) e.housingCentreDia = 'Centre hole diameter must be greater than 0';
  if (o.outputCentreHole && (!isNum(o.outputCentreDia) || o.outputCentreDia <= 0 || o.outputCentreDia > L.maxDia)) e.outputCentreDia = 'Centre hole diameter must be greater than 0';
  if (!isNum(o.housingHoleCount) || !Number.isInteger(o.housingHoleCount) || o.housingHoleCount < 0 || o.housingHoleCount > 64) e.housingHoleCount = 'Mounting holes must be a whole number from 0 to 64';
  if (!isNum(o.housingHoleDia) || o.housingHoleDia <= 0 || o.housingHoleDia > L.maxDia) e.housingHoleDia = 'Mounting hole diameter must be greater than 0';
  if (o.standoffPocketDepth !== null && (!isNum(o.standoffPocketDepth) || o.standoffPocketDepth <= 0 || o.standoffPocketDepth > 100)) e.standoffPocketDepth = 'Pocket depth must be greater than 0 (at most 100 mm)';
  return e;
}

// ---------------------------------------------------------------------------
// Disc profile
// ---------------------------------------------------------------------------

export interface ProfileResult {
  points: DxfPoint[];
  /** Largest distance between a chord and the true profile at its mid-parameter, mm */
  chordError: number;
  /** Smallest convex-lobe radius of curvature of the offset profile (Infinity if none), mm */
  minLobeRadius: number;
  /** A lobe radius of curvature below 0.3 mm (or an undercut) at this offset */
  cusp: boolean;
  /** The polyline provably does not cross itself (star-shaped about the origin), or an exact test found no crossing */
  simple: boolean;
}

/** SPEC cusp threshold: any 0 < rho_a < 0.3 mm. */
const CUSP_RHO = 0.3;

interface PathSample { x: number; y: number; kt: number }

/** Pin-centre path point and its curvature at parameter p, offset inward by `off`: (X - off*nx, Y - off*ny). */
function profileAt(Zp: number, Rp: number, e: number, off: number, p: number): PathSample {
  const c = Math.cos(p), s = Math.sin(p), cz = Math.cos(Zp * p), sz = Math.sin(Zp * p);
  const X = Rp * c - e * cz, Y = Rp * s - e * sz;
  const dX = -Rp * s + e * Zp * sz, dY = Rp * c - e * Zp * cz;
  const ddX = -Rp * c + e * Zp * Zp * cz, ddY = -Rp * s + e * Zp * Zp * sz;
  const sq = dX * dX + dY * dY;
  const len = Math.sqrt(sq);
  const kt = (dX * ddY - dY * ddX) / (sq * len);
  return { x: X - (off * dY) / len, y: Y + (off * dX) / len, kt };
}

/** Do segments (a,b) and (c,d) properly cross? */
function segmentsCross(a: DxfPoint, b: DxfPoint, c: DxfPoint, d: DxfPoint): boolean {
  const o = (p: DxfPoint, q: DxfPoint, r: DxfPoint) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = o(a, b, c), d2 = o(a, b, d), d3 = o(c, d, a), d4 = o(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Exact O(n^2) self-intersection test of a closed polyline, skipping neighbouring segments. */
function polylineSelfIntersects(pts: readonly DxfPoint[]): boolean {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x), minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = pts[j], d = pts[(j + 1) % n];
      if (Math.max(c.x, d.x) < minX || Math.min(c.x, d.x) > maxX || Math.max(c.y, d.y) < minY || Math.min(c.y, d.y) > maxY) continue;
      if (segmentsCross(a, b, c, d)) return true;
    }
  }
  return false;
}

/**
 * The disc outline: n points at p = 2*pi*k/n (the engine's sampling, endpoint excluded), counter-clockwise,
 * starting on the +x axis at the lobe root (radius Rp - e - off). With off = rr this is exactly
 * `createGearboxModel(inputs).profilePoints(n)`.
 */
export function discProfile(Zp: number, Rp: number, e: number, off: number, n: number): ProfileResult {
  const pts: DxfPoint[] = [];
  const dp = (2 * Math.PI) / n;
  let minRho = Infinity;
  let cusp = false;
  let chordError = 0;
  let prev: PathSample | null = null;
  let first: PathSample | null = null;
  let angMonotonic = true;
  let lastAng = 0;
  let totalAng = 0;
  for (let k = 0; k <= n; k++) {
    const sm: PathSample = k === n ? (first as PathSample) : profileAt(Zp, Rp, e, off, k * dp);
    if (k === 0) first = sm;
    if (k < n) {
      pts.push({ x: sm.x, y: sm.y });
      if (sm.kt > 0) {
        const rho = 1 / sm.kt - off;
        if (rho < minRho) minRho = rho;
        if (rho < CUSP_RHO) cusp = true;
      }
    }
    // the closing segment (last point back to the first) is measured against the sample at p = 2*pi
    if (prev) {
      const mid = profileAt(Zp, Rp, e, off, (k - 0.5) * dp);
      const dx = sm.x - prev.x, dy = sm.y - prev.y;
      const l = Math.hypot(dx, dy);
      const dist = l > 0 ? Math.abs((mid.x - prev.x) * dy - (mid.y - prev.y) * dx) / l : Math.hypot(mid.x - prev.x, mid.y - prev.y);
      if (dist > chordError) chordError = dist;
    }
    // polar angle must keep increasing for the outline to be star-shaped about the disc centre
    const ang = Math.atan2(sm.y, sm.x);
    if (k > 0) {
      let da = ang - lastAng;
      while (da <= -Math.PI) da += 2 * Math.PI;
      while (da > Math.PI) da -= 2 * Math.PI;
      if (!(da > 0)) angMonotonic = false;
      totalAng += da;
    }
    lastAng = ang;
    prev = sm;
  }
  let simple: boolean;
  if (angMonotonic && Math.abs(totalAng - 2 * Math.PI) < 1e-6) simple = true;
  else if (n <= 6000) simple = !polylineSelfIntersects(pts);
  else simple = false; // cannot prove it cheaply: report as suspect
  if (!Number.isFinite(minRho)) minRho = Infinity;
  return { points: pts, chordError, minLobeRadius: minRho, cusp, simple };
}

/** Points per lobe that keeps the chord error under `tol` mm (the error falls with the square of the count). */
export function pointsPerLobeForChordError(Zp: number, Rp: number, e: number, off: number, tol: number): number {
  const Zc = Zp - 1;
  const lo = EXPORT_LIMITS.pointsPerLobe[0];
  const hi = Math.min(EXPORT_LIMITS.pointsPerLobe[1], Math.floor(EXPORT_LIMITS.maxTotalPoints / Zc));
  let ppl = Math.min(hi, 60);
  for (let i = 0; i < 8; i++) {
    const err = discProfile(Zp, Rp, e, off, ppl * Zc).chordError;
    if (err <= tol || ppl >= hi) break;
    ppl = Math.min(hi, Math.max(ppl + 1, Math.ceil(ppl * Math.sqrt(err / tol) * 1.05)));
  }
  return Math.max(lo, ppl);
}

// ---------------------------------------------------------------------------
// Labels, names
// ---------------------------------------------------------------------------

function sameMaterial(a: MaterialProps, b: MaterialProps): boolean {
  return a.E === b.E && a.nu === b.nu && a.Sy === b.Sy && a.sigmaF === b.sigmaF && a.density === b.density && a.kind === b.kind;
}

/** Library name when the disc material matches an entry exactly, else "custom (metal)". */
export function materialLabel(m: MaterialProps): string {
  const hit = MATERIALS.find((x) => sameMaterial(m, x));
  return hit ? hit.name : `custom ${m.kind}`;
}

/** mm value as short text: 46 -> "46", 0.863 -> "0.863", 1.3 -> "1.3" (at most `dp` decimals, trailing zeros dropped). */
export function trimNum(v: number, dp = 3): string {
  if (!Number.isFinite(v)) return '?';
  return String(parseFloat(v.toFixed(dp)));
}

const fix = (v: number, dp = 2): string => (Number.isFinite(v) ? v.toFixed(dp) : '?');

/**
 * Part ids in sheet order, plus 'all'. 'discB' (the second disc, when it cannot be a copy of the first) exists only for
 * some two-disc gearboxes; PART_IDS lists the parts every export has.
 */
export type PartId = 'disc' | 'discB' | 'housing' | 'outputPlate' | 'cam' | 'pins';
export const PART_IDS: readonly PartId[] = ['disc', 'housing', 'outputPlate', 'cam', 'pins'];

const PART_META: Record<PartId, { title: string; layer: string; slug: string }> = {
  disc: { title: 'Cycloidal disc', layer: 'DISC', slug: 'cycloid-disc' },
  discB: { title: 'Cycloidal disc B', layer: 'DISC_B', slug: 'cycloid-disc-B' },
  housing: { title: 'Ring-pin housing plate', layer: 'HOUSING', slug: 'ring-housing-plate' },
  outputPlate: { title: 'Output / tie plate', layer: 'OUTPUT_PLATE', slug: 'output-tie-plate' },
  cam: { title: 'Eccentric cam', layer: 'CAM', slug: 'eccentric-cam' },
  pins: { title: 'Pins, bushings and bolts', layer: 'PINS', slug: 'pins-bushings' },
};

export interface SecondDisc {
  /** Disc 2 is a copy of disc 1 (turned by `turnDeg` on assembly); false: disc B, holes turned by `holeOffsetDeg` */
  copy: boolean;
  /** A copy: how far disc 2 is turned about its centre relative to disc 1, deg (a multiple of the hole pitch), else null */
  turnDeg: number | null;
  /** That turn in hole pitches (360/Zw), or null */
  turnPitches: number | null;
  /** Disc B: its inner holes are turned by 180/Zc deg relative to its lobes (disc A: holes at 0), else 0 */
  holeOffsetDeg: number;
}

/**
 * The second of two discs (cams 180 deg apart). It meshes like disc 1 at input theta + pi, so its lobes are turned by
 * -pi/Zc (mod a lobe) relative to disc 1, while its holes must stay on the same output pins. Turned by
 * phi = (2j - 1) pi/Zc (any j: a lobe symmetry), it is a copy of disc 1 exactly when phi is a multiple of the hole pitch
 * 2 pi/Zw (e.g. Zp 18 with Zw 6: phi = 180 deg). Otherwise it is a different part, disc B: the same profile with its
 * holes at Rw dir(2 pi k/Zw + pi/Zc).
 */
export function secondDiscOf(Zp: number, Zw: number): SecondDisc {
  const Zc = Zp - 1;
  const pitch = 360 / Zw;
  let best: number | null = null;
  for (let j = 0; j < 2 * Zc; j++) {
    let phi = ((2 * j - 1) * 180) / Zc;
    phi -= Math.floor(phi / 360) * 360;
    const r = phi / pitch;
    if (Math.abs(r - Math.round(r)) < 1e-9 && (best === null || phi < best)) best = phi;
  }
  if (best !== null) return { copy: true, turnDeg: best, turnPitches: Math.round(best / pitch), holeOffsetDeg: 0 };
  return { copy: false, turnDeg: null, turnPitches: null, holeOffsetDeg: 180 / Zc };
}

/** ISO 273 clearance holes, fine (close) series, mm: the inner standoff screws in the output and tie plates. */
export const SCREW_CLEARANCE_HOLES: Readonly<Record<string, number>> = Object.freeze({
  M2: 2.2, 'M2.5': 2.7, M3: 3.2, M4: 4.3, M5: 5.3, M6: 6.4, M8: 8.4, M10: 10.5, M12: 13, M16: 17, M20: 21,
});

/** Clearance hole for a metric screw of this nominal size, mm (the table, else about 7 % over size, rounded up to 0.1 mm). */
export function screwClearanceHole(nominal: number): number {
  const hit = SCREW_CLEARANCE_HOLES[`M${trimNum(nominal, 1)}`];
  return hit ?? Math.ceil(nominal * 1.07 * 10 - 1e-9) / 10;
}

export const EXPORT_LAYERS: DxfLayer[] = [
  ...PART_IDS.map((id) => ({ name: PART_META[id].layer, color: DEFAULT_LAYER_COLORS[PART_META[id].layer] })),
  { name: NOTES_LAYER, color: DEFAULT_LAYER_COLORS[NOTES_LAYER] },
];

export interface PartDrawing {
  id: PartId;
  title: string;
  layer: string;
  /** Entities about the part's own origin (disc centre, plate centre, shaft centre), notes included */
  entities: DxfEntity[];
  /** Bounding box of geometry and notes */
  bbox: DxfExtents;
  /** How many to make */
  quantity: number;
  /** One short line per feature, for the UI */
  summary: string[];
  warnings: string[];
}

export interface ExportInfo {
  Zp: number;
  Zc: number;
  D: number;
  e: number;
  rr: number;
  Rp: number;
  Rw: number;
  dh: number;
  housingOD: number;
  discs: number;
  /** Integral ring: root circle radius R_h and the ring plate's profile point count (null for pins) */
  ringRoot: number | null;
  ringPointCount: number | null;
  /** Radius offset used for the disc profile, mm (rr + clearance) */
  profileOffset: number;
  pointsPerLobe: number;
  pointCount: number;
  chordError: number;
  minLobeRadius: number;
  /** Two discs: whether the second one is a copy of the first (and how it is turned) or a separate disc B; null for one disc */
  secondDisc: SecondDisc | null;
  /** Clearance hole of the inner standoff screws in the output / tie plate, mm (null for solid inner pins) */
  screwHole: number | null;
}

export interface PartsResult {
  /** False when the inputs cannot be drawn; `errors` says why and `parts` is empty */
  ok: boolean;
  errors: string[];
  /** All part warnings, de-duplicated (cusp, hole breakout, unknown bearing ...) */
  warnings: string[];
  parts: PartDrawing[];
  info: ExportInfo | null;
  /** Used in file names, e.g. "J3_D46_e0.863_Zp18" */
  tag: string;
  label: string;
  /** Unit the notes are written in (buildDxf rebuilds the parts from `source` for another unit) */
  units: DxfUnits;
  source: { inputs: GearboxInputs; options: Partial<ExportOptions> } | null;
}

/** A requested feature that cannot be drawn (a zero or negative size): the export fails with this message. */
class DxfPartError extends Error {}

const NOTE_H = 2.5;
const NOTE_LINE = NOTE_H * 1.7;
const NOTE_GAP = 5;
const CELL_GAP = 14;

/** Collects the entities of one part, then appends a text block under it. */
class PartBuilder {
  entities: DxfEntity[] = [];
  summary: string[] = [];
  warnings: string[] = [];
  constructor(readonly layer: string, readonly title = 'This part') {}
  /** A circle; a requested one that cannot be drawn (radius not > 0, or not finite) fails the export (never dropped). */
  circle(cx: number, cy: number, r: number, what = 'a hole'): void {
    if (!(r > 0) || !Number.isFinite(r) || !Number.isFinite(cx) || !Number.isFinite(cy)) {
      throw new DxfPartError(`${this.title}: ${what} would have a diameter of ${Number.isFinite(r) ? (2 * r).toFixed(3) : String(2 * r)} mm, so it cannot be drawn. Check the sizes and clearances.`);
    }
    this.entities.push({ type: 'CIRCLE', layer: this.layer, cx, cy, r });
  }
  poly(points: DxfPoint[], closed = true): void {
    this.entities.push({ type: 'POLYLINE', layer: this.layer, points, closed });
  }
  line(x1: number, y1: number, x2: number, y2: number, layer = NOTES_LAYER): void {
    this.entities.push({ type: 'LINE', layer, x1, y1, x2, y2 });
  }
  text(x: number, y: number, text: string, height = NOTE_H): void {
    this.entities.push({ type: 'TEXT', x, y, height, text });
  }
  /** Notes block below the geometry, left-aligned with it. `drop` leaves that many extra mm above the block. */
  notes(lines: string[], drop = 0): void {
    const g = geometryExtents(this.entities);
    const x0 = g.minX;
    let y = g.minY - NOTE_GAP - NOTE_H - drop;
    for (const l of lines) {
      this.text(x0, y, l);
      y -= NOTE_LINE;
    }
  }
  finish(id: PartId, quantity: number): PartDrawing {
    return {
      id,
      title: PART_META[id].title,
      layer: PART_META[id].layer,
      entities: this.entities,
      bbox: entityExtents(this.entities),
      quantity,
      summary: this.summary,
      warnings: this.warnings,
    };
  }
}

function ringOfCircles(b: PartBuilder, count: number, radius: number, dia: number, startDeg = 0, what = 'a hole'): void {
  for (let k = 0; k < count; k++) {
    const a = (2 * Math.PI * k) / count + (startDeg * Math.PI) / 180;
    b.circle(radius * Math.cos(a), radius * Math.sin(a), dia / 2, what);
  }
}

/** Nominal metric thread size (mm) for the inner standoff: catalog match first, else from the tap bore (about 0.82 x size). */
export function standoffThread(innerBore: number, innerOd: number): { nominal: number; label: string } {
  const hit = INNER_PIN_OPTIONS.find((o) => Math.abs(o.bore - innerBore) < 0.06 && Math.abs(o.od - innerOd) < 0.6)
    ?? INNER_PIN_OPTIONS.find((o) => Math.abs(o.bore - innerBore) < 0.06);
  if (hit) return { nominal: parseFloat(hit.thread.replace(/^M/, '')), label: hit.thread };
  const sizes = [2, 2.5, 3, 4, 5, 6, 8, 10, 12, 16, 20];
  const guess = innerBore / 0.82;
  const nominal = sizes.reduce((best, s) => (Math.abs(s - guess) < Math.abs(best - guess) ? s : best), sizes[0]);
  return { nominal, label: `M${trimNum(nominal, 1)}` };
}

function bearingBoreFor(inputs: GearboxInputs): { bore: number | null; name: string } {
  const named = BEARINGS.find((b) => b.name === inputs.bearing.name);
  if (named && Math.abs(named.OD - inputs.Db) < 0.5) return { bore: named.bore, name: named.name };
  const byOd = BEARINGS.find((b) => Math.abs(b.OD - inputs.Db) < 0.05);
  if (byOd) return { bore: byOd.bore, name: inputs.bearing.name };
  return { bore: null, name: inputs.bearing.name };
}

function fileTag(label: string, D: number, e: number, Zp: number): string {
  const lab = label.replace(/[^A-Za-z0-9-]+/g, '').slice(0, 12) || 'custom';
  return `${lab}_D${trimNum(D, 2)}_e${trimNum(e, 3)}_Zp${Zp}`;
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

/**
 * Build every part for the gearbox inputs. Never throws: unusable inputs give `ok: false` with the engine's errors.
 * Pass the already-built `model` to skip rebuilding the engine model.
 */
export function buildParts(
  inputs: GearboxInputs,
  optionsIn: Partial<ExportOptions> = {},
  label = 'custom',
  model?: GearboxModel,
): PartsResult {
  const o = normalizeExportOptions({ ...DEFAULT_EXPORT_OPTIONS, ...optionsIn });
  const fail = (errors: string[]): PartsResult => ({ ok: false, errors, warnings: [], parts: [], info: null, tag: '', label, units: o.units, source: null });
  try {
    // the clearances that are gearbox inputs (one source of truth with the tolerance analysis): unusable values fail
    const tolErr = dxfToleranceErrors(inputs);
    if (tolErr.length) return fail(tolErr);
    const tc = dxfClearancesOf(inputs);
    o.profileClearance = tc.profileClearance;
    o.pinHoleClearance = tc.pinHoleClearance;
    const optErr = Object.values(validateExportOptions(o));
    if (optErr.length) return fail(optErr as string[]);
    // notes are written in the file's unit (geometry is scaled by writeDxf): lengths in mm in, text in mm or inches out
    const inch = o.units === 'in';
    const U = inch ? 'in' : 'mm';
    const len = (v: number, dp = 2): string => (inch ? fix(v / IN_MM, Math.min(6, dp + 2)) : fix(v, dp));
    const m = model ?? createGearboxModel(inputs);
    const r = m.result;
    if (!r.valid) return fail(r.errors.length ? r.errors : ['The gearbox inputs are not valid yet.']);
    const d = r.derived;
    const Zp = inputs.Zp, Zw = inputs.Zw, Zc = d.Zc, e = inputs.e, rr = inputs.rr, Rp = d.Rp;
    const off = rr + o.profileClearance;
    if (!(off > 0)) return fail(['Profile clearance makes the offset (rr + clearance) zero or negative.']);
    if (!(Rp - e - off > 0)) return fail(['Profile offset is too large: the lobe root radius would be zero or negative.']);

    // ---- disc profile
    const maxPpl = Math.max(EXPORT_LIMITS.pointsPerLobe[0], Math.floor(EXPORT_LIMITS.maxTotalPoints / Zc));
    const ppl = o.pointsPerLobe != null
      ? Math.min(maxPpl, Math.max(EXPORT_LIMITS.pointsPerLobe[0], Math.round(o.pointsPerLobe)))
      : pointsPerLobeForChordError(Zp, Rp, e, off, o.maxChordError);
    const prof = discProfile(Zp, Rp, e, off, ppl * Zc);

    const parts: PartDrawing[] = [];
    const tag = fileTag(label, inputs.D, e, Zp);

    // ---- disc, and disc B when the second of two discs cannot be a copy of the first (secondDiscOf)
    const second = inputs.discs === 2 ? secondDiscOf(Zp, Zw) : null;
    const discB = second !== null && !second.copy;
    const boreD = inputs.Db + o.discHoleClearance;
    const holeD = d.dh + tc.innerHoleClearance;
    const discPart = (id: 'disc' | 'discB', title: string, make: number, holeStartDeg: number, roleNotes: string[]): PartDrawing => {
      const b = new PartBuilder(PART_META[id].layer, title);
      b.poly(prof.points, true);
      if (inputs.Db > 0) b.circle(0, 0, boreD / 2, 'the centre bore');
      ringOfCircles(b, Zw, d.Rw, holeD, holeStartDeg, `the ${Zw} inner pin holes`);
      b.summary.push(`Profile: closed polyline, ${prof.points.length} points (${ppl} per lobe, ${Zc} lobes)`);
      if (inputs.Db > 0) b.summary.push(`Centre bore: dia ${fix(boreD)} mm`);
      b.summary.push(`${Zw} inner holes: dia ${fix(holeD)} mm on radius ${fix(d.Rw)} mm (inner hole clearance ${fix(tc.innerHoleClearance, 3)} mm)${holeStartDeg ? `, hole 1 at ${trimNum(holeStartDeg, 3)} deg` : ''}`);
      if (r.cusp) {
        b.warnings.push('The engine flags a cusp or undercut on the disc profile (a lobe radius of curvature under 0.3 mm). The profile is exported anyway: check it before cutting.');
      } else if (prof.cusp) {
        b.warnings.push(`With the profile clearance of ${fix(o.profileClearance, 3)} mm a lobe radius of curvature falls to ${fix(prof.minLobeRadius, 3)} mm (a cusp). Exported anyway: check it before cutting.`);
      }
      if (!prof.simple) b.warnings.push('The disc outline may cross itself (a loop at a lobe). Exported anyway: inspect it before cutting.');
      if (inputs.Db > 0 && d.ligBore < 0) b.warnings.push('The bearing bore touches or crosses the inner holes.');
      b.notes([
        `${title.toUpperCase()}  ${label}  make ${make}${inputs.discs === 2 && !discB ? ' (2 discs, 180 deg out of phase)' : ''}`,
        `Zp ${Zp}  Zc ${Zc} lobes  ratio ${Zc}:1  D ${len(inputs.D)}  e ${len(e, 3)}  rr ${len(rr, 3)}  L ${len(inputs.L, 3)}`,
        `Material ${materialLabel(inputs.discMaterial)}  thickness ${len(inputs.L, 3)} ${U}`,
        `Profile offset ${len(off, 3)} ${U} (rr ${len(rr, 3)} + clearance ${len(o.profileClearance, 3)})`,
        `Profile ${prof.points.length} pts, chord error <= ${len(prof.chordError, 4)} ${U}; root R ${len(Rp - e - off, 3)}  tip R ${len(Rp + e - off, 3)}`,
        `Bore dia ${len(boreD)}  ${Zw} holes dia ${len(holeD)} on R ${len(d.Rw)}${holeStartDeg ? `, hole 1 at ${trimNum(holeStartDeg, 3)} deg from the lobe root on +x` : ''}`,
        ...roleNotes,
        `Units: ${U}`,
      ]);
      const part = b.finish(id, make);
      part.title = title;
      return part;
    };
    if (!second) {
      parts.push(discPart('disc', PART_META.disc.title, 1, 0, []));
    } else if (second.copy) {
      const turn = second.turnDeg ?? 0;
      const k = second.turnPitches ?? 0;
      parts.push(discPart('disc', PART_META.disc.title, 2, 0, [
        `Disc 2: this part on the cam 180 deg from disc 1, turned ${trimNum(turn, 3)} deg`,
        `(${k} hole pitch${k === 1 ? '' : 'es'}) relative to disc 1, so its holes stay on the pins`,
        'and its lobes sit half a lobe out of phase. Mark hole 1 on both.',
      ]));
    } else {
      const off2 = second.holeOffsetDeg;
      parts.push(discPart('disc', 'Cycloidal disc A', 1, 0, [
        'Disc A, on cam 1. Disc B (cam 2, 180 deg) is a DIFFERENT part:',
        `its holes are turned ${trimNum(off2, 3)} deg (180/Zc) from the lobes.`,
      ]));
      parts.push(discPart('discB', PART_META.discB.title, 1, off2, [
        `Disc B, on cam 2 (180 deg from disc A): same profile, the ${Zw} holes`,
        `turned ${trimNum(off2, 3)} deg (180/Zc). With Zw ${Zw} and Zc ${Zc} a copy of disc A`,
        "cannot mesh half a lobe out of phase. Hole 1 on disc A's hole 1 pin.",
      ]));
    }

    // ---- housing plate
    const ig = inputs.outerPin.construction === 'integral' ? d.integral : null;
    let ringPts = 0;
    if (ig) {
      // one ring housing with the teeth machined in (Addition 12)
      const b = new PartBuilder('HOUSING', 'Ring housing');
      const pts = ringProfile(Zp, Rp, rr, ig.Rh, ig.toolRadius, o.maxChordError);
      if (!pts.length) return fail(['The machined ring profile cannot be built: the tool radius does not fit between the teeth.']);
      ringPts = pts.length;
      b.poly(pts, true);
      const R = d.housingOD / 2;
      b.circle(0, 0, R, 'the outline');
      const nH = Math.round(o.housingHoleCount);
      const bcR = (ig.Rh + R) / 2;
      if (nH > 0) ringOfCircles(b, nH, bcR, o.housingHoleDia, 180 / nH, 'the mounting holes');
      const thick = ig.toothLength + 2 * inputs.gap;
      b.summary.push(`Internal tooth profile: closed polyline, ${pts.length} points (${Zp} teeth radius ${fix(rr, 3)} on dia ${fix(inputs.D)}, root dia ${fix(2 * ig.Rh, 3)}, tool fillets r ${fix(ig.toolRadius, 2)})`);
      b.summary.push(`Outline: circle dia ${fix(d.housingOD)} mm (2*R_h + 2*wall)`);
      if (nH > 0) b.summary.push(`${nH} mounting holes: dia ${fix(o.housingHoleDia)} mm on dia ${fix(2 * bcR)} mm (middle of the wall)`);
      b.summary.push(`Thickness ${fix(thick, 2)} mm = tooth length ${fix(ig.toothLength, 2)} + 2*gap ${fix(inputs.gap, 2)}`);
      if (nH > 0 && o.housingHoleDia / 2 > (R - ig.Rh) / 2 - 0.5) b.warnings.push('Ring housing: the mounting holes leave under 0.5 mm of wall on one side. Use smaller holes or a thicker wall.');
      if (ig.filletClearance < 0.05) b.warnings.push('Ring housing: the tool fillets reach into the disc path (see the tool fillet clearance check). Use a smaller end mill.');
      b.notes([
        `RING HOUSING (INTEGRAL TEETH)  ${label}  make 1`,
        `Material ${materialLabel(inputs.outerPin.housingMaterial ?? inputs.outerPin.material)}  thickness ${len(thick, 2)} (tooth length ${len(ig.toothLength, 2)} + 2*gap ${len(inputs.gap, 2)})`,
        `${Zp} teeth r ${len(rr, 3)} on D ${len(inputs.D)}  tip R ${len(Rp - rr, 3)}  root R ${len(ig.Rh, 3)} (clearance ${len(ig.rootClearance, 2)})`,
        `Cut with an end mill of radius <= ${len(ig.toolRadius, 2)} (fillets r ${len(ig.toolRadius, 2)} drawn; largest that clears the disc ${len(ig.maxToolRadius, 2)})`,
        `Outline dia ${len(d.housingOD)} = 2*R_h + 2*wall ${len(inputs.wall)}${nH > 0 ? `  ${nH} holes dia ${len(o.housingHoleDia)} on dia ${len(2 * bcR)}` : ''}`,
        'End covers: plain plates with the same outline and holes (not drawn). Grease the teeth.',
        `Units: ${U}`,
      ]);
      parts.push(b.finish('housing', 1));
    } else if (inputs.outerPin.construction === 'shoulderBolt') {
      // shoulder bolts: the shoulder sits in reamed holes of one plate, the thread screws into the far plate
      const b = new PartBuilder('HOUSING', PART_META.housing.title);
      const sb = shoulderBoltFor(rr);
      const shoulderD = 2 * rr;
      const holeD = shoulderD + o.pinHoleClearance;
      const tapD = sb ? sb.tapDrill : null;
      const thread = sb ? sb.thread : 'the shoulder bolt thread';
      const R = d.housingOD / 2;
      const off = d.housingOD + 10;
      // plate 1 (shoulder side) at the origin, plate 2 (far, tapped) to its right
      b.circle(0, 0, R, 'the outline');
      ringOfCircles(b, Zp, Rp, holeD, 0, 'the shoulder holes');
      b.circle(off, 0, R, 'the outline');
      if (tapD != null) for (let i = 0; i < Zp; i++) {
        const a = (2 * Math.PI * i) / Zp;
        b.circle(off + Rp * Math.cos(a), Rp * Math.sin(a), tapD / 2, 'the tap-drill holes');
      }
      if (o.housingCentreHole) { b.circle(0, 0, o.housingCentreDia / 2, 'the centre hole'); b.circle(off, 0, o.housingCentreDia / 2, 'the centre hole'); }
      b.summary.push(`Outline: circle dia ${fix(d.housingOD)} mm (D + 2*rr + 2*wall), two plates side by side`);
      b.summary.push(`Plate 1 (shoulder side, left): ${Zp} holes dia ${fix(holeD, 3)} mm (shoulder ${fix(shoulderD, 3)} + ${fix(o.pinHoleClearance, 3)}, ream to fit) on dia ${fix(inputs.D)} mm`);
      b.summary.push(tapD != null
        ? `Plate 2 (far side, right): ${Zp} tap-drill holes dia ${fix(tapD, 3)} mm for ${thread} on dia ${fix(inputs.D)} mm`
        : 'Plate 2 (far side, right): no tap holes drawn (the shoulder is not a catalog size, so the thread is unknown)');
      if (o.housingCentreHole) b.summary.push(`Centre hole: dia ${fix(o.housingCentreDia)} mm (both plates)`);
      if (o.pinHoleClearance > 2 * REAMED_HOLE_PLAY + 1e-9) b.warnings.push(`Housing plate: the shoulder holes get ${fix(o.pinHoleClearance, 3)} mm of clearance. Shoulder bolts want reamed holes (0.01 mm): set the bolt hole play to reamed under Tolerances & backlash.`);
      if (R < Rp + holeD / 2 + 0.5) b.warnings.push('Housing plate: the outline leaves under 0.5 mm of material outside the pin holes. Increase the wall.');
      if (o.housingCentreHole && o.housingCentreDia / 2 > Rp - holeD / 2 - 0.5) b.warnings.push('Housing plate: the centre hole runs into the pin holes. Make it smaller.');
      if (!sb) b.warnings.push(`Housing plate: a ${fix(shoulderD, 3)} mm shoulder is not a catalog shoulder bolt, so the far plate has no tap holes. Pick a shoulder bolt size.`);
      b.notes([
        `${PART_META.housing.title.toUpperCase()}  ${label}  make 2 (1 shoulder plate + 1 tapped plate)`,
        `Outline dia ${len(d.housingOD)} = D ${len(inputs.D)} + 2*rr ${len(rr, 3)} + 2*wall ${len(inputs.wall)}`,
        `Left, shoulder plate: ${Zp} holes dia ${len(holeD, 3)} on D ${len(inputs.D)} (shoulder ${len(shoulderD, 3)} + ${len(o.pinHoleClearance, 3)}, reamed fit)`,
        `Far plate: tap for ${thread}${tapD != null ? ` (tap drill ${len(tapD, 3)})` : ''}; set plate spacing with the housing ring, not the shoulder length`,
        `Shoulder bolts ${sb ? `${sb.label} x ${sb.thread}` : `${len(shoulderD, 3)} ${U}`}: shoulder span ${len(d.span, 3)} ${U} between plates`,
        o.housingCentreHole ? `Centre hole dia ${len(o.housingCentreDia)}` : 'No centre hole',
        `Units: ${U}`,
      ]);
      parts.push(b.finish('housing', 2));
    } else if (inputs.outerPin.construction === 'standoff') {
      // round female-female standoffs: both plates alike, the ends in milled pockets (or only screwed on), a screw from each side
      const b = new PartBuilder('HOUSING', PART_META.housing.title);
      const so = outerStandoffFor(rr, inputs.outerPin.standoffId);
      const pockets = outerStandoffSpecOf(inputs.outerPin).pocketLocated;
      const od = 2 * rr;
      const pocketD = od + o.pinHoleClearance;
      const clrD = so ? so.clearanceHole : null;
      const thread = so ? so.thread : 'the standoff thread';
      const depth = o.standoffPocketDepth ?? defaultPocketDepth(o.units);
      const depthText = o.units === 'in' ? `${fix(depth, 3)} mm (${trimNum(depth / 25.4, 4)} in)` : `${fix(depth, 2)} mm`;
      const R = d.housingOD / 2;
      b.circle(0, 0, R, 'the outline');
      if (pockets) ringOfCircles(b, Zp, Rp, pocketD, 0, 'the standoff pockets');
      if (clrD != null) ringOfCircles(b, Zp, Rp, clrD, 0, 'the screw clearance holes');
      if (o.housingCentreHole) b.circle(0, 0, o.housingCentreDia / 2, 'the centre hole');
      const outerD = pockets ? pocketD : clrD ?? od;
      b.summary.push(`Outline: circle dia ${fix(d.housingOD)} mm (D + 2*rr + 2*wall), make 2 (both plates alike)`);
      if (pockets) b.summary.push(`${Zp} pockets: dia ${fix(pocketD, 3)} mm (standoff OD ${fix(od, 3)} + ${fix(o.pinHoleClearance, 3)}), ${depthText} deep, on dia ${fix(inputs.D)} mm`);
      b.summary.push(clrD != null
        ? `${Zp} ${thread} screw clearance holes: dia ${fix(clrD, 3)} mm through${pockets ? ', in the pocket centres' : ''}, on dia ${fix(inputs.D)} mm`
        : 'No screw clearance holes drawn (the standoff is not a catalog size, so the thread is unknown)');
      if (o.housingCentreHole) b.summary.push(`Centre hole: dia ${fix(o.housingCentreDia)} mm`);
      if (!so) b.warnings.push(`Housing plate: a ${fix(od, 3)} mm standoff is not a catalog round standoff, so no screw holes are drawn. Pick a standoff size.`);
      if (R < Rp + outerD / 2 + 0.5) b.warnings.push('Housing plate: the outline leaves under 0.5 mm of material outside the standoff holes. Increase the wall.');
      if (o.housingCentreHole && o.housingCentreDia / 2 > Rp - outerD / 2 - 0.5) b.warnings.push('Housing plate: the centre hole runs into the standoff holes. Make it smaller.');
      b.notes([
        `${PART_META.housing.title.toUpperCase()}  ${label}  make 2 (standoffs span two plates, both alike)`,
        `Outline dia ${len(d.housingOD)} = D ${len(inputs.D)} + 2*rr ${len(rr, 3)} + 2*wall ${len(inputs.wall)}`,
        pockets
          ? `${Zp} pockets dia ${len(pocketD, 3)} x ${len(depth, 2)} ${U} deep on D ${len(inputs.D)} (standoff OD ${len(od, 3)} + ${len(o.pinHoleClearance, 3)}), mill to fit`
          : `${Zp} standoffs screwed on through clearance holes (no pockets): hole play sets the pin position`,
        clrD != null ? `${Zp} clearance holes dia ${len(clrD, 3)} through for ${thread} screws${pockets ? ' (pocket centres)' : ''}` : 'Screw holes: pick a catalog standoff',
        `Standoff length sets plate spacing (±${len(0.1, 1)} ${U} typical); check the axial gaps or set spacing with the housing ring`,
        'Round standoffs only, not hex (the disc slides on the round OD)',
        o.housingCentreHole ? `Centre hole dia ${len(o.housingCentreDia)}` : 'No centre hole',
        `Units: ${U}`,
      ]);
      parts.push(b.finish('housing', 2));
    } else {
      const b = new PartBuilder('HOUSING', PART_META.housing.title);
      const outer = inputs.outerPin.construction === 'boltBushing';
      const holeD = (outer ? inputs.outerPin.shankDia : 2 * rr) + o.pinHoleClearance;
      const R = d.housingOD / 2;
      b.circle(0, 0, R, 'the outline');
      ringOfCircles(b, Zp, Rp, holeD, 0, 'the pin holes');
      if (o.housingCentreHole) b.circle(0, 0, o.housingCentreDia / 2, 'the centre hole');
      b.summary.push(`Outline: circle dia ${fix(d.housingOD)} mm (D + 2*rr + 2*wall)`);
      b.summary.push(`${Zp} pin holes: dia ${fix(holeD)} mm (${outer ? 'bolt shank' : 'pin OD'} + ${fix(o.pinHoleClearance)}) on dia ${fix(inputs.D)} mm`);
      if (o.housingCentreHole) b.summary.push(`Centre hole: dia ${fix(o.housingCentreDia)} mm`);
      if (R < Rp + holeD / 2 + 0.5) b.warnings.push('Housing plate: the outline leaves under 0.5 mm of material outside the pin holes. Increase the wall.');
      if (o.housingCentreHole && o.housingCentreDia / 2 > Rp - holeD / 2 - 0.5) b.warnings.push('Housing plate: the centre hole runs into the pin holes. Make it smaller.');
      b.notes([
        `${PART_META.housing.title.toUpperCase()}  ${label}  make 2 (pins span two plates)`,
        `Outline dia ${len(d.housingOD)} = D ${len(inputs.D)} + 2*rr ${len(rr, 3)} + 2*wall ${len(inputs.wall)}`,
        `${Zp} holes dia ${len(holeD)} on D ${len(inputs.D)}  (${outer ? `bolt shank ${len(inputs.outerPin.shankDia)}` : `solid pin OD ${len(2 * rr)}`} + ${len(o.pinHoleClearance)})`,
        o.housingCentreHole ? `Centre hole dia ${len(o.housingCentreDia)}` : 'No centre hole',
        `Pin span ${len(d.span, 3)} ${U} between plates`,
        `Units: ${U}`,
      ]);
      parts.push(b.finish('housing', 2));
    }
    if (ig) parts[parts.length - 1].title = 'Ring housing (integral teeth)';

    // ---- output / tie plate
    let screwHole: number | null = null;
    {
      const b = new PartBuilder('OUTPUT_PLATE', PART_META.outputPlate.title);
      const standoff = inputs.innerPin.construction === 'standoff';
      const thread = standoffThread(inputs.innerPin.bore, inputs.innerPin.od);
      // standoff screws: a normal clearance hole for the thread (ISO 273 fine), not the outer pin hole play;
      // solid pins: the pin OD + the pin hole clearance
      if (standoff) screwHole = screwClearanceHole(thread.nominal);
      const holeD = standoff ? (screwHole as number) : 2 * inputs.rw + o.pinHoleClearance;
      const autoOd = 2 * d.Rw + 2 * inputs.rw + 2 * OUTPUT_PLATE_MARGIN;
      const outlineD = o.plateOutlineDia ?? autoOd;
      const depth = o.standoffPocketDepth ?? defaultPocketDepth(o.units);
      b.circle(0, 0, outlineD / 2, 'the outline');
      ringOfCircles(b, Zw, d.Rw, holeD, 0, standoff ? 'the standoff screw holes' : 'the pin holes');
      if (o.outputCentreHole) b.circle(0, 0, o.outputCentreDia / 2, 'the centre hole');
      b.summary.push(`Outline: circle dia ${fix(outlineD)} mm${o.plateOutlineDia == null ? ' (auto: 2*Rw + pin OD + 2*4)' : ''}`);
      b.summary.push(`${Zw} holes: dia ${fix(holeD)} mm (${standoff ? `${thread.label} screw clearance, ISO 273 fine` : `solid pin OD + ${fix(o.pinHoleClearance)}`}) on radius ${fix(d.Rw)} mm`);
      if (standoff) b.summary.push(`Output plate: recess the ${Zw} standoffs in pockets of their OD (${fix(inputs.innerPin.od)} mm, about ${fix(depth, 2)} mm deep; not drawn, mill them)`);
      if (o.outputCentreHole) b.summary.push(`Centre hole: dia ${fix(o.outputCentreDia)} mm`);
      if (outlineD / 2 < d.Rw + holeD / 2 + 0.5) b.warnings.push('Output plate: the outline leaves under 0.5 mm of material outside the holes.');
      if (o.outputCentreHole && o.outputCentreDia / 2 > d.Rw - holeD / 2 - 0.5) b.warnings.push('Output plate: the centre hole runs into the pin holes. Make it smaller.');
      b.notes([
        `${PART_META.outputPlate.title.toUpperCase()}  ${label}  make 2 (output plate + tie plate, same hole pattern)`,
        `Outline dia ${len(outlineD)}${o.plateOutlineDia == null ? ' (auto)' : ''}`,
        `${Zw} holes dia ${len(holeD)} on R ${len(d.Rw)}  (${standoff ? `${thread.label} screw clearance, ISO 273 fine` : `solid pin OD ${len(2 * inputs.rw)} + ${len(o.pinHoleClearance)}`})`,
        ...(standoff ? [
          `Output plate: recess the standoffs in pockets of their OD ${len(inputs.innerPin.od)} (a close locating fit), about ${len(depth, 2)} deep,`,
          'centred on these holes (milled, not drawn). Tie plate: the holes only.',
        ] : []),
        o.outputCentreHole ? `Centre hole dia ${len(o.outputCentreDia)}` : 'No centre hole',
        `Hole angle 0 deg faces +x (disc hole 1 at theta 0)`,
        `Units: ${U}`,
      ]);
      parts.push(b.finish('outputPlate', 2));
    }

    // ---- cam
    {
      const b = new PartBuilder('CAM', PART_META.cam.title);
      const bb = bearingBoreFor(inputs);
      const bore = o.bearingBore ?? bb.bore ?? Math.round(inputs.Db * 0.5);
      if (o.bearingBore == null && bb.bore == null) {
        b.warnings.push(`Eccentric cam: bearing "${bb.name}" is not in the catalog, so its inner diameter is assumed to be ${fix(bore, 1)} mm. Set the bearing ID in the manufacturing allowances.`);
      }
      const n = inputs.discs;
      const pitch = bore + 8;
      for (let k = 0; k < n; k++) {
        const ox = k * pitch;
        const sign = k % 2 === 0 ? 1 : -1;
        b.circle(ox, 0, o.shaftDia / 2, 'the shaft hole');
        b.circle(ox + sign * e, 0, bore / 2, 'the cam outside (bearing ID)');
        // eccentricity marker on the NOTES layer
        b.line(ox, 0, ox + sign * e, 0);
        b.line(ox - 1, 0, ox + 1, 0);
        b.line(ox, -1, ox, 1);
      }
      b.summary.push(`Cam outside diameter ${fix(bore)} mm (= bearing ID${o.bearingBore == null ? `, ${bb.name}` : ''}) offset ${fix(e, 3)} mm from the shaft hole`);
      b.summary.push(`Shaft hole dia ${fix(o.shaftDia)} mm`);
      if (n === 2) b.summary.push(`Second cam is 180 deg opposite the first${discB ? ' (cam 1 carries disc A, cam 2 disc B)' : ''}`);
      if (o.shaftDia / 2 + e >= bore / 2) b.warnings.push('Eccentric cam: the shaft hole breaks through the cam wall. Use a smaller shaft or a bigger bearing.');
      else if (bore / 2 - (o.shaftDia / 2 + e) < 1) b.warnings.push('Eccentric cam: under 1 mm of wall between the shaft hole and the cam outside.');
      b.notes([
        `${PART_META.cam.title.toUpperCase()}  ${label}  make ${n}${n === 2 ? ' (cam 2 is 180 deg from cam 1)' : ''}`,
        `Cam OD ${len(bore)} (bearing ID)  e ${len(e, 3)}  shaft hole dia ${len(o.shaftDia)}`,
        n === 2
          ? (discB ? 'Left: cam 1 for disc A (offset +x). Right: cam 2 for disc B (offset -x)' : 'Left: cam 1 (offset +x). Right: cam 2 (offset -x)')
          : 'Offset is toward +x from the shaft hole',
        `Bearing ${inputs.bearing.name}: ID ${len(bore)} OD ${len(inputs.Db)} (disc bore)`,
        'Add a set screw or key as your shaft needs',
        `Units: ${U}`,
      ]);
      parts.push(b.finish('cam', n));
    }

    // ---- pins
    {
      const b = new PartBuilder('PINS', PART_META.pins.title);
      const boltBushing = inputs.outerPin.construction === 'boltBushing';
      const standoff = inputs.innerPin.construction === 'standoff';
      const thread = standoffThread(inputs.innerPin.bore, inputs.innerPin.od);
      type Fmt = (v: number, dp?: number) => string;
      const mm: Fmt = (v, dp = 2) => fix(v, dp);
      // each line in the file's unit (notes) and in mm (summary)
      const items: { tag: string; od: number; id: number | null; text: string; sum: string }[] = [];
      const item = (od: number, id: number | null, f: (L: Fmt) => string) => {
        const tag = String(items.length + 1);
        items.push({ tag, od, id, text: `${tag}  ${f(len)}`, sum: f(mm) });
      };
      if (inputs.outerPin.construction === 'integral') {
        // no outer pins: the teeth are part of the housing
      } else if (inputs.outerPin.construction === 'shoulderBolt') {
        const sb = shoulderBoltFor(rr);
        item(2 * rr, null, (L) => `Shoulder bolt: shoulder dia ${L(2 * rr, 3)}${sb ? ` (${L(2 * rr + sb.lower, 3)} to ${L(2 * rr + sb.upper, 3)})` : ''}  thread ${sb ? sb.thread : '?'}  ground shoulder, no bushing  shoulder span ${L(d.span, 3)} between plates plus plate engagement  make ${Zp}`);
      } else if (inputs.outerPin.construction === 'standoff') {
        const so = outerStandoffFor(rr, inputs.outerPin.standoffId);
        const sm = STANDOFF_MATERIAL_LABEL[outerStandoffSpecOf(inputs.outerPin).standoffMaterial];
        const bore = outerStandoffBore(rr, inputs.outerPin.standoffId);
        item(2 * rr, bore, (L) => `Outer standoff (round, female-female): OD ${L(2 * rr, 3)}  ${so ? `${so.thread} tap (bore ${L(bore, 3)})` : `bore ${L(bore, 3)} assumed`}  ${sm}  length = plate spacing  no bushing  make ${Zp}`);
      } else if (boltBushing) {
        // the bushing runs on its bolt with the bushing play (radial), so its bore is the shank + 2 x that play
        const bushId = inputs.outerPin.shankDia + tc.bushingBoreClearance;
        item(2 * rr, bushId, (L) => `Outer bushing: OD ${L(2 * rr)}  ID ${L(bushId, 3)} (shank + ${L(tc.bushingBoreClearance, 3)} = 2 x bushing play)  disc stack ${L(inputs.discs * inputs.L + (inputs.discs - 1) * inputs.gap, 2)}  make ${Zp}`);
        item(inputs.outerPin.shankDia, null, (L) => `Bolt shank (section): dia ${L(inputs.outerPin.shankDia)}  span ${L(d.span, 3)} between plates  make ${Zp}`);
      } else {
        item(2 * rr, null, (L) => `Outer pin (solid): OD ${L(2 * rr)}  span ${L(d.span, 3)} between plates plus plate engagement  make ${Zp}`);
      }
      if (standoff) item(inputs.innerPin.od, inputs.innerPin.bore, (L) => `Inner standoff: OD ${L(inputs.innerPin.od)}  bore ${L(inputs.innerPin.bore)} (${thread.label} tap)  make ${Zw}`);
      else item(2 * inputs.rw, null, (L) => `Inner pin (solid): OD ${L(2 * inputs.rw)}  make ${Zw}`);
      let x = 0;
      for (const it of items) {
        const cx = x + it.od / 2;
        b.circle(cx, 0, it.od / 2, `pin section ${it.tag}`);
        if (it.id && it.id > 0) {
          if (it.id < it.od) b.circle(cx, 0, it.id / 2, `the bore of pin section ${it.tag}`);
          else b.warnings.push(`Pin section ${it.tag}: the bore (${fix(it.id)} mm) is not smaller than the outside diameter.`);
        }
        // short number tag under each circle
        b.text(cx - NOTE_H * 0.4, -it.od / 2 - NOTE_GAP, it.tag);
        b.summary.push(it.sum);
        x += it.od + 8;
      }
      // the legend sits one text row below the number tags
      b.notes([`${PART_META.pins.title.toUpperCase()}  ${label}  cross-sections (the pins are bought or turned, these are for reference)`, ...items.map((it) => it.text), `Units: ${U}`], NOTE_LINE);
      parts.push(b.finish('pins', (inputs.outerPin.construction === 'integral' ? 0 : Zp) + Zw));
    }

    const warnings: string[] = [];
    for (const p of parts) for (const w of p.warnings) if (!warnings.includes(w)) warnings.push(w);

    // make sure nothing non-finite escaped
    for (const p of parts) assertFinite(p.entities);

    return {
      ok: true,
      errors: [],
      warnings,
      parts,
      info: {
        Zp, Zc, D: inputs.D, e, rr, Rp, Rw: d.Rw, dh: d.dh, housingOD: d.housingOD, discs: inputs.discs,
        ringRoot: ig ? ig.Rh : null, ringPointCount: ig ? ringPts : null,
        profileOffset: off, pointsPerLobe: ppl, pointCount: prof.points.length, chordError: prof.chordError, minLobeRadius: prof.minLobeRadius,
        secondDisc: second, screwHole,
      },
      tag,
      label,
      units: o.units,
      source: { inputs, options: { ...optionsIn } },
    };
  } catch (err) {
    // a feature that cannot be drawn is a clear input problem, not a crash
    if (err instanceof DxfPartError) return fail([err.message]);
    return fail([`DXF export failed: ${err instanceof Error ? err.message : String(err)}`]);
  }
}

function assertFinite(entities: readonly DxfEntity[]): void {
  const bad = (v: number) => !Number.isFinite(v);
  for (const e of entities) {
    const ok = e.type === 'LINE' ? ![e.x1, e.y1, e.x2, e.y2].some(bad)
      : e.type === 'CIRCLE' ? ![e.cx, e.cy, e.r].some(bad)
      : e.type === 'POLYLINE' ? !e.points.some((p) => bad(p.x) || bad(p.y))
      : ![e.x, e.y, e.height].some(bad);
    if (!ok) throw new Error('a drawing coordinate is not finite');
  }
}

// ---------------------------------------------------------------------------
// Sheets and files
// ---------------------------------------------------------------------------

/**
 * Lay parts out in rows without overlap (top-left packed, wrap at `rowWidth` mm) and return the entities.
 * One part keeps its own origin (the part centre stays at 0,0).
 */
export function layoutParts(parts: readonly PartDrawing[], title?: string, rowWidth = 360): DxfEntity[] {
  if (parts.length === 1 && !title) return parts[0].entities;
  const out: DxfEntity[] = [];
  let x = 0;
  let y = 0;
  let rowH = 0;
  const placed: { p: PartDrawing; x: number; y: number }[] = [];
  for (const p of parts) {
    const w = p.bbox.maxX - p.bbox.minX;
    const h = p.bbox.maxY - p.bbox.minY;
    if (x > 0 && x + w > rowWidth) {
      x = 0;
      y -= rowH + CELL_GAP;
      rowH = 0;
    }
    placed.push({ p, x, y });
    x += w + CELL_GAP;
    rowH = Math.max(rowH, h);
  }
  for (const { p, x: cx, y: cy } of placed) {
    // cell top-left at (cx, cy): shift so bbox.minX -> cx and bbox.maxY -> cy
    out.push(...translateEntities(p.entities, cx - p.bbox.minX, cy - p.bbox.maxY));
  }
  if (title) {
    const ext = geometryExtents(out);
    out.push({ type: 'TEXT', x: 0, y: Math.max(ext.maxY, 0) + NOTE_GAP + NOTE_H, height: NOTE_H * 1.4, text: title });
  }
  return out;
}

export type ExportTarget = PartId | 'all';

export function exportFileName(res: PartsResult, target: ExportTarget, units: DxfUnits = 'mm'): string {
  const slug = target === 'all' ? 'cycloid-all-parts' : PART_META[target].slug;
  return `${slug}_${res.tag}${units === 'in' ? '_in' : ''}.dxf`;
}

export interface BuiltDxf {
  filename: string;
  text: string;
  entities: DxfEntity[];
  warnings: string[];
}

/**
 * The DXF text for one part, or for every part on one sheet. Throws only if `res.ok` is false (or the part is not in it).
 * The notes are written in the unit the parts were built for: for another unit the parts are rebuilt from `res.source`.
 */
export function buildDxf(resIn: PartsResult, target: ExportTarget, optionsIn: Partial<ExportOptions> = {}): BuiltDxf {
  if (!resIn.ok) throw new Error(resIn.errors[0] ?? 'Nothing to export');
  const o = normalizeExportOptions({ ...DEFAULT_EXPORT_OPTIONS, ...optionsIn });
  const res = resIn.units !== o.units && resIn.source
    ? buildParts(resIn.source.inputs, { ...resIn.source.options, units: o.units }, resIn.label)
    : resIn;
  if (!res.ok) throw new Error(res.errors[0] ?? 'Nothing to export');
  const sel = target === 'all' ? res.parts : res.parts.filter((p) => p.id === target);
  if (!sel.length) throw new Error(`There is no ${target} part in this export`);
  const info = res.info;
  const L = (v: number, dp = 2) => (o.units === 'in' ? fix(v / IN_MM, Math.min(6, dp + 2)) : fix(v, dp));
  const title = target === 'all' && info
    ? `CYCLOIDAL GEARBOX ${res.label}: all parts  Zp ${info.Zp}  Zc ${info.Zc}  D ${L(info.D)}  e ${L(info.e, 3)}  rr ${L(info.rr, 3)}  units ${o.units}`
    : undefined;
  const entities = layoutParts(sel, title);
  const text = writeDxf(entities, { units: o.units, layers: EXPORT_LAYERS });
  return {
    filename: exportFileName(res, target, o.units),
    text,
    entities,
    warnings: sel.flatMap((p) => p.warnings),
  };
}

export { asciiText, textWidth };
