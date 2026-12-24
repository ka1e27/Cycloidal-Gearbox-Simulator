// "How to fix it" in the UI: runs the fix engine (src/calc/fixes.ts) in the calc worker for every gearbox that has a
// check above 0.85 (each cycloidal joint and Custom), debounced and one job at a time, the selected one first; stale
// runs are cancelled. Components read the report of a slot with useFixes(slot) and apply a fix with useApplyFix().
// Outside a FixesProvider (static renders, tests) there are simply no fixes.
import {
  createContext, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import {
  GREEN_LIMIT, getCalcClient, kcTag, motorUtilization, type CalcJob, type Fix, type FixField, type FixReport, type GearboxInputs,
  type MotorSpec,
} from '../calc';
import { util } from './format';
import { motorUsable } from './motorUi';
import { fixDone } from './plain';
import { CUSTOM, computeArmResult, effectiveInputs, ownGet, waitsForArm, type Session, type Slot } from './session';
import { useStore } from './store';
import { useToleranceVersion } from './tolerance';
import { modelFor } from './workbench/status';

const DEBOUNCE_MS = 300;
const KEEP = 24;

/** Identity of one fix search: the checked inputs, the motor (cycloidal joints) and the target. */
export function fixKey(inputs: GearboxInputs, motor: MotorSpec | null): string {
  // with "use tolerance Kc" the cached tolerance factors are part of what is being fixed
  return JSON.stringify([inputs, motor, GREEN_LIMIT]) + kcTag(inputs);
}

interface Want { slot: Slot; key: string; inputs: GearboxInputs; motor: MotorSpec | null }

/** Does this gearbox (and its motor) have any check above the target? */
export function needsFixes(inputs: GearboxInputs, motor: MotorSpec | null): boolean {
  const r = modelFor(inputs).result;
  if (!r.valid) return false;
  if (r.maxUtilization > GREEN_LIMIT + 1e-9) return true;
  const mu = motorUtilization(inputs, motor, inputs.Zp);
  return mu != null && mu > GREEN_LIMIT + 1e-9;
}

/** Every gearbox slot of the session: its key, and whether it needs fixes. */
function slotsOf(s: Session): (Want & { needed: boolean })[] {
  const arm = computeArmResult(s.arm);
  const out: (Want & { needed: boolean })[] = [];
  const add = (slot: Slot, motor: MotorSpec | null) => {
    const inputs = effectiveInputs(s, slot, arm);
    // a joint that waits for the arm has nothing to fix in its gearbox yet
    out.push({ slot, key: fixKey(inputs, motor), inputs, motor, needed: !waitsForArm(s, slot, arm) && needsFixes(inputs, motor) });
  };
  for (const j of s.arm.joints) if (j.drive === 'cycloidal') add(j.id, motorUsable(j) ? j.motor! : null);
  add(CUSTOM, null);
  return out;
}

interface FixesValue {
  /** Per slot: the key of its current inputs and whether a search is needed */
  slots: Record<string, { key: string; needed: boolean }>;
  reports: Record<string, FixReport>;
  /** Per slot: its last finished report. It stays on screen while the next search runs, so the page does not jump while typing */
  last: Record<string, FixReport>;
}

const Ctx = createContext<FixesValue | null>(null);

export function FixesProvider({ children }: { children: ReactNode }) {
  const { state } = useStore();
  const d = useDeferredValue(state);
  const { arm: armIn, gearboxes, useArmLoads, presetBase } = d;
  const tv = useToleranceVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const list = useMemo(() => slotsOf(d), [armIn, gearboxes, useArmLoads, presetBase, tv]);
  const [reports, setReports] = useState<Record<string, FixReport>>({});
  const last = useRef<Record<string, FixReport>>(Object.create(null));
  const job = useRef<{ key: string; job: CalcJob<FixReport> } | null>(null);
  const sel = state.wb.sel;

  useEffect(() => {
    for (const w of list) {
      const r = reports[w.key];
      if (!w.needed) delete last.current[w.slot];
      else if (r) last.current[w.slot] = r;
    }
  }, [list, reports]);

  useEffect(() => {
    const wanted = list.filter((w) => w.needed);
    // a running search whose inputs are gone is cancelled right away
    if (job.current && !wanted.some((w) => w.key === job.current!.key)) {
      job.current.job.cancel();
      job.current = null;
    }
    if (job.current) return;
    const todo = wanted.filter((w) => !reports[w.key]).sort((a, b) => Number(b.slot === sel) - Number(a.slot === sel));
    if (!todo.length) return;
    const t = window.setTimeout(() => {
      if (job.current) return;
      const w = todo[0];
      const j = getCalcClient().fixes(w.inputs, { motor: w.motor });
      job.current = { key: w.key, job: j };
      void j.promise.then((res) => {
        if (job.current?.job !== j) return;
        job.current = null;
        if (res.cancelled) return;
        setReports((r) => {
          const keys = Object.keys(r);
          const next: Record<string, FixReport> = {};
          for (const k of keys.slice(Math.max(0, keys.length - KEEP + 1))) next[k] = r[k];
          next[w.key] = res;
          return next;
        });
      });
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [list, reports, sel]);

  useEffect(() => () => { job.current?.job.cancel(); }, []);

  const slots = useMemo(() => {
    // keyed by joint id: no prototype, so an id never reads an Object.prototype member
    const o = Object.create(null) as Record<string, { key: string; needed: boolean }>;
    for (const w of list) o[w.slot] = { key: w.key, needed: w.needed };
    return o;
  }, [list]);
  const value = useMemo(() => ({ slots, reports, last: last.current }), [slots, reports]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export interface SlotFixes {
  /** What the search found; null when there is nothing to fix. While `pending` it is the report of the values before, or null */
  report: FixReport | null;
  /** A search for the current values is on its way. The fixes on screen cannot be applied until it is done */
  pending: boolean;
}

const NONE: SlotFixes = { report: null, pending: false };

/** What the search found for a slot, whether something needs fixing or not. */
function useSearch(slot: Slot | null): SlotFixes {
  const v = useContext(Ctx);
  if (!v || !slot) return NONE;
  const s = ownGet(v.slots, slot);
  if (!s || !s.needed) return NONE;
  const fresh = ownGet(v.reports, s.key) ?? null;
  const report = fresh ?? ownGet(v.last, slot) ?? null;
  return { report: report && report.valid ? report : null, pending: !fresh };
}

/** The motor of the joint has too little torque or speed. */
const motorShort = (report: FixReport): boolean => (report.motorUtil ?? 0) > 1;

/**
 * Does anything in this report need fixing? A motor between 85% and 100% of its torque does not: it drives the joint, and
 * Motor & ratio offers the ratio that gives it more room (useRatioFix).
 */
export function needsWork(report: FixReport): boolean {
  return report.byCheck.some((c) => c.id !== 'motor') || motorShort(report);
}

/** Fix report of a gearbox slot for its current inputs. */
export function useFixes(slot: Slot | null): SlotFixes {
  const { report, pending } = useSearch(slot);
  return { report: report && needsWork(report) ? report : null, pending };
}

/** The ratio that gives the motor of a joint the torque or the room it lacks. */
export function useRatioFix(slot: Slot): { fix: Fix | null; pending: boolean } {
  const s = useSearch(slot);
  return { fix: s.report?.fixes.find((f) => f.field === 'Zp') ?? null, pending: s.pending };
}

/**
 * A change solves a joint when it gets every check to the target. For a motor that falls short the new ratio counts too when
 * everything holds with it, because the recommended one often leaves the motor just above the target.
 */
export function solves(f: Fix, report: FixReport): boolean {
  return f.passesTarget || (f.field === 'Zp' && f.newMaxUtil <= 1 && motorShort(report));
}

/** The one change that solves a joint, or null when it takes more than one. */
export function oneFix(report: FixReport | null): Fix | null {
  return report?.fixes.find((f) => solves(f, report)) ?? null;
}

/** True when one change solves this joint (rail mark). */
export function useFixAvailable(slot: Slot): boolean {
  return !!oneFix(useFixes(slot).report);
}

/** Apply a fix to a slot as one undoable step. A fix of the values before, while the next search runs, does nothing. */
export function useApplyFix() {
  const { applyGearboxChange, state, u } = useStore();
  const v = useContext(Ctx);
  return useCallback((slot: Slot, fix: Fix) => {
    const now = v && ownGet(v.slots, slot);
    if (!v || !now || !ownGet(v.reports, now.key)?.fixes.includes(fix)) return;
    delete v.last[slot]; // it is done: do not offer it again while the next search runs
    const who = slot === CUSTOM ? 'Custom gearbox' : (() => {
      const i = state.arm.joints.findIndex((j) => j.id === slot);
      const j = state.arm.joints[i];
      return j ? `J${i + 1}${j.name.trim() ? ` ${j.name.trim()}` : ''}` : slot;
    })();
    const done = fixDone(fix);
    // the ratio is for the joint with its motor, any other change for the gearbox alone
    const result = fix.field === 'Zp' && fix.passesLimit ? `Nothing is above ${util(fix.newMaxUtil)} of its limit now.`
      : fix.gearboxUtil <= 1 ? `Every check passes, the highest at ${util(fix.gearboxUtil)} of its limit.` : `The highest check is now at ${util(fix.gearboxUtil)} of its limit.`;
    applyGearboxChange(slot, (g) => ({ ...g, ...fix.patch }), u.text(`${who}: ${done.charAt(0).toLowerCase()}${done.slice(1)}. ${result}`));
  }, [applyGearboxChange, state.arm.joints, u, v]);
}

// ---------------------------------------------------------------------------
// Per-field view of a report (Gearbox design highlights)
// ---------------------------------------------------------------------------

/** The best fix per field (reports list at most one per field), plus whether the field only helps. */
export function fixesByField(report: FixReport | null): Partial<Record<FixField, Fix>> {
  const out: Partial<Record<FixField, Fix>> = {};
  if (!report) return out;
  for (const f of report.fixes) if (!out[f.field]) out[f.field] = f;
  return out;
}

/** The change is enough for the gearbox's own checks, whatever its motor does. */
export const fixesGearbox = (f: Fix): boolean => f.gearboxUtil <= GREEN_LIMIT + 1e-9;

/** What a change does for the gearbox: "passes", or where its highest check ends up. */
export const fixResultText = (f: Fix): string => (fixesGearbox(f) ? 'passes' : util(f.gearboxUtil));

/**
 * A change is enough for what it is about: the gear ratio for a motor that falls short, any other one for the gearbox. Only
 * the ratio can help a motor, so the motor's number would just hide what the others do.
 */
export function settles(f: Fix, report: FixReport): boolean {
  return (f.field === 'Zp' && motorShort(report)) || fixesGearbox(f);
}

const gearboxToo = (report: FixReport): boolean => report.byCheck.some((c) => c.id !== 'motor');

/** What the button at a field promises: "fixes it", which of the two it fixes when the motor falls short too, or "helps (to 92%)". */
export function fixWord(f: Fix, report: FixReport): string {
  if (!settles(f, report)) return `helps (to ${util(f.gearboxUtil)})`;
  if (!motorShort(report) || !gearboxToo(report)) return 'fixes it';
  return f.field !== 'Zp' ? 'fixes the gearbox' : fixesGearbox(f) ? 'fixes both' : 'fixes the motor';
}

/** The note on top of Gearbox design: what the marked fields are for. */
export function fixIntro(report: FixReport): string {
  const press = 'Click a button to apply the change; you can undo it.';
  const combine = 'combine two, or let the Design Advisor find a design.';
  const own = report.fixes.filter((f) => f.field !== 'Zp');
  const enough = own.some(fixesGearbox);
  const gearbox = `No single field fixes this gearbox. The marked ones help the most: ${combine}`;
  if (!motorShort(report)) return report.fixes.some(fixesGearbox) ? `Any one of the marked fields can fix this gearbox. ${press}` : gearbox;
  if (own.length === report.fixes.length) return `${enough ? 'Any one of the marked fields is enough for the gearbox.' : gearbox} The motor falls short too: see Motor & ratio.`;
  if (!gearboxToo(report)) return `Another gear ratio is all this joint needs. ${press}`;
  const rest = enough ? `Any one of the other marked fields is enough for the gearbox. ${press}` : own.length ? `The other marked fields help the gearbox the most: ${combine}` : press;
  return `The gear ratio is marked for the motor, which falls short. ${rest}`;
}

/** "4 fixes", or "3 partial fixes" when no single change is enough; null when there is nothing. */
export function fixCountText(fixes: Fix[], report: FixReport): string | null {
  const pass = fixes.filter((f) => settles(f, report)).length;
  if (!fixes.length) return null;
  const n = pass || fixes.length;
  return `${n} ${pass ? '' : 'partial '}fix${n > 1 ? 'es' : ''}`;
}
