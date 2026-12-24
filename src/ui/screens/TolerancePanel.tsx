// "Tolerances & backlash" inspector section (CLAUDE.md Addition 13): the machining process, clearances, plays and +-
// tolerances of one gearbox, and what follows from them: backlash at the output, binding, Monte Carlo load sharing (Kc)
// with the "use tolerance Kc" switch, torsional stiffness, slop at the tool tip and the sensitivity of each term.
// The Monte Carlo runs in the worker (src/ui/tolerance.tsx); this file only renders and edits.
import { useMemo, type ReactNode } from 'react';
import {
  ARCMIN_PER_RAD, DRILLED_HOLE_PLAY, INTEGRAL_UNUSED_TERMS, PROCESS_PRESETS, REAMED_HOLE_PLAY, armTipLevers, armTipSlop,
  BIND_TARGET_RANGE, effectiveSpec, fitTrialsFor, fittedClearances, matchProcess, processSpec, ringTolOf, shoulderBoltFor, toleranceOf,
  toleranceStacks, validateToleranceSpec, withTolerance,
  type ArmInputs, type Fix, type GearboxInputs, type GearboxResult, type ProcessId, type ToleranceResult, type ToleranceSpec, type ToleranceTerm,
} from '../../calc';
import { NumberField } from '../components/NumberField';
import { Advanced, Button, DataTable, FieldRow, Notice, ProgressBar, Segmented, SelectField, StatusChip, Switch } from '../components/primitives';
import { InfoTip } from '../components/InfoTip';
import { HELP } from '../help';
import { DASH, fixed, num } from '../format';
import { plainError } from '../plainError';
import { fixResultText, fixesGearbox, useApplyFix, useFixes } from '../fixes';
import { CUSTOM, type Slot } from '../session';
import { useStore } from '../store';
import { useAllTolerance, useStandoffPockets, useStatFit, useTolerance, type SlotTolerance } from '../tolerance';
import type { U } from '../units';
import '../../styles/tolerance.css';

const fin = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);
/** arcmin text: 14.2′ (′ = arcminute, 1/60 of a degree) */
export const arcmin = (rad: number | null | undefined, dp = 1): string => (fin(rad) ? `${fixed(rad * ARCMIN_PER_RAD, dp)}′` : DASH);
/** arcmin with degrees for readers who think in degrees: 51.5′ (0.86°) */
export const arcminDeg = (rad: number | null | undefined, dp = 1): string =>
  (fin(rad) ? `${arcmin(rad, dp)} (${fixed((rad * 180) / Math.PI, (rad * 180) / Math.PI < 0.1 ? 3 : 2)}°)` : DASH);
const pct = (x: number) => `${Math.round(x * 100)}%`;
/** target percentage: 1%, 0.5%, 2.5% */
const pctT = (x: number) => `${parseFloat((x * 100).toFixed(2))}%`;
/** Same process values, hole play and Monte Carlo settings (the inputs of the clearance fit). */
function sameProcess(a: ToleranceSpec, b: ToleranceSpec): boolean {
  const keys = ['profileError', 'pinPosition', 'pinDiaTol', 'eccError', 'innerHolePosition', 'innerPinDiaTol', 'bushingPlay', 'holePlay', 'bearingClearance', 'mcTrials', 'seed', 'bindTarget'] as const;
  return keys.every((k) => Math.abs(a[k] - b[k]) < 1e-12);
}
/** 3 decimals without a "-0.000" */
const z3 = (x: number) => (Math.abs(x) < 5e-4 ? 0 : x).toFixed(3);

interface FieldDef { k: ToleranceTerm; label: string; symbol?: string; help: keyof typeof HELP; note?: string }

const CLEARANCES: FieldDef[] = [
  { k: 'profileClearance', label: 'Profile clearance', symbol: 'Δrp', help: 'tolProfileClearance', note: 'All round the disc. The DXF disc is cut with it' },
  { k: 'innerHoleClearance', label: 'Inner hole clearance', symbol: 'Δh', help: 'tolInnerHoleClearance', note: 'On the diameter. The DXF holes are cut with it' },
];
const PLAYS: FieldDef[] = [
  { k: 'bushingPlay', label: 'Bushing play', help: 'tolBushingPlay', note: 'Radial. The DXF bushing bore is the shank + twice this' },
  { k: 'holePlay', label: 'Bolt hole play', help: 'tolHolePlay', note: 'Radial. It scatters the pin positions both ways. The DXF pin hole clearance is twice this' },
  { k: 'bearingClearance', label: 'Bearing clearance', symbol: 'c_b', help: 'tolBearingClearance', note: 'Radial, inside the eccentric bearing' },
];
const ERRORS: FieldDef[] = [
  { k: 'profileError', label: 'Profile error', symbol: '±', help: 'tolProfileError' },
  { k: 'pinPosition', label: 'Pin position', symbol: 'δQ', help: 'tolPinPosition', note: 'Radius of the true-position zone' },
  { k: 'pinDiaTol', label: 'Pin diameter', symbol: '±', help: 'tolPinDiaTol' },
  { k: 'eccError', label: 'Eccentricity error', symbol: '±δe', help: 'tolEccError' },
  { k: 'innerHolePosition', label: 'Inner hole position', help: 'tolInnerHolePosition', note: 'Radius of the true-position zone' },
  { k: 'innerPinDiaTol', label: 'Inner pin diameter', symbol: '±', help: 'tolInnerPinDiaTol' },
];

/** The section body: inputs of the slot's stored gearbox, results for its checked inputs. */
export function TolerancePanel({ slot, eff, result, index }: { slot: Slot; eff: GearboxInputs; result: GearboxResult; index: number }) {
  const tol = useTolerance(slot);
  return <ToleranceView slot={slot} eff={eff} result={result} index={index} tol={tol} />;
}

/** Pure view (tests render it with a given analysis). */
export function ToleranceView({ slot, eff, result, index, tol }: {
  slot: Slot; eff: GearboxInputs; result: GearboxResult; index: number; tol: SlotTolerance;
}) {
  const { state, updateGearbox, applyGearboxChange, u } = useStore();
  const spec = toleranceOf(eff);
  const errs = useMemo(() => validateToleranceSpec(spec), [spec]);
  // integral ring or shoulder bolt (no bushing play, the catalog shoulder band as the pin diameter tolerance)
  const ring = ringTolOf(eff);
  const integral = ring.integral;
  const shoulder = ring.shoulder;
  // round outer standoffs: no bushing play, the hole play follows the pocket switch
  const standoffR = ring.standoff ?? null;
  const setPockets = useStandoffPockets(slot);
  const specE = effectiveSpec(spec, ring);
  const statistical = spec.fitMode === 'statistical';
  // the statistical fit of the last analysis, when it was made for these process values (it does not depend on the clearances)
  const shownFit = tol.shown && tol.shown.valid && sameProcess(tol.shown.spec, specE) ? tol.shown.fit : null;
  const statFitJob = useStatFit(slot);
  // while a fit runs the clearances are the worst-case ones: compare the process values only
  const proc = matchProcess(spec, ring, statistical && !statFitJob.fitting ? shownFit?.statistical ?? null : null);
  const reamed = spec.holePlay <= REAMED_HOLE_PLAY + 1e-9;
  const set = (patch: Partial<ToleranceSpec>) => updateGearbox(slot, (g) => withTolerance(g, patch));
  const lever = slot !== CUSTOM && index >= 0 ? armTipLevers(state.arm)[index] ?? null : null;
  const fx = useFixes(slot);
  const applyFix = useApplyFix();
  const processFixes = (fx.report?.fixes ?? []).filter((f) => f.field === 'tolerance');
  const who = slot === CUSTOM ? 'Custom gearbox' : `J${index + 1}`;

  const sb = shoulder ? shoulderBoltFor(eff.rr) : null;
  const field = (d: FieldDef) => (shoulder && d.k === 'pinDiaTol'
    // the shoulder band is fixed by the catalog: shown, not edited
    ? <NumberField key={d.k} label="Shoulder diameter (half band)" symbol={d.symbol} quantity="length" value={specE.pinDiaTol}
      onChange={() => undefined} disabled step={0.001} help={HELP.shoulderBand}
      note={u.text(`Ground shoulder ${sb ? `${sb.label} (${(2 * eff.rr + sb.lower).toFixed(3)} to ${(2 * eff.rr + sb.upper).toFixed(3)} mm)` : `${(2 * eff.rr).toFixed(3)} mm (metric band assumed)`}: mean undersize ${(2 * shoulder.undersize).toFixed(4)} mm adds a ${shoulder.undersize.toFixed(4)} mm gap at every pin; ± ${(specE.pinDiaTol).toFixed(4)} mm on the diameter is random`)} />
    : <NumberField key={d.k} label={d.label} symbol={d.symbol} quantity="length" value={spec[d.k]}
      onChange={(v) => set({ [d.k]: v ?? 0 })} defaultValue={processSpec(proc ?? 'mill', { integral: ring, holePlay: spec.holePlay })[d.k]} step={0.005}
      help={HELP[d.help]} error={errs[d.k]} note={d.note} />
  );
  const shown = (list: FieldDef[]) => list.filter((d) => !(integral && INTEGRAL_UNUSED_TERMS.includes(d.k)) && !((shoulder || standoffR) && d.k === 'bushingPlay'));

  /**
   * Apply a preset spec: the worst-case fit right away; in statistical mode the worker's fit replaces the clearances when
   * it returns (the previous fitted values stay on show, marked "fitting…").
   */
  const applyPreset = (next: ToleranceSpec) => {
    updateGearbox(slot, (g) => ({ ...g, tolerance: next }));
    if (next.fitMode === 'statistical') statFitJob.request({ ...eff, tolerance: next }, next);
  };
  const pickProcess = (id: string) => {
    if (id === 'custom') return;
    // a reamed hole fit is kept
    applyPreset(processSpec(id as ProcessId, { integral: ring, holePlay: (reamed || standoffR) && !integral ? spec.holePlay : undefined, keep: spec }));
  };
  /** Change a setting the fit depends on: a preset re-fits its clearances, custom clearances stay as typed. */
  const refit = (patch: Partial<ToleranceSpec>) => {
    if (proc) applyPreset(processSpec(proc, { integral: ring, holePlay: patch.holePlay ?? spec.holePlay, keep: { ...spec, ...patch } }));
    else set(patch);
  };
  const setReamed = (v: boolean) => refit({ holePlay: v ? REAMED_HOLE_PLAY : DRILLED_HOLE_PLAY });
  const st = toleranceStacks(spec, ring);
  const worstFit = fittedClearances(spec, ring);
  const statFit = shownFit && Number.isFinite(shownFit.statistical.profileClearance) ? shownFit.statistical : null;
  const fit = statistical ? statFit : worstFit;
  const mm3 = (x: number) => x.toFixed(3);
  const why = integral
    ? `profile error ${mm3(spec.profileError)} × 2 (disc and teeth) + eccentricity ${mm3(spec.eccError)}`
    : shoulder
    ? `profile error ${mm3(spec.profileError)} + pin position ${mm3(spec.pinPosition)} + hole play ${mm3(spec.holePlay)} + shoulder band ${mm3(specE.pinDiaTol / 2)} + eccentricity ${mm3(spec.eccError)} − mean shoulder undersize ${mm3(shoulder.undersize)}`
    : `profile error ${mm3(spec.profileError)} + pin position ${mm3(spec.pinPosition)} + hole play ${mm3(spec.holePlay)} + pin diameter ${mm3(spec.pinDiaTol / 2)} + eccentricity ${mm3(spec.eccError)}`;
  const custom = !proc;
  const refitted = custom && fit != null
    && (Math.abs(fit.profileClearance - spec.profileClearance) > 1e-9 || Math.abs(fit.innerHoleClearance - spec.innerHoleClearance) > 1e-9);
  const fitNote = custom ? (
    <>
      You edited a clearance or an error. Pick a process to start again from its typical values
      {refitted && (
        <>, or{' '}
          <button type="button" className="linkish" onClick={() => fit && set({ profileClearance: fit.profileClearance, innerHoleClearance: fit.innerHoleClearance })}>use the fitted clearances</button>
        </>
      )}.
    </>
  ) : (
    <>
      {PROCESS_PRESETS.find((p) => p.id === proc)?.note}{' '}
      {statistical && statFitJob.fitting ? 'Fitting the clearances…' : u.text(`Clearances fitted to it: ${mm3(spec.profileClearance)} mm around the disc, ${mm3(spec.innerHoleClearance)} mm in the inner holes.`)}
    </>
  );
  const fitDetail = (
    <div className="tol-fit">
      <p>{u.text(`Around the disc (profile): ${mm3(worstFit.profileClearance)} mm covers the worst case${statFit ? `, ${mm3(statFit.profileClearance)} mm covers all but ${pctT(spec.bindTarget)} of builds` : ''}.`)}</p>
      <p>{u.text(`Inner holes: ${mm3(worstFit.innerHoleClearance)} mm covers the worst case${statFit ? `, ${mm3(statFit.innerHoleClearance)} mm covers all but ${pctT(spec.bindTarget)} of builds` : ''}.`)}</p>
      <p>{u.text(`The worst case adds every error up and rounds up to 0.005 mm, so no build can bind. Profile: ${why} = ${mm3(st.profile)} mm. Inner holes: 2 × (hole position ${mm3(spec.innerHolePosition)} + pin diameter ${mm3(spec.innerPinDiaTol / 2)} + eccentricity ${mm3(spec.eccError)}) = ${mm3(2 * st.inner)} mm.`)}</p>
      {statistical && (
        <p>{`The statistical fit is the smallest clearance (in 0.005 mm steps) at which at most ${pctT(spec.bindTarget)} of ${statFit?.trials ?? fitTrialsFor(spec.bindTarget)} random builds bind${statFitJob.fitting ? ': fitting…' : statFit ? ` (it took ${Math.round(statFit.elapsedMs)} ms)` : ': computing…'}.`}</p>
      )}
    </div>
  );

  return (
    <div className={`tol-body${tol.pending ? ' is-pending' : ''}`}>
      <SelectField label="Machining process" value={proc ?? 'custom'} onChange={pickProcess} help={HELP.tolProcess}
        options={[
          ...PROCESS_PRESETS.map((p) => ({ value: p.id, label: p.label, title: p.note })),
          ...(proc ? [] : [{ value: 'custom', label: 'Custom (edited values)' }]),
        ]}
        note={fitNote} />
      <FieldRow label="Fit the clearances so that" help={HELP.tolFitMode} stacked>
        <Segmented<'worst' | 'statistical'> label="Fit the clearances so that" size="sm" fullWidth value={spec.fitMode}
          onChange={(m) => refit({ fitMode: m })}
          options={[
            { value: 'worst', label: 'No build binds', title: 'Worst case: covers every error at its limit at once' },
            { value: 'statistical', label: `At most ${pctT(spec.bindTarget)} bind`, title: 'Statistical: less play, but a few builds may need a part swapped or the disc lapped' },
          ]} />
      </FieldRow>
      {statistical && (
        <NumberField label="Accepted binding" unit="% of builds" value={Math.round(spec.bindTarget * 1e5) / 1e3}
          onChange={(v) => refit({ bindTarget: (v ?? 1) / 100 })} defaultValue={1} step={0.5} help={HELP.tolBindTarget}
          error={errs.bindTarget} note={`${BIND_TARGET_RANGE[0] * 100}% to ${BIND_TARGET_RANGE[1] * 100}%`} />
      )}
      {standoffR ? (
        <Switch checked={standoffR.pocketLocated} onChange={(v) => setPockets(eff, v)}
          label="Standoffs located in pockets" help={HELP.standoffPockets}
          description={u.text(standoffR.pocketLocated ? 'Milled pockets hold them: 0.02 mm of play' : 'Screwed on through clearance holes: 0.1 mm of play')} />
      ) : !integral && (
        <Switch checked={reamed} onChange={setReamed}
          label="Reamed or dowel-fit pin holes" description={u.text(reamed ? 'The pins sit tight: 0.005 mm of play' : 'Off: plain clearance holes, usually the largest source of play')} help={HELP.tolReamed} />
      )}

      <ToleranceResults slot={slot} eff={eff} result={result} tol={tol} lever={lever} u={u}
        onUseKc={(v) => updateGearbox(slot, (g) => ({ ...g, useToleranceKc: v }))}
        onClearance={(patch, text) => applyGearboxChange(slot, (g) => withTolerance(g, patch), u.text(`${who}: ${text}`))}
        processFixes={processFixes} onFix={(f) => applyFix(slot, f)} />

      <Advanced label="Edit the clearances and errors" remember="tol.values" defaultOpen={custom}
        badge={Object.keys(errs).length > 0 ? <span className="fix-badge is-inside">check inside</span> : undefined}>
        <h4 className="subgroup-h">Clearances you leave on purpose</h4>
        {shown(CLEARANCES).map(field)}
        {shown(PLAYS).length > 0 && <h4 className="subgroup-h">Play and hole fit</h4>}
        {shown(PLAYS).map(field)}
        <h4 className="subgroup-h">Machining errors (plus or minus, random)</h4>
        {shown(ERRORS).map((d) => (integral && d.k === 'profileError'
          ? field({ ...d, label: 'Profile error (disc and teeth)' })
          : field(d)))}
        <h4 className="subgroup-h">Simulation</h4>
        <NumberField label="Random builds" unit="builds" value={spec.mcTrials} onChange={(v) => set({ mcTrials: v ?? spec.mcTrials })}
          defaultValue={1000} step={100} help={HELP.tolTrials} error={errs.mcTrials} />
        <NumberField label="Seed" value={spec.seed} onChange={(v) => set({ seed: v ?? 0 })} defaultValue={1} step={1}
          help={HELP.tolSeed} error={errs.seed} />
      </Advanced>
      <Advanced label="How the clearances are worked out" remember="tol.how">
        {fitDetail}
      </Advanced>
    </div>
  );
}

function ToleranceResults({ slot, eff, result, tol, lever, u, onUseKc, onClearance, processFixes, onFix }: {
  slot: Slot; eff: GearboxInputs; result: GearboxResult; tol: SlotTolerance; lever: number | null; u: U;
  onUseKc: (v: boolean) => void; onClearance: (patch: Partial<ToleranceSpec>, text: string) => void;
  processFixes: Fix[]; onFix: (f: Fix) => void;
}) {
  const r = tol.shown;
  const useKc = eff.useToleranceKc === true;
  const kcNow = result.kc;
  const kcLine = !useKc
    ? `The checks use the Kc you typed: ${fixed(kcNow?.typedKc, 2)} for strength, ${fixed(kcNow?.typedKcLife, 2)} for life.`
    : kcNow?.source === 'tolerance'
      ? `The checks use the tolerance Kc ${fixed(kcNow.Kc, 2)} and Kc life ${fixed(kcNow.KcLife, 2)} (most builds), not the typed ${fixed(kcNow.typedKc, 2)} and ${fixed(kcNow.typedKcLife, 2)}.`
      : `The checks use the typed Kc ${fixed(kcNow?.typedKc, 2)} and ${fixed(kcNow?.typedKcLife, 2)} until the simulation has a value${r && r.valid && !r.statsShown ? ' (most builds bind: raise the clearance first)' : ''}.`;
  const kcSwitch = (
    <Switch checked={useKc} onChange={onUseKc} label="Use tolerance Kc in the checks" description={kcLine} help={HELP.tolUseKc} />
  );
  /** Load sharing and its switch: folded, and open when the checks use it. */
  const kcFold = (body?: ReactNode) => (
    <Advanced label="How evenly the pins share the load (Kc)" remember="tol.kc" defaultOpen={useKc}>
      {body}
      {kcSwitch}
      {processFixes.length > 0 && (
        <div className="fix-line">
          <span className="fix-line-h">Tighter process</span>
          {processFixes.map((f) => (
            <button key={f.short} type="button" className={`fix-btn${fixesGearbox(f) ? ' is-pass' : ''}`} onClick={() => onFix(f)}>
              {u.text(f.short)} <span className="fix-btn-res">({fixResultText(f)})</span>
            </button>
          ))}
        </div>
      )}
    </Advanced>
  );

  if (!r) {
    return (
      <div className="tol-results" role="status" aria-live="polite">
        {tol.progress != null ? <ProgressBar fraction={tol.progress} label="Simulating random builds" /> : null}
        <p className="muted">{tol.pending || tol.progress != null ? 'Simulating random builds with your machining errors…' : 'The simulation runs in the background.'}</p>
        {kcFold()}
      </div>
    );
  }
  if (!r.valid) {
    return (
      <div className="tol-results">
        <Notice kind="error" title="The tolerance analysis cannot run">
          <ul className="plain-list">{r.errors.slice(0, 4).map((e) => <li key={e}>{u.text(plainError(e))}</li>)}</ul>
        </Notice>
        {kcFold()}
      </div>
    );
  }
  const b = r.binding;
  const bl = r.backlash;
  const tip = (rad: number) => (lever != null && fin(rad) ? u.fu('length', rad * lever, { dp: 1 }) : null);
  const p95 = bl.mc.p95;
  const twist = r.stiffness.twistReq;
  const tipTotal = lever != null && fin(p95) ? (p95 + twist) * lever : null;
  const someBind = r.freeBuilds < r.trials;
  const manyBind = r.bindProb > 0.05;
  // the one-click clearances follow the fit mode (statistical: the Monte Carlo fit, worst: the stack)
  const stat = r.spec.fitMode === 'statistical' ? r.fit.statistical : null;
  const sugP = stat && fin(stat.profileClearance) ? stat.profileClearance : b.suggestedProfileClearance;
  const sugI = stat && fin(stat.innerHoleClearance) ? stat.innerHoleClearance : b.suggestedInnerHoleClearance;
  const why = stat ? `so at most ${pctT(r.spec.bindTarget)} of builds bind` : 'so no build can bind';
  // the statistical share comes from the fit's own large sample (the analysis sample is too small for a 1% tail)
  const needP = b.binds && r.spec.profileClearance < sugP - 1e-9;
  const needI = b.innerBinds && r.spec.innerHoleClearance < sugI - 1e-9;
  const fixButtons = (
    <>
      {needP && (
        <Button size="sm" variant="primary" onClick={() => onClearance({ profileClearance: sugP }, `profile clearance set to ${sugP.toFixed(3)} mm, ${why}.`)}>
          {u.text(`Set the profile clearance to ${sugP.toFixed(3)} mm`)}
        </Button>
      )}
      {needI && (
        <Button size="sm" variant={needP ? 'secondary' : 'primary'} onClick={() => onClearance({ innerHoleClearance: sugI }, `inner hole clearance set to ${sugI.toFixed(3)} mm, ${why}.`)}>
          {u.text(`Set the inner hole clearance to ${sugI.toFixed(3)} mm`)}
        </Button>
      )}
    </>
  );
  /** One kind of build: its play at the output and what that does at the tool tip. */
  const builds: { name: string; sub: string; rad: number; main?: boolean }[] = [
    ...(r.statsShown ? [
      { name: 'Most builds', sub: '95 of 100 have less', rad: bl.mc.p95, main: true },
      { name: 'Typical build', sub: 'half have less', rad: bl.mc.p50 },
    ] : []),
    { name: 'Perfect parts', sub: 'only your clearances', rad: bl.design.total },
    { name: 'Worst case', sub: 'every error at its limit', rad: bl.worst.total },
  ];

  return (
    <div className="tol-results" aria-live="polite">
      {tol.pending && <div className="tol-updating">{tol.progress != null ? <ProgressBar fraction={tol.progress} label="Simulating random builds" /> : null}<span className="muted">Updating…</span></div>}

      {(b.binds || b.innerBinds) && stat && !needP && !needI ? (
        <Notice kind="info" title={`About ${pctT(Math.max(stat.ringProb, stat.innerProb))} of builds may bind at assembly`}>
          <p>{u.text(`You accept up to ${pctT(r.spec.bindTarget)}. Covering every build would take ${b.requiredProfileClearance.toFixed(3)} mm around the disc and ${b.requiredInnerHoleClearance.toFixed(3)} mm in the inner holes. When one binds, swap a part or lap the disc.`)}</p>
        </Notice>
      ) : (b.binds || b.innerBinds) ? (
        <Notice kind={manyBind ? 'error' : 'warning'}
          title={manyBind
            ? `${pct(r.bindProb)} of the random builds bind`
            : b.binds && b.innerBinds ? 'The disc and the inner pins can bind' : b.binds ? 'The disc can bind on the outer pins' : 'The inner pins can bind in their holes'}
          actions={fixButtons}>
          {b.binds && <p>{u.text(`With every error at its limit the disc needs ${b.requiredProfileClearance.toFixed(3)} mm of clearance all round, and it has ${r.spec.profileClearance.toFixed(3)} mm. ${pct(b.interferenceProb)} of the random builds jam somewhere in a turn.`)}</p>}
          {b.innerBinds && <p>{u.text(`The inner holes need ${b.requiredInnerHoleClearance.toFixed(3)} mm of clearance, and they have ${r.spec.innerHoleClearance.toFixed(3)} mm. ${pct(b.innerInterferenceProb)} of the random builds do not fit.`)}</p>}
          {someBind && <p>The numbers below use only the {r.freeBuilds} of {r.trials} builds that fit and turn.</p>}
        </Notice>
      ) : (
        <p className="tol-ok">
          <StatusChip kind="ok">Always turns freely</StatusChip>{' '}
          {b.minGapWorst < 5e-4 && b.innerMinGapWorst < 5e-4
            ? 'Even with every error at its limit, nothing jams.'
            : u.text(`Even with every error at its limit, ${z3(b.minGapWorst)} mm is left at the outer pins and ${z3(b.innerMinGapWorst)} mm in the inner holes.`)}
        </p>
      )}

      <h4 className="subgroup-h tol-h">Backlash at the output <InfoTip help={HELP.tolBacklash} label="Backlash" /></h4>
      <p className="tol-explain">
        Backlash is free play: how far you can rock the output by hand while the motor holds still. It is measured in arcminutes
        (′), and 60′ is one degree.
      </p>
      {!r.statsShown ? (
        <Notice kind="error" title="Most builds bind: raise the clearance" actions={fixButtons}>
          <p>Only {r.freeBuilds} of {r.trials} random builds fit and turn, too few to say how much play a real one has.</p>
        </Notice>
      ) : null}
      <table className="ctable">
        <thead>
          <tr><th scope="col">Parts</th><th scope="col">Play</th>{lever != null && <th scope="col">At the tool tip</th>}</tr>
        </thead>
        <tbody>
          {builds.map((x) => (
            <tr key={x.name} className={x.main ? 'is-main' : undefined}>
              <th scope="row">{x.name} <small>{x.sub}</small></th>
              <td>{arcminDeg(x.rad)}</td>
              {lever != null && <td>{tip(x.rad) ?? DASH}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {r.statsShown && bl.mc.p50 < bl.design.total && (
        <p className="tol-note muted">Real parts can have less play than perfect ones: the tightest pin stops the disc first.</p>
      )}

      <h4 className="subgroup-h">Under load</h4>
      <DataTable columns={1} rows={[
        ...(lever != null ? [{
          label: 'Tool tip slop', value: tipTotal != null ? u.fu('length', tipTotal, { dp: 1 }) : DASH,
          explain: u.text(`How far this joint alone lets the tool tip move: its play in most builds plus its twist, ${lever.toFixed(0)} mm from the tip with the arm straight out.`),
        }] : []),
        { label: 'Twist at the working torque', value: arcminDeg(twist, 2), explain: 'How far the output winds up under T_req, on top of the play.' },
        {
          label: 'Torsional stiffness', value: `${u.fu('torque', r.stiffness.Kt_Nm_per_arcmin, { dp: 2 })} per arcmin`,
          explain: `Counts the outer pins only (${num(r.stiffness.life.k / 1000, 1)} kN/mm each: contact ${num(r.stiffness.life.kc / 1000, 1)}${Number.isFinite(r.stiffness.life.kb) ? `, bending ${num(r.stiffness.life.kb / 1000, 1)}` : ', rigid teeth'}). The inner pins, bearing and housing make the real gearbox softer.`,
        },
      ]} />

      {kcFold(
        <>
          <p className="tol-note muted">Machining errors leave some pins carrying more than their share. Kc says how much more the busiest pin carries.</p>
          {r.statsShown && (
            <DataTable columns={1} rows={[
              { label: 'Kc for strength', value: `${fixed(r.kc.strength.p95, 2)} in most builds`, note: `typical ${fixed(r.kc.strength.p50, 2)}, perfect parts ${fixed(r.kc.designStrength, 2)}, you typed ${fixed(r.kc.typedKc, 2)}`, flag: fin(r.kc.strength.p95) && r.kc.strength.p95 > r.kc.typedKc ? 'marginal' : undefined },
              { label: 'Kc for life', value: `${fixed(r.kc.life.p95, 2)} in most builds`, note: `typical ${fixed(r.kc.life.p50, 2)}, perfect parts ${fixed(r.kc.designLife, 2)}, you typed ${fixed(r.kc.typedKcLife, 2)}`, flag: fin(r.kc.life.p95) && r.kc.life.p95 > r.kc.typedKcLife ? 'marginal' : undefined },
            ]} />
          )}
          <p className="tol-note muted">This is an upper bound for parts as built, before run-in. Only the outer pins give way in the model, and running in wears the high spots down.</p>
        </>,
      )}

      {r.sensitivity && (
        <Advanced label="Which errors matter most" remember="tol.sens">
          <p className="tol-note muted">
            With perfect parts, {arcmin(bl.design.ring)} of the play is at the outer pins and {arcmin(bl.design.inner)} is in the inner holes
            ({eff.outerPin.construction === 'shoulderBolt' ? 'shoulders at their mean undersize' : eff.outerPin.construction === 'standoff' ? 'no bushing play with standoffs' : r.integral ? 'no pins, so no pin play' : 'bushing play at its average'}).
          </p>
          <SensList title="Share of the worst-case backlash, each one alone" items={r.sensitivity.backlash} fmt={(v) => arcmin(v)} />
          <SensList title="Share of the uneven load (Kc variance), each random error alone" items={r.sensitivity.kc} />
        </Advanced>
      )}
      <span className="visually-hidden">{slot}</span>
    </div>
  );
}

function SensList({ title, items, fmt }: { title: string; items: { term: string; label: string; value: number; share: number }[]; fmt?: (v: number) => string }) {
  const list = items.filter((x) => x.share > 0.0005).sort((a, b) => b.share - a.share);
  return (
    <div className="tol-sens">
      <div className="tol-sens-h">{title}</div>
      {list.length === 0 ? <p className="muted">Nothing contributes.</p> : (
        <ul>
          {list.map((x) => (
            <li key={x.term}>
              <span className="tol-sens-l">{x.label}</span>
              <span className="tol-sens-bar" aria-hidden="true"><i style={{ width: `${Math.max(2, x.share * 100)}%` }} /></span>
              <span className="tol-sens-v">{pct(x.share)}{fmt ? ` (${fmt(x.value)})` : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Collapsed-section summary: "14.2′ (0.24°) play", or the binding / running state. */
export function ToleranceSummary({ slot }: { slot: Slot }) {
  const t = useTolerance(slot);
  const r = t.result;
  if (!r) return <>{t.progress != null ? `Working, ${Math.round(t.progress * 100)}%` : 'Working…'}</>;
  if (!r.valid) return <>Check its inputs</>;
  if (!r.statsShown) return <>Most builds bind ({pct(r.bindProb)})</>;
  if (r.binding.binds || r.binding.innerBinds) return <>Can bind ({pct(r.bindProb)})</>;
  return <>{arcminDeg(r.backlash.mc.p95)} play</>;
}

// ---------------------------------------------------------------------------
// Arm item: tip slop of every joint
// ---------------------------------------------------------------------------

type AllTolerance = Record<string, ToleranceResult | null>;

/**
 * The tip slop of the arm from the results so far. The joints are worked out one after the other, so until `done` reaches
 * `geared` the sum is only part of the answer and is not shown as the total.
 */
export function armSlopOf(arm: ArmInputs, all: AllTolerance) {
  const geared = arm.joints.filter((j) => j.drive === 'cycloidal');
  const per = arm.joints.map((j) => {
    if (j.drive !== 'cycloidal') return null;
    const r = all[j.id];
    if (!r || !r.valid || !r.statsShown || !fin(r.backlash.mc.p95)) return null;
    return { backlash: r.backlash.mc.p95, twist: r.stiffness.twistReq };
  });
  return { slop: armTipSlop(armTipLevers(arm), per), geared: geared.length, done: geared.filter((j) => all[j.id]).length };
}

/** The same in a few words for the closed section: "Up to 41.6 mm". */
export function armSlopText({ slop, geared, done }: ReturnType<typeof armSlopOf>, len: (mm: number) => string): string {
  if (!geared) return 'No gearboxes';
  if (done < geared) return 'Working…';
  if (!slop.counted) return 'Check the gearboxes';
  return `Up to ${len(slop.sum)}${slop.counted < geared ? `, ${slop.counted} of ${geared} joints` : ''}`;
}

export function ArmSlopCard() {
  const { state, u, openSection } = useStore();
  const all = useAllTolerance();
  const { slop, geared, done } = useMemo(() => armSlopOf(state.arm, all), [state.arm, all]);
  const joints = state.arm.joints;
  const len = (mm: number) => u.fu('length', mm, { dp: 1 });
  const total = done === geared && slop.counted > 0;
  const added = done < geared ? `Working: ${done} of the ${geared} gearboxes done so far.`
    : !slop.counted ? undefined
    : slop.counted < geared ? `${slop.counted} of the ${geared} gearboxes added up.`
      : geared === 1 ? 'The one gearbox on the arm.' : `All ${geared} gearboxes added up.`;
  return (
    <div className="tol-arm">
      {total && (
        <p className="tol-lead">
          Play and twist in the gearboxes can move the tool tip by up to <strong>{len(slop.sum)}</strong>, and by about <strong>{len(slop.rss)}</strong> in practice.
        </p>
      )}
      <table className="ctable">
        <thead>
          <tr><th scope="col">Joint</th><th scope="col">Play</th><th scope="col">Twist</th><th scope="col">Moves the tip</th></tr>
        </thead>
        <tbody>
          {joints.map((j, i) => {
            const s = slop.joints[i];
            const r = j.drive === 'cycloidal' ? all[j.id] : null;
            const waiting = j.drive !== 'cycloidal' ? 'servo, not included'
              : !r ? 'working…'
                : !r.valid ? 'check its inputs'
                  : !r.statsShown ? 'most builds bind' : null;
            const name = `J${i + 1}${j.name.trim() ? ` ${j.name.trim()}` : ''}`;
            return (
              <tr key={j.id}>
                <th scope="row">
                  {j.drive === 'cycloidal'
                    ? <button type="button" className="linkish strong" onClick={() => openSection('tolerance', j.id)}>{name}</button>
                    : name}
                  <small>{u.fu('length', s.lever, { dp: 0 })} from the tip</small>
                </th>
                {waiting ? <td colSpan={3} className="is-text">{waiting}</td> : (
                  <>
                    <td>{arcminDeg(s.backlash)}</td>
                    <td>{arcmin(s.twist, 2)}</td>
                    <td className="strong">{s.tip != null ? len(s.tip) : DASH}</td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      <DataTable columns={1} rows={[
        { label: 'Whole arm, at most', value: total ? len(slop.sum) : DASH, explain: added },
        { label: 'Whole arm, likely', value: total ? len(slop.rss) : DASH, explain: 'The joints rarely all slip the same way at once (root-sum-square).' },
      ]} />
      <p className="tol-note muted">Each joint: its play in most builds (p95) plus its twist at the working torque, times its distance to the tool tip with the arm straight out. Servo joints are not included.</p>
    </div>
  );
}

export function ArmSlopSummary() {
  const { state, u } = useStore();
  const all = useAllTolerance();
  return <>{armSlopText(armSlopOf(state.arm, all), (mm) => u.fu('length', mm, { dp: 1 }))}</>;
}
