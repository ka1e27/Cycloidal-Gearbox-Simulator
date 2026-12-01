import { useEffect, useMemo, useRef } from 'react';
import { STANDOFF_MATERIAL_LABEL, checkMotor, createGearboxModel, outerStandoffSpecOf, type AdvisorDesign, type AdvisorLockKey, type MotorCheck, type RelaxHint } from '../../calc';
import { ExportDxfPanel } from '../components/ExportDxfPanel';
import { NumberField } from '../components/NumberField';
import {
  Advanced, Button, Card, Cu, DataTable, EmptyState, FieldRow, Notice, ProgressBar, ResponsiveTable, Section,
  StatusChip, STATUS_WORD, verdictKind,
} from '../components/primitives';
import { HELP } from '../help';
import { fixed, num, thickness, util } from '../format';
import { toEngineLocks, type AdvisorLockState } from '../advisorLocks';
import { ratioPlanFor } from '../motorUi';
import { applyAdvisorDesign, designApplied, gearboxOf, locksOf, presetFor, slotLabel, validateAdvisorOptions, type Slot } from '../session';
import { advisorKey, defaultAdvisorOptions, shoulderSystemFor, useEffectiveInputs, useStore } from '../store';
import { DiscSvg } from '../viz/DiscFigure';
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
  const { state, dispatch, updateGearbox, updateLocks, runAdvisor, cancelAdvisor, advisorRun, openSection, notify, fromArm, u } = useStore();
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
    updateGearbox(slot, (g) => applyAdvisorDesign(g, d.inputs));
    notify('success', `Applied the ${which} design to ${label}. The checks are updated.`);
    openSection('checks', slot);
  };
  // after Apply the result is stale by definition: say "applied" when the gearbox now holds one of its designs
  const resultDesigns = res && res.valid
    ? [res.best, res.closest, res.alternatives.oneDisc, res.alternatives.twoDisc, res.alternatives.lightest, res.alternatives.mostMargin]
    : [];
  const shownApplied = resultDesigns.some((d) => !!d && designApplied(stored, d.inputs));

  // The run button sits above the lock table, the progress and the result below it: bring each into view as it
  // appears, so pressing Run never leaves the answer out of sight.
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

  return (
    <div className="advisor-panel">
      <div className="adv-settings">
        <DataTable columns={1} rows={[
          { label: 'Working torque, T_req', value: T(eff.Treq) },
          { label: 'Design torque, T_des', value: T(eff.Tdes), note: slot === 'custom' ? 'typed in Gearbox design' : fromArmNow ? 'from the arm model' : 'typed in Loads (arm toggle off)' },
        ]} />
        <p className="section-note">
          <button type="button" className="linkish" onClick={() => openSection(slot === 'custom' ? 'design' : 'loads', slot)}>Change the loads</button>
        </p>

        <Section title="Target and wall">
          <FieldRow label="Target utilization" help={HELP.target} htmlFor={`adv-target-${slot}`} stacked>
            <div className="target-row">
              <input id={`adv-target-${slot}`} type="range" min={0.7} max={1} step={0.01} value={opts.target}
                onChange={(e) => set({ target: Number(e.target.value) })} aria-valuetext={`${opts.target.toFixed(2)} of each limit`} />
              <output className="target-out" htmlFor={`adv-target-${slot}`}>{opts.target.toFixed(2)}</output>
            </div>
          </FieldRow>
          <NumberField label="Housing wall thickness" quantity="length" value={gearboxOf(state, slot).wall}
            onChange={(x) => updateGearbox(slot, (g) => ({ ...g, wall: x ?? 0 }))} defaultValue={ref.wall} help={HELP.advWall} step={0.5} />
          <Advanced label="Advanced: search limits">
            <NumberField label="Smallest pin circle" symbol="D min" quantity="length" value={opts.Dmin} onChange={(x) => set({ Dmin: x ?? 0 })}
              defaultValue={dOpts.Dmin} help={HELP.Dmin} step={1} error={optErr.Dmin ?? (dLo ? 'D min must be below D max' : null)} />
            <NumberField label="Largest pin circle" symbol="D max" quantity="length" value={opts.Dmax} onChange={(x) => set({ Dmax: x ?? 0 })}
              defaultValue={dOpts.Dmax} help={HELP.Dmax} step={1} error={optErr.Dmax ?? null} />
            <NumberField label="Minimum gap between outer pins" quantity="length" value={opts.minPinClearance}
              onChange={(x) => set({ minPinClearance: x ?? 0 })} defaultValue={dOpts.minPinClearance} help={HELP.minPinClearance} step={0.25}
              error={optErr.minPinClearance ?? null} />
            <NumberField label="Alternatives search window" quantity="length" value={opts.altWindowMm}
              onChange={(x) => set({ altWindowMm: x ?? 0 })} defaultValue={dOpts.altWindowMm} help={HELP.altWindowMm} step={1}
              error={optErr.altWindowMm ?? null} />
          </Advanced>
        </Section>

        <div className="mat-summary">
          <div><span className="muted">Disc</span> {eff.discMaterial.kind === 'polymer' ? 'polymer' : 'metal'}, E {u.fu('stress', eff.discMaterial.E, { dp: 0 })}, Sy {u.fu('stress', eff.discMaterial.Sy, { dp: 0 })}</div>
          <div><span className="muted">Outer pins</span> {eff.outerPin.construction === 'integral' ? 'machined into the housing (no pins)' : eff.outerPin.construction === 'solid' ? 'solid pins'
            : eff.outerPin.construction === 'shoulderBolt' ? `shoulder bolts (${shoulderSystemFor(state.units) === 'inch' ? 'inch' : 'metric'} sizes searched)`
            : eff.outerPin.construction === 'standoff' ? `round standoffs, ${STANDOFF_MATERIAL_LABEL[outerStandoffSpecOf(eff.outerPin).standoffMaterial].toLowerCase()} (${shoulderSystemFor(state.units) === 'inch' ? 'inch' : 'metric'} sizes searched)` : 'bolt + bushing'}</div>
          <div><span className="muted">Inner pins</span> {eff.innerPin.construction === 'solid' ? 'solid pins' : 'standoffs'}</div>
          <button type="button" className="linkish" onClick={() => openSection('design', slot)}>Materials and pin type come from Gearbox design</button>
        </div>

        <div className="run-row">
          {running ? (
            <Button variant="secondary" onClick={cancelAdvisor}>Cancel</Button>
          ) : (
            <Button variant="primary" disabled={!canRun} onClick={() => runAdvisor(slot)}>{res ? 'Run again' : 'Run advisor'}</Button>
          )}
          {optMsg && !running && <span className="small flag-fail">{u.text(optMsg)} (Target and wall, Advanced: search limits).</span>}
          {running && <span className="muted small">Searching in the background.</span>}
          {otherRunning && <span className="muted small">A run for {slotLabel(state.arm, advisorRun.slot ?? '')} is in progress; running here cancels it.</span>}
        </div>
      </div>

      {plan.mode === 'motor' && !plan.feasible && (
        <Notice kind="warning" title="The motor cannot drive any ratio the advisor searches"
          actions={<Button size="sm" variant="secondary" onClick={() => updateLocks(slot, (l) => ({ ...l, ratioMotor: false, on: { ...l.on, Zp: false } }))}>Set the ratio to Free</Button>}>
          The advisor searches the nearest Zp (Zp {plan.zps[0]}) so you still get a design, but this motor will fall short at it. Pick a stronger or faster motor in Motor & ratio, or leave the motor out of the ratio.
        </Notice>
      )}
      <AdvisorLocksPanel slot={slot} eff={eff} chosen={chosen} running={running} hasResult={!!res} canRun={canRun}
        onRun={() => runAdvisor(slot)} onCancel={cancelAdvisor} plan={plan} zpSearched={zpSearched} />
      <div ref={outRef} className="adv-out">
      {running && <RunningCard />}
      {!running && !res && (
        <Card>
          <EmptyState title="No design yet">
            <p>
              Press <strong>Run advisor</strong>. It finds the smallest housing where every check stays at or under {opts.target.toFixed(2)},
              optimizing only the variables you left free, then lists alternatives.
            </p>
          </EmptyState>
        </Card>
      )}
      {res && !running && (
        <>
          {stale && (shownApplied ? (
            <Notice kind="success" title="Applied to Gearbox design" actions={<Button size="sm" variant="secondary" onClick={() => runAdvisor(slot)}>Run again</Button>}>
              One of the designs below is now in Gearbox design. Run again to search from the new values.
            </Notice>
          ) : (
            <Notice kind="info" title="Inputs or locks changed since this run" actions={<Button size="sm" variant="secondary" onClick={() => runAdvisor(slot)}>Run again</Button>}>
              The design below was found for the earlier settings, so it cannot be applied until you run again.
            </Notice>
          ))}
          {!res.valid && (
            <Notice kind="error" title="The advisor could not run">
              {u.text(res.errors[0] ?? 'Check the inputs.')}{' '}
              {res.errors[0]?.startsWith('Locked') ? 'Fix the locked value above and run again.' : 'Fix it in Gearbox design and run again.'}
            </Notice>
          )}
          {res.valid && !res.best && (
            <Infeasible res={res} opts={opts} label={label} onApply={apply} motorCheckOf={motorCheckOf} applyBlock={applyBlock}
              onRelax={(k) => runAdvisor(slot, unlockKey(k))} />
          )}
          {res.valid && res.best && (
            <>
              <Hero d={res.best} target={res.target} elapsed={res.elapsedMs} evaluated={res.evaluated} joint={label}
                locked={res.locked} zpSearched={res.zpSearched} motorCheck={motorCheckOf(res.best)}
                onApply={() => apply(res.best as AdvisorDesign, 'recommended')} applyBlocked={applyBlock(res.best)} />
              <Advanced label="Export DXF of this design">
                <ExportDxfPanel inputs={res.best.inputs} label={`${label} advisor design`} />
              </Advanced>
              <Alternatives res={res.alternatives} onApply={apply} applyBlock={applyBlock} />
              {res.warnings.length > 0 && (
                <ul className="plain-list warn-list">{res.warnings.map((w) => <li key={w}>{u.text(w)}</li>)}</ul>
              )}
            </>
          )}
        </>
      )}
      </div>
    </div>
  );
}

function RunningCard() {
  const { advisorRun, u } = useStore();
  const p = advisorRun.progress;
  const sub = p?.phase === 'verify' ? 'Re-checking the best designs at full resolution.'
    : p?.phase === 'closest' ? 'No design meets the target. Looking for the closest one within your locks.'
    : p?.phase === 'hints' ? 'Checking which locks could be relaxed.'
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
  return <span className={`lk-tag ${isLocked ? 'is-locked' : 'is-opt'}`}>{isLocked ? 'Locked' : 'Optimized'}</span>;
}

/** The infeasible case: the closest design, what governs it, and the locks to relax (each with a one-click re-run). */
function Infeasible({ res, opts, label, onApply, onRelax, motorCheckOf, applyBlock }: {
  res: NonNullable<ReturnType<typeof useStore>['advisorRun']['result']>;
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
        <EmptyState title={`No design meets a target of ${res.target.toFixed(2)}${hasLocks ? ' with these locks' : ''}`}>
          {hasLocks
            ? <p>Nothing the free variables can reach keeps every check under the target while your locked values stay as they are.</p>
            : <p>Nothing between D = {u.fu('length', opts.Dmin, { dp: 1, trim: true })} and {u.fu('length', opts.Dmax, { dp: 1, trim: true })} keeps every check under the target with these loads and materials.</p>}
        </EmptyState>
      </Card>

      {res.closest && (
        <Hero d={res.closest} target={res.target} elapsed={res.elapsedMs} evaluated={res.evaluated} joint={label}
          locked={res.locked} zpSearched={res.zpSearched} motorCheck={motorCheckOf(res.closest)} closest onApply={() => onApply(res.closest as AdvisorDesign, 'closest')}
          applyBlocked={applyBlock?.(res.closest) ?? null} />
      )}

      {res.relaxHints.length > 0 && (
        <Card title="Relax a lock">
          <p className="card-sub">Each line was checked by re-running the advisor with only that lock released: a design that meets {res.target.toFixed(2)} really exists.</p>
          <ul className="hint-list">
            {res.relaxHints.map((h) => (
              <li className="hint-item" key={h.key}>
                <span className="hint-text">
                  {u.text(h.text)}
                  <small className="hint-meta">All other locks stay as they are.</small>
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
        <Card title="Relax a lock">
          <p className="card-sub">Releasing any single lock is not enough. Free two or more variables, raise the target toward 1.00, use a stronger disc material, or lower the loads.</p>
        </Card>
      )}
      {!hasLocks && (
        <Card>
          <ul className="plain-list">
            <li>Raise the target toward 1.00, or unlock the gear ratio so it can vary.</li>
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

export function Hero({ d, target, elapsed, evaluated, joint, onApply, locked, closest, zpSearched, motorCheck, applyBlocked = null }: {
  d: AdvisorDesign; target: number; elapsed: number; evaluated: number; joint: string; onApply: () => void;
  /** Why Apply is off right now (the result is stale, or this design is already applied); null = Apply is on */
  applyBlocked?: string | null;
  /** Zp values searched when the ratio came from the motor (shown on the ratio row), else null */
  zpSearched?: number[] | null;
  /** The motor against this design's ratio (Addition 8), or null/omitted */
  motorCheck?: MotorCheck | null;
  /** Variables that were locked for this run: rows get a Locked / Optimized tag. Omit for no tags. */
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
        <h3 className="card-title">{closest ? 'Closest design' : 'Recommended design'} · {joint}</h3>
        <StatusChip kind={kind}>{STATUS_WORD[kind]} · MAX {util(d.maxUtilization)}</StatusChip>
      </header>
      <h2 className="hero-title">
        {L(d.housingOD, 1)} housing, {num(d.ratio, 0)}:1, {d.discs} disc{d.discs > 1 ? 's' : ''}
      </h2>
      {closest ? (
        <p className="hero-sub closest-note">
          Lowest maximum utilization within your locks. It does not meet the target of {target.toFixed(2)}:{' '}
          <strong>{d.governingLabel}</strong> governs at {util(d.maxUtilization)}.
        </p>
      ) : (
        <p className="hero-sub">Smallest housing where every check stays at or under {target.toFixed(2)}.</p>
      )}

      <div className="hero-grid">
        <div className="hero-fig">
          <DiscSvg drawing={drawing} peak={Math.max(r.loads.FRingPeak, 1)} theme={resolvedTheme} Rp={r.derived.Rp} rr={d.inputs.rr} size={220}
            label={closest ? 'Preview of the closest disc at input angle zero' : 'Preview of the recommended disc at input angle zero'} />
          <div className="hero-fig-cap">Preview at θ = 0°</div>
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
            { label: 'Outer pins', value: outerDesc, note: locked ? T('outerPin') : undefined },
            { label: 'Inner pins', value: innerDesc, note: <>{`Rw ${L(d.Rw, 1)}`}{T('innerPin')}</> },
            { label: 'Inner pin count, Zw', value: String(d.Zw), note: locked ? T('Zw') : undefined },
            { label: 'Disc thickness, L', value: thickness(u, d.L), note: locked ? T('L') : undefined },
            { label: 'Discs', value: String(d.discs), note: <>{`${u.fu('mass', r.mass.perDisc_g, { dp: 0 })} each`}{T('discs')}</> },
            { label: 'Eccentric bearing', value: d.bearingName, note: <>{`OD ${L(d.bearingOD, 0)}`}{T('bearing')}</> },
            { label: 'Disc mass', value: u.fu('mass', d.massTotal_g, { dp: 0 }) },
            { label: 'Governing check', value: d.governingLabel, note: `utilization ${util(d.maxUtilization)}` },
          ]}
        />
      </div>
      {locked && (
        <p className="lk-legend">
          <span><span className="lk-tag is-locked">Locked</span> your value, returned exactly</span>
          <span><span className="lk-tag is-opt">Optimized</span> chosen by the advisor</span>
        </p>
      )}

      {motorCheck?.overload?.exceeds && (
        <Notice kind="warning" title="Motor can overload this design">
          {u.text(motorCheck.overload.message)}
        </Notice>
      )}
      <div className="hero-foot">
        <Button variant="primary" iconAfter="arrow" onClick={onApply} disabled={!!applyBlocked} title={applyBlocked ?? undefined}>
          {closest ? 'Apply closest to Gearbox' : 'Apply to Gearbox'}
        </Button>
        {applyBlocked && <p className="hero-note strong">{applyBlocked}</p>}
        <p className="hero-note">
          Verify bearing ratings on the datasheet: the C and C0 values here are approximate. Searched {num(evaluated, 0)} designs in {num(elapsed / 1000, 1)} s.
        </p>
      </div>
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
  const ul = u.sym('length');
  const L = (mm: number, dp: number) => u.f('length', mm, { dp, fixed: true });
  return (
    <Card title="Alternatives">
      <p className="card-sub">Smallest with each disc count, then the lightest and the most margin within a few millimetres of the best housing.</p>
      <ResponsiveTable threshold={900} className="alt-table">
        <thead>
          <tr>
            <th scope="col">Option</th>
            <th scope="col" className="num">Housing OD<small>{ul}</small></th>
            <th scope="col" className="num">Ratio</th>
            <th scope="col" className="num">D<small>{ul}</small></th>
            <th scope="col" className="num">e<small>{ul}</small></th>
            <th scope="col" className="num">Pins out / in<small>{ul} OD</small></th>
            <th scope="col" className="num">L<small>{ul}</small></th>
            <th scope="col" className="num">Discs</th>
            <th scope="col">Bearing</th>
            <th scope="col" className="num">Mass<small>{u.sym('mass')}</small></th>
            <th scope="col" className="num">Max util.</th>
            <th scope="col"><span className="visually-hidden">Apply</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, label, d }) => (
            <tr key={key}>
              <th scope="row" data-label="Option">
                {label}
                {d?.sameAsBest && <span className="tag">= recommended</span>}
              </th>
              {d ? (
                <>
                  <td className="num" data-label="Housing OD">{L(d.housingOD, 0)}<Cu>{ul}</Cu></td>
                  <td className="num" data-label="Ratio">{num(d.ratio, 0)}:1</td>
                  <td className="num" data-label="D">{L(d.D, 0)}<Cu>{ul}</Cu></td>
                  <td className="num" data-label="e">{L(d.e, 3)}<Cu>{ul}</Cu></td>
                  <td className="num" data-label="Pins out / in">{L(d.outerPinOD, 1)} / {L(d.innerPinOD, 1)}<Cu>{ul}</Cu></td>
                  <td className="num" data-label="L">{thickness(u, d.L, false)}<Cu>{ul}</Cu></td>
                  <td className="num" data-label="Discs">{d.discs}</td>
                  <td data-label="Bearing">{d.bearingName}</td>
                  <td className="num" data-label="Mass">{u.f('mass', d.massTotal_g, { dp: 0, fixed: true })}<Cu>{u.sym('mass')}</Cu></td>
                  <td className="num" data-label="Max util.">{util(d.maxUtilization)}</td>
                  <td className="act" data-label="">
                    <Button size="sm" variant="secondary" onClick={() => onApply(d, label.toLowerCase())}
                      disabled={!!applyBlock?.(d)} title={applyBlock?.(d) ?? undefined}>Apply</Button>
                  </td>
                </>
              ) : (
                <td colSpan={11} className="none-found" data-label="">None found in the search window</td>
              )}
            </tr>
          ))}
        </tbody>
      </ResponsiveTable>
    </Card>
  );
}
