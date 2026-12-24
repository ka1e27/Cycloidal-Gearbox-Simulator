import { useEffect, useMemo, useRef } from 'react';
import { STANDOFF_MATERIAL_LABEL, checkMotor, createGearboxModel, outerStandoffSpecOf, type AdvisorDesign, type AdvisorLockKey, type MotorCheck, type RelaxHint } from '../../calc';
import { WaitForArm } from '../components/ArmProblem';
import { ExportDxfPanel } from '../components/ExportDxfPanel';
import { NumberField } from '../components/NumberField';
import { useFocusAnswer } from '../components/refocus';
import {
  Advanced, Button, Card, DataTable, EmptyState, FieldRow, Notice, ProgressBar, Section, StatusChip, STATUS_WORD, UtilBar, verdictKind,
} from '../components/primitives';
import { HELP } from '../help';
import { fixed, num, thickness, util } from '../format';
import { LOCK_VAR_KEYS, lockRowError, lockedCount, toEngineLocks, type AdvisorLockState } from '../advisorLocks';
import { ratioPlanFor } from '../motorUi';
import { checkTitle, partName } from '../plain';
import { plainError } from '../plainError';
import { applyAdvisorDesign, designApplied, gearboxOf, locksOf, presetFor, slotLabel, validateAdvisorOptions, waitsForArm, type Slot } from '../session';
import { advisorKey, defaultAdvisorOptions, shoulderSystemFor, useEffectiveInputs, useStore } from '../store';
import { DiscSvg } from '../viz/DiscFigure';
import { modelFor } from '../workbench/status';
import { AdvisorLocksPanel } from './AdvisorLocksPanel';

// Releasing the ratio also leaves "from motor" mode (ratioMotor false), so the re-run really tries every Zp.
const unlockKey = (key: RelaxHint['key']) => (l: AdvisorLockState): AdvisorLockState =>
  key === 'maxHousingOD' ? { ...l, limitOn: false } : key === 'Zp' ? { ...l, ratioMotor: false, on: { ...l.on, Zp: false } } : { ...l, on: { ...l.on, [key]: false } };

/**
 * Bring the advisor output to the top of the inspector column, just under its sticky header (the column scrolls, not the
 * page, like the inspector's section jumps). `onlyIfHidden`: leave it alone when it is already fully in view.
 */
function scrollIntoColumn(el: HTMLElement | null, onlyIfHidden: boolean): void {
  if (!el) return;
  let reduce = false;
  try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* no matchMedia */ }
  const behavior: ScrollBehavior = reduce ? 'auto' : 'smooth';
  const sc = el.closest<HTMLElement>('.wb-insp, .wbn-details');
  if (!sc) {
    // a panel rendered on its own (no inspector column): the page scrolls
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: onlyIfHidden ? 'nearest' : 'start', behavior });
    return;
  }
  const head = sc.querySelector<HTMLElement>('.insp-head');
  const offset = (head?.offsetHeight ?? 0) + 8;
  const box = sc.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  if (onlyIfHidden && r.top >= box.top + offset && r.bottom <= box.bottom) return;
  const top = Math.max(0, r.top - box.top + sc.scrollTop - offset);
  if (typeof sc.scrollTo === 'function') sc.scrollTo({ top, behavior });
  else sc.scrollTop = top;
}

/**
 * The Design Advisor for one gearbox slot (CLAUDE.md Additions 3, 6, 8), as the inspector's "Design Advisor" section:
 * search settings, the lock table, run / progress / cancel, the result with its alternatives, hints and Apply.
 */
export function AdvisorPanel({ slot }: { slot: Slot }) {
  const { state, arm, dispatch, updateGearbox, applyGearboxChange, updateLocks, runAdvisor, cancelAdvisor, advisorRun, openSection, fromArm, u } = useStore();
  const eff = useEffectiveInputs(slot);
  const opts = state.advisor;
  const lockState = locksOf(state, slot);
  const joint = state.arm.joints.find((j) => j.id === slot);
  const plan = useMemo(() => ratioPlanFor(joint, eff, lockState), [joint, eff, lockState]);
  const engine = useMemo(() => toEngineLocks(lockState, eff, plan.mode === 'motor' ? plan.zps : null), [lockState, eff, plan]);
  const ref = presetFor(slot, state.presetBase);
  const set = (patch: Partial<typeof opts>) => dispatch({ type: 'advisorOpts', patch });
  const label = slotLabel(state.arm, slot);
  const running = advisorRun.status === 'running' && advisorRun.slot === slot;
  const otherRunning = advisorRun.status === 'running' && advisorRun.slot !== slot;
  // a result belongs to the slot it was run for
  const res = advisorRun.slot === slot ? advisorRun.result : null;
  const stale = res != null && advisorRun.key !== advisorKey(eff, opts,
    eff.outerPin.construction === 'shoulderBolt' || eff.outerPin.construction === 'standoff' ? { ...engine, shoulderSystem: shoulderSystemFor(state.units) } : engine);
  const fromArmNow = fromArm(slot);
  const dOpts = defaultAdvisorOptions();
  // D min / max only matter while D is free
  const dLo = !lockState.on.D && opts.Dmin >= opts.Dmax;
  // the search limits keep to the ranges the session stores (a value outside would change on the next reload)
  const optErr = validateAdvisorOptions(opts);
  const optMsg = optErr.Dmin ?? optErr.Dmax ?? optErr.minPinClearance ?? optErr.altWindowMm ?? optErr.target ?? null;
  const canRun = !dLo && !optMsg;
  const T = (x: number) => u.fu('torque', x, { fixed: true });
  const chosen = res && res.valid && !stale ? (res.best ?? res.closest) : null;
  const zpSearched = chosen && res ? res.zpSearched : null;
  const motorCheckOf = (d: AdvisorDesign): MotorCheck | null =>
    joint?.motor && plan.usable ? checkMotor({ Treq: d.inputs.Treq, Tdes: d.inputs.Tdes }, joint.motor, 'cycloidal', d.Zp) : null;

  // Apply puts only the advisor's design variables onto the current inputs (materials, tolerances, speed ... edited since
  // stay), and only while the result belongs to the current inputs and locks
  const stored = gearboxOf(state, slot);
  const applyBlock = (d: AdvisorDesign): string | null => (designApplied(stored, d.inputs)
    ? 'This design is already in Gearbox design.'
    : stale ? 'Run the advisor again first: the inputs or locks changed since this design was found.' : null);
  const apply = (d: AdvisorDesign, which: string) => {
    if (applyBlock(d)) return;
    applyGearboxChange(slot, (g) => applyAdvisorDesign(g, d.inputs), `Applied the ${which} design to ${label}. The checks are updated.`);
    openSection('checks', slot);
  };
  // after Apply the result is stale by definition: say "applied" when the gearbox now holds one of its designs
  const resultDesigns = res && res.valid
    ? [res.best, res.closest, res.alternatives.oneDisc, res.alternatives.twoDisc, res.alternatives.lightest, res.alternatives.mostMargin]
    : [];
  const shownApplied = resultDesigns.some((d) => !!d && designApplied(stored, d.inputs));

  // what the joint has now, for the "now" line of the result
  const cur = useMemo(() => modelFor(eff).result, [eff]);
  const now: Now | null = cur.valid ? { housingOD: cur.derived.housingOD, util: cur.maxUtilization } : null;

  // There is a second Run button at the end of the lock table: bring the progress and the result into view as they
  // appear, so pressing Run never leaves the answer out of sight.
  const outRef = useRef<HTMLDivElement>(null);
  const wasRunning = useRef(running);
  useEffect(() => {
    const started = running && !wasRunning.current;
    const finished = !running && wasRunning.current;
    wasRunning.current = running;
    if (!started && !finished) return;
    // the progress card only when it is out of sight; the result always, its top just under the sticky header
    const t = window.setTimeout(() => scrollIntoColumn(outRef.current, started), 30);
    return () => window.clearTimeout(t);
  }, [running]);

  // the button that starts a run goes away with it: the keyboard focus then moves to the answer
  const onRun = useFocusAnswer(running, outRef);
  const start = (change?: Parameters<typeof runAdvisor>[1]) => { onRun(); runAdvisor(slot, change); };

  const nLocked = lockedCount(lockState, plan.mode);
  const lockError = LOCK_VAR_KEYS.some((k) => lockRowError(k, lockState, eff, plan.mode)) || !!lockRowError('maxHousingOD', lockState, eff, plan.mode);
  if (waitsForArm(state, slot, arm)) {
    return <WaitForArm joint={slot}>The advisor can look for a gearbox once the torque on the joint is known.</WaitForArm>;
  }
  return (
    <div className="advisor-panel">
      <p className="adv-intro">
        Finds the smallest housing that carries {T(eff.Treq)} working and {T(eff.Tdes)} design torque ({fromArmNow ? 'from the arm' : 'typed by you'}),
        with every part at or under {util(opts.target)} of its limit.{' '}
        <button type="button" className="linkish" onClick={() => openSection(slot === 'custom' ? 'design' : 'loads', slot)}>Change the loads</button>
      </p>
      {/* a finished search has nothing to add on the same inputs; the notice below offers to run again once they change */}
      {(running || !res || optMsg || lockError) && (
        <div className="run-row">
          {running
            ? <Button variant="secondary" onClick={cancelAdvisor}>Cancel</Button>
            : !res && <Button variant="primary" disabled={!canRun || lockError} onClick={() => start()}>Run advisor</Button>}
          {optMsg && !running && <span className="small flag-fail">{u.text(optMsg)} (Search settings, Advanced: search limits).</span>}
          {lockError && !running && <span className="small flag-fail">Fix the highlighted value under Your own values first.</span>}
          {running && <span className="muted small">Searching in the background.</span>}
          {otherRunning && <span className="muted small">A run for {slotLabel(state.arm, advisorRun.slot ?? '')} is in progress. Running here cancels it.</span>}
        </div>
      )}

      {plan.mode === 'motor' && !plan.feasible && (
        <Notice kind="warning" title="The motor cannot drive any ratio the advisor searches"
          actions={<Button size="sm" variant="secondary" onClick={() => updateLocks(slot, (l) => ({ ...l, ratioMotor: false, on: { ...l.on, Zp: false } }))}>Set the ratio to Free</Button>}>
          The advisor searches the nearest Zp (Zp {plan.zps[0]}) so you still get a design, but this motor will fall short at it. Pick a stronger or faster motor in Motor & ratio, or leave the motor out of the ratio.
        </Notice>
      )}
      <div ref={outRef} className="adv-out" role="group" aria-label="Result of the advisor" tabIndex={-1}>
      {running && <RunningCard />}
      {res && !running && (
        <>
          {stale && (shownApplied ? (
            <Notice kind="success" title="Applied to Gearbox design" actions={<Button size="sm" variant="secondary" disabled={!canRun || lockError} onClick={() => start()}>Run again</Button>}>
              One of the designs below is now your gearbox. Run again to search from its values.
            </Notice>
          ) : (
            <Notice kind="info" title="Something changed since this run" actions={<Button size="sm" variant="primary" disabled={!canRun || lockError} onClick={() => start()}>Run again</Button>}>
              The design below was found for your earlier values. Run again before you apply one.
            </Notice>
          ))}
          {!res.valid && (
            <Notice kind="error" title="The advisor could not run">
              {u.text(plainError(res.errors[0] ?? 'Some values need fixing.'))}{' '}
              {res.errors[0]?.startsWith('Locked') ? 'Fix that value under Your own values and run again.' : 'Fix it in Gearbox design and run again.'}
            </Notice>
          )}
          {res.valid && !res.best && (
            <Infeasible res={res} opts={opts} label={label} onApply={apply} motorCheckOf={motorCheckOf} applyBlock={applyBlock} now={now}
              onRelax={(k) => start(unlockKey(k))} />
          )}
          {res.valid && res.best && (
            <>
              <Hero d={res.best} target={res.target} elapsed={res.elapsedMs} evaluated={res.evaluated} joint={label} now={now}
                locked={res.locked} zpSearched={res.zpSearched} motorCheck={motorCheckOf(res.best)}
                onApply={() => apply(res.best as AdvisorDesign, 'recommended')} applyBlocked={applyBlock(res.best)} />
              <Alternatives res={res.alternatives} onApply={apply} applyBlock={applyBlock} />
              <Advanced label="Export DXF of the recommended design">
                <ExportDxfPanel inputs={res.best.inputs} label={`${label} advisor design`} />
              </Advanced>
              {res.warnings.length > 0 && (
                <ul className="plain-list warn-list">{res.warnings.map((w) => <li key={w}>{u.text(w)}</li>)}</ul>
              )}
            </>
          )}
        </>
      )}
      </div>

      <div className="adv-settings">
        <Section title="Your own values" summary={`${nLocked} of ${LOCK_VAR_KEYS.length} locked`} remember="adv.locks"
          defaultOpen={lockError || lockState.limitOn || LOCK_VAR_KEYS.some((k) => k !== 'Zp' && lockState.on[k])}>
          <AdvisorLocksPanel slot={slot} eff={eff} chosen={chosen} running={running} hasResult={!!res} canRun={canRun}
            onRun={() => start()} onCancel={cancelAdvisor} plan={plan} zpSearched={zpSearched} />
        </Section>
        <Section title="Search settings" summary={`up to ${util(opts.target)}, ${u.fu('length', stored.wall, { dp: 1, trim: true })} wall`} remember="adv.settings"
          defaultOpen={!!optMsg || dLo}>
          <FieldRow label="Highest load allowed" help={HELP.target} htmlFor={`adv-target-${slot}`} stacked>
            <div className="target-row">
              <input id={`adv-target-${slot}`} type="range" min={0.7} max={1} step={0.01} value={opts.target}
                onChange={(e) => set({ target: Number(e.target.value) })} aria-valuetext={`${util(opts.target)} of each limit`} />
              <output className="target-out" htmlFor={`adv-target-${slot}`}>{util(opts.target)}</output>
            </div>
          </FieldRow>
          <NumberField label="Housing wall thickness" quantity="length" value={stored.wall}
            onChange={(x) => updateGearbox(slot, (g) => ({ ...g, wall: x ?? 0 }))} defaultValue={ref.wall} help={HELP.advWall} step={0.5} />
          <Advanced label="Advanced: search limits">
            <NumberField label="Smallest pin circle" symbol="D min" quantity="length" value={opts.Dmin} onChange={(x) => set({ Dmin: x ?? 0 })}
              defaultValue={dOpts.Dmin} help={HELP.Dmin} step={1} error={optErr.Dmin ?? (dLo ? 'The smallest pin circle must be below the largest' : null)} />
            <NumberField label="Largest pin circle" symbol="D max" quantity="length" value={opts.Dmax} onChange={(x) => set({ Dmax: x ?? 0 })}
              defaultValue={dOpts.Dmax} help={HELP.Dmax} step={1} error={optErr.Dmax ?? null} />
            <NumberField label="Minimum gap between outer pins" quantity="length" value={opts.minPinClearance}
              onChange={(x) => set({ minPinClearance: x ?? 0 })} defaultValue={dOpts.minPinClearance} help={HELP.minPinClearance} step={0.25}
              error={optErr.minPinClearance ?? null} />
            <NumberField label="Alternatives search window" quantity="length" value={opts.altWindowMm}
              onChange={(x) => set({ altWindowMm: x ?? 0 })} defaultValue={dOpts.altWindowMm} help={HELP.altWindowMm} step={1}
              error={optErr.altWindowMm ?? null} />
          </Advanced>
          <div className="mat-summary">
            <p className="section-note">The search keeps the materials and the pin type of this gearbox.{' '}
              <button type="button" className="linkish" onClick={() => openSection('design', slot)}>Change them in Gearbox design</button></p>
            <div><span className="muted">Disc</span> {eff.discMaterial.kind === 'polymer' ? 'polymer' : 'metal'}, E {u.fu('stress', eff.discMaterial.E, { dp: 0 })}, Sy {u.fu('stress', eff.discMaterial.Sy, { dp: 0 })}</div>
            <div><span className="muted">Outer pins</span> {eff.outerPin.construction === 'integral' ? 'machined into the housing (no pins)' : eff.outerPin.construction === 'solid' ? 'solid pins'
              : eff.outerPin.construction === 'shoulderBolt' ? `shoulder bolts (${shoulderSystemFor(state.units) === 'inch' ? 'inch' : 'metric'} sizes searched)`
              : eff.outerPin.construction === 'standoff' ? `round standoffs, ${STANDOFF_MATERIAL_LABEL[outerStandoffSpecOf(eff.outerPin).standoffMaterial].toLowerCase()} (${shoulderSystemFor(state.units) === 'inch' ? 'inch' : 'metric'} sizes searched)` : 'bolt + bushing'}</div>
            <div><span className="muted">Inner pins</span> {eff.innerPin.construction === 'solid' ? 'solid pins' : 'standoffs'}</div>
          </div>
        </Section>
      </div>
    </div>
  );
}

/** What the joint has now, to compare a design with: housing OD (mm) and its highest load. null when it cannot be computed. */
interface Now { housingOD: number; util: number }

function RunningCard() {
  const { advisorRun, u } = useStore();
  const p = advisorRun.progress;
  const sub = p?.phase === 'verify' ? 'Re-checking the best designs at full resolution.'
    : p?.phase === 'closest' ? 'No design stays under the limit you set. Looking for the closest one.'
    : p?.phase === 'hints' ? 'Checking which of your own values could be freed.'
    : 'Trying pin circle diameters from small to large.';
  return (
    <Card title="Searching…">
      <p className="card-sub">{sub}</p>
      <ProgressBar fraction={p?.fraction ?? 0} label="Advisor progress" />
      <div className="run-stats" aria-live="polite">
        <span>{Math.round((p?.fraction ?? 0) * 100)}%</span>
        <span>{p ? `D = ${u.fu('length', p.D, { dp: 0 })}` : 'starting'}</span>
        <span>{p ? `${num(p.evaluated, 0)} designs checked` : ''}</span>
        <span>{p?.bestHousingOD != null ? `best housing so far ${u.fu('length', p.bestHousingOD, { dp: 0 })}` : 'no passing design yet'}</span>
      </div>
    </Card>
  );
}

function Tag({ k, locked }: { k: AdvisorLockKey; locked: readonly AdvisorLockKey[] | undefined }) {
  if (!locked) return null;
  const isLocked = locked.includes(k);
  // what the advisor chose is the normal case and needs no mark
  return isLocked ? <span className="lk-tag is-locked">Your value</span> : null;
}

/** The infeasible case: the closest design, what governs it, and the locks to relax (each with a one-click re-run). */
function Infeasible({ res, opts, label, onApply, onRelax, motorCheckOf, applyBlock, now }: {
  res: NonNullable<ReturnType<typeof useStore>['advisorRun']['result']>;
  now: Now | null;
  opts: { Dmin: number; Dmax: number };
  label: string;
  onApply: (d: AdvisorDesign, which: string) => void;
  onRelax: (k: RelaxHint['key']) => void;
  motorCheckOf: (d: AdvisorDesign) => MotorCheck | null;
  /** Why a design cannot be applied right now (stale result, already applied), or null */
  applyBlock?: (d: AdvisorDesign) => string | null;
}) {
  const { u } = useStore();
  const hasLocks = res.locked.some((k) => k !== 'Zp') || res.maxHousingOD != null || res.zpSearched != null;
  // the card already says what the warnings below would repeat
  const extraWarnings = res.warnings.filter((w) => !/^No design (up to|meets)|^The closest design reaches/.test(w));
  return (
    <>
      <Card className="closest-card">
        <EmptyState title={`No design keeps every part under ${util(res.target)}${hasLocks ? ' with your own values' : ''}`}>
          {hasLocks
            ? <p>Nothing the advisor can still change is enough while the values you locked stay as they are.</p>
            : <p>No pin circle between {u.fu('length', opts.Dmin, { dp: 1, trim: true })} and {u.fu('length', opts.Dmax, { dp: 1, trim: true })} is enough with these loads and materials.</p>}
        </EmptyState>
      </Card>

      {res.closest && (
        <Hero d={res.closest} target={res.target} elapsed={res.elapsedMs} evaluated={res.evaluated} joint={label} now={now}
          locked={res.locked} zpSearched={res.zpSearched} motorCheck={motorCheckOf(res.closest)} closest onApply={() => onApply(res.closest as AdvisorDesign, 'closest')}
          applyBlocked={applyBlock?.(res.closest) ?? null} />
      )}

      {res.relaxHints.length > 0 && (
        <Card title="Free one of your values">
          <p className="card-sub">The advisor tried each of these: with only that value freed, a design that stays under {util(res.target)} exists.</p>
          <ul className="hint-list">
            {res.relaxHints.map((h) => (
              <li className="hint-item" key={h.key}>
                <span className="hint-text">
                  {u.text(h.text)}
                  <small className="hint-meta">Your other values stay as they are.</small>
                </span>
                <Button size="sm" variant="secondary" onClick={() => onRelax(h.key)}>
                  {h.key === 'maxHousingOD' ? 'Remove the limit and re-run' : h.key === 'Zp' && res.zpSearched ? 'Ignore the motor ratio and re-run' : `Unlock ${h.name} and re-run`}
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {res.relaxHints.length === 0 && hasLocks && (
        <Card title="Free more of your values">
          <p className="card-sub">Freeing any single one is not enough. Free two or more, allow a higher load (Search settings, up to 100%), use a stronger disc material, or lower the loads.</p>
        </Card>
      )}
      {!hasLocks && (
        <Card>
          <ul className="plain-list">
            <li>Allow a higher load (Search settings, up to 100%), or free the gear ratio.</li>
            <li>Use a stronger disc material or solid steel pins, or lower the loads of the arm.</li>
            <li>Increase the largest pin circle.</li>
          </ul>
        </Card>
      )}
      {extraWarnings.length > 0 && (
        <ul className="plain-list warn-list">{extraWarnings.map((w) => <li key={w}>{u.text(w)}</li>)}</ul>
      )}
    </>
  );
}

export function Hero({ d, target, elapsed, evaluated, joint, onApply, locked, closest, zpSearched, motorCheck, applyBlocked = null, now = null }: {
  d: AdvisorDesign; target: number; elapsed: number; evaluated: number; joint: string; onApply: () => void;
  /** Why Apply is off right now (the result is stale, or this design is already applied); null = Apply is on */
  applyBlocked?: string | null;
  /** The gearbox the joint has now, to compare with */
  now?: Now | null;
  /** Zp values searched when the ratio came from the motor (shown on the ratio row), else null */
  zpSearched?: number[] | null;
  /** The motor against this design's ratio (Addition 8), or null/omitted */
  motorCheck?: MotorCheck | null;
  /** Variables that were locked for this run: their rows say "Your value". Omit for no marks. */
  locked?: readonly AdvisorLockKey[];
  /** This is the closest design (it does not meet the target) */
  closest?: boolean;
}) {
  const { resolvedTheme, u } = useStore();
  const model = useMemo(() => createGearboxModel(d.inputs), [d.inputs]);
  const drawing = useMemo(() => model.drawingAt(0, 480), [model]);
  const r = d.result;
  const kind = verdictKind(r.verdict);
  const L = (mm: number, dp = 2) => u.fu('length', mm, { dp });
  const T = (k: AdvisorLockKey) => <Tag k={k} locked={locked} />;
  const outerDesc = d.inputs.outerPin.construction === 'integral'
    ? `teeth machined into the housing, rr ${L(d.outerPinOD / 2, 2)}`
    : d.inputs.outerPin.construction === 'solid'
    ? `${L(d.outerPinOD, 1)} solid pin`
    : d.inputs.outerPin.construction === 'shoulderBolt'
    ? `${L(d.outerPinOD, 3)} shoulder bolt${d.outerBolt ? ` (${d.outerBolt} thread)` : ''}, no bushing`
    : d.inputs.outerPin.construction === 'standoff'
    ? `${L(d.outerPinOD, 3)} round standoff${d.outerBolt ? ` (${d.outerBolt})` : ''}, no bushing`
    : `${L(d.outerPinOD, 1)} bushing on ${d.outerBolt ?? (d.outerCustom ? 'a custom bolt' : 'bolt')} (${L(d.shankDia ?? 0, 1)} shank)`;
  const innerDesc = d.inputs.innerPin.construction === 'solid'
    ? `${L(d.innerPinOD, 1)} solid pin`
    : `${L(d.innerPinOD, 1)} ${d.innerThread ?? ''} standoff, ${L(d.innerPinBore ?? 0, 2)} bore`;
  return (
    <section className={`card hero${closest ? ' closest-card' : ''}`}>
      <header className="card-head">
        <h3 className="card-title">{closest ? 'Closest design' : 'Recommended design'} for {joint}</h3>
        <StatusChip kind={kind}>{STATUS_WORD[kind]} {util(d.maxUtilization)}</StatusChip>
      </header>
      <h2 className="hero-title">
        {L(d.housingOD, 1)} housing, {num(d.ratio, 0)}:1, {d.discs} disc{d.discs > 1 ? 's' : ''}
      </h2>
      {closest ? (
        <p className="hero-sub closest-note">
          The best your own values allow, but not under {util(target)}: the weakest point is{' '}
          <strong>{r.governing ? partName(r.governing) : d.governingLabel}</strong>, at {util(d.maxUtilization)} of its limit.
        </p>
      ) : (
        <p className="hero-sub">The smallest housing with every part at or under {util(target)} of its limit.</p>
      )}
      {now && <p className="hero-now">Now: {L(now.housingOD, 1)} housing, {util(now.util)} of its limit.</p>}
      <div className="hero-act">
        <Button variant="primary" onClick={onApply} disabled={!!applyBlocked} title={applyBlocked ?? undefined}>
          {closest ? 'Apply the closest design' : 'Apply this design'}
        </Button>
        {applyBlocked && <p className="hero-note strong">{applyBlocked}</p>}
      </div>

      <div className="hero-grid">
        <div className="hero-fig">
          <DiscSvg drawing={drawing} peak={Math.max(r.loads.FRingPeak, 1)} theme={resolvedTheme} Rp={r.derived.Rp} rr={d.inputs.rr} size={220}
            label={closest ? 'Preview of the closest disc at input angle zero' : 'Preview of the recommended disc at input angle zero'} />
        </div>
        <DataTable
          columns={1}
          rows={[
            { label: 'Pin circle diameter, D', value: L(d.D, 1), note: locked ? T('D') : undefined },
            { label: 'Housing outside diameter', value: L(d.housingOD, 1), note: `wall ${L(d.inputs.wall, 1)}` },
            { label: 'Eccentricity, e', value: L(d.e, 3), note: <>{`K1 ${fixed(d.K1, 3)}`}{T('e')}</> },
            { label: 'Gear ratio', value: `${num(d.ratio, 0)}:1`, note: <>{`Zp ${num(d.Zp, 0)}`}{zpSearched ? <span className="lk-tag is-opt">From motor</span> : T('Zp')}</> },
            ...(motorCheck && motorCheck.outputPeak_Nm != null && motorCheck.status !== 'invalid' ? [{
              label: 'Motor at this ratio',
              value: u.fu('torque', motorCheck.outputPeak_Nm, { fixed: true }),
              note: motorCheck.status === 'ok' ? `peak, enough for T_des ${u.fu('torque', d.inputs.Tdes, { fixed: true })}` : u.text(motorCheck.problems[0] ?? 'falls short'),
              flag: motorCheck.status === 'ok' ? undefined : ('fail' as const),
            }] : []),
            { label: 'Outer pins', value: outerDesc, text: true, note: locked ? T('outerPin') : undefined },
            { label: 'Inner pins', value: innerDesc, text: true, note: <>{`Rw ${L(d.Rw, 1)}`}{T('innerPin')}</> },
            { label: 'Inner pin count, Zw', value: String(d.Zw), note: locked ? T('Zw') : undefined },
            { label: 'Disc thickness, L', value: thickness(u, d.L), note: locked ? T('L') : undefined },
            { label: 'Discs', value: String(d.discs), note: <>{`${u.fu('mass', r.mass.perDisc_g, { dp: 0 })} each`}{T('discs')}</> },
            { label: 'Eccentric bearing', value: d.bearingName, note: <>{`OD ${L(d.bearingOD, 0)}`}{T('bearing')}</> },
            { label: 'Disc mass', value: u.fu('mass', d.massTotal_g, { dp: 0 }) },
            { label: 'Weakest point', value: r.governing ? checkTitle(r.governing) : d.governingLabel, text: true, note: `${util(d.maxUtilization)} of its limit` },
          ]}
        />
      </div>
      {motorCheck?.overload?.exceeds && (
        <Notice kind="warning" title="Motor can overload this design">
          {u.text(motorCheck.overload.message)}
        </Notice>
      )}
      <Advanced label="How close every part is to its limit" remember="advisor.checks">
        <ul className="mini-checks">
          {[...r.checks].sort((a, b) => b.utilization - a.utilization).map((c) => (
            <li key={c.id}>
              <span>{checkTitle(c)}</span>
              <UtilBar value={c.utilization} kind={c.status} label={`${checkTitle(c)}: ${util(c.utilization)} of its limit`} />
              <span className="util-num" aria-hidden="true">{util(c.utilization)}</span>
            </li>
          ))}
        </ul>
      </Advanced>
      <p className="hero-note hero-foot">
        Check the bearing ratings on its datasheet: the C and C0 values here are approximate. {num(evaluated, 0)} designs checked in {num(elapsed / 1000, 1)} s.
      </p>
    </section>
  );
}

export function Alternatives({ res, onApply, applyBlock }: {
  res: { oneDisc: AdvisorDesign | null; twoDisc: AdvisorDesign | null; lightest: AdvisorDesign | null; mostMargin: AdvisorDesign | null };
  onApply: (d: AdvisorDesign, which: string) => void;
  /** Why a design cannot be applied right now, or null */
  applyBlock?: (d: AdvisorDesign) => string | null;
}) {
  const { u } = useStore();
  const rows: { key: string; label: string; d: AdvisorDesign | null }[] = [
    { key: 'one', label: 'Best 1-disc', d: res.oneDisc },
    { key: 'two', label: 'Best 2-disc', d: res.twoDisc },
    { key: 'light', label: 'Lightest', d: res.lightest },
    { key: 'margin', label: 'Most margin', d: res.mostMargin },
  ];
  const L = (mm: number, dp: number) => u.fu('length', mm, { dp, fixed: true });
  return (
    <Card title="Alternatives">
      <p className="card-sub">The smallest with one and with two discs, then the lightest and the one with the most margin within a few millimetres of the best housing.</p>
      <table className="alt-table">
        <thead className="visually-hidden">
          <tr><th scope="col">Option</th><th scope="col">Design</th><th scope="col">Apply</th></tr>
        </thead>
        <tbody>
          {rows.map(({ key, label, d }) => (
            <tr key={key}>
              <th scope="row">{label}{d && <small>{util(d.maxUtilization)} of its limit</small>}</th>
              {d ? (
                <>
                  <td>
                    <span className="jt-main">{L(d.housingOD, 0)} housing, {num(d.ratio, 0)}:1, {d.discs} disc{d.discs > 1 ? 's' : ''}{d.sameAsBest && <span className="tag">recommended</span>}</span>
                    <span className="jt-sub">Pin circle {L(d.D, 0)}, e {L(d.e, 3)}, disc {thickness(u, d.L)} thick</span>
                    <span className="jt-sub">Pins {L(d.outerPinOD, 1)} outer, {L(d.innerPinOD, 1)} inner; bearing {d.bearingName}; {u.fu('mass', d.massTotal_g, { dp: 0, fixed: true })}</span>
                  </td>
                  <td className="act">
                    <Button size="sm" variant="secondary" onClick={() => onApply(d, label.toLowerCase())}
                      disabled={!!applyBlock?.(d)} title={applyBlock?.(d) ?? undefined}>Apply</Button>
                  </td>
                </>
              ) : (
                <td colSpan={2} className="none-found">None found in the search window</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
