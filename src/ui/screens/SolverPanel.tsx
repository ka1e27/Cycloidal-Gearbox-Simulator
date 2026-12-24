import { useEffect, useMemo, useRef, useState } from 'react';
import { applySolverSolution, deriveGeometry, getCalcClient, type CalcJob, type GearboxInputs, type SolverResult } from '../../calc';
import { WaitForArm } from '../components/ArmProblem';
import { Button, Notice, ProgressBar, StatusChip } from '../components/primitives';
import { refocus, useFocusAnswer } from '../components/refocus';
import { fixed, util } from '../format';
import { plainError } from '../plainError';
import { useStore } from '../store';
import { slotLabel, waitsForArm, type Slot } from '../session';
import { useWidth } from '../viz/useWidth';
import { solverKey } from '../workbench/solverKey';

export { solverKey };


export function Heat({ res, curD, curK1 }: { res: SolverResult; curD: number; curK1: number }) {
  const { u } = useStore();
  const [ref, W] = useWidth<HTMLDivElement>(520);
  const { D, K1, score } = res.grid;
  if (!D.length || !K1.length) return null;
  const m = { l: 54, r: 8, t: 8, b: 30 };
  const iw = W - m.l - m.r;
  const cw = iw / D.length;
  const rows = K1.length;
  const ch = Math.max(8, Math.min(14, 200 / rows));
  const ih = ch * rows;
  const H = ih + m.t + m.b;
  // Axis ticks in the display unit: the smallest tidy step that gives at most 6 ticks (the swept range
  // shrinks to a few tens of mm when a solution is found early, so a fixed 20 mm / 1 in step could leave one tick).
  const lo = u.toDisplay('length', D[0]);
  const hi = u.toDisplay('length', D[D.length - 1]);
  const count = (s: number) => Math.floor(hi / s + 1e-9) - Math.ceil(lo / s - 1e-9) + 1;
  const step = [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 25, 50, 100].find((s) => count(s) <= 6) ?? 100;
  const dTicks: { mm: number; label: string }[] = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + 1e-9; k++) {
    const v = k * step;
    dTicks.push({ mm: u.fromDisplay('length', v), label: String(parseFloat(v.toFixed(2))) });
  }
  const cls = (s: number | null) => (s == null ? 'hm-none' : s <= 0.85 ? 'hm-ok' : s <= 1 ? 'hm-marginal' : 'hm-fail');
  const x = (d: number) => m.l + ((d - D[0]) / (D[D.length - 1] - D[0] || 1)) * (iw - cw) + cw / 2;
  const y = (k: number) => m.t + ih - ((k - K1[0]) / (K1[K1.length - 1] - K1[0] || 1)) * (ih - ch) - ch / 2;
  // the legend names only what the map shows: the search stops at the first size that passes, often below the size now
  const kinds = new Set(score.flat().map(cls));
  const showCur = curD >= D[0] && curD <= D[D.length - 1] && curK1 >= K1[0] - 0.05 && curK1 <= K1[K1.length - 1] + 0.05;
  const showBest = res.minD != null && res.bestK1 != null;
  return (
    <div ref={ref} className="chart">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label="Map of the contact load over pin circle diameter and K1. Green cells are OK, amber are near the limit, red fail, grey cannot be built.">
        {score.map((row, i) =>
          row.map((s, j) => (
            <rect key={`${i}-${j}`} className={cls(s)} x={m.l + i * cw} y={m.t + ih - (j + 1) * ch} width={Math.ceil(cw) + 0.5} height={ch + 0.5}>
              <title>{`D ${u.fu('length', D[i], { dp: 0 })}, K1 ${K1[j].toFixed(3)}: ${s == null ? 'cannot be built' : `contact at ${util(s)} of its limit`}`}</title>
            </rect>
          )),
        )}
        {dTicks.map((t) => (
          <text key={t.label} className="ch-axis" x={x(t.mm)} y={H - 14} textAnchor="middle">{t.label}</text>
        ))}
        <text className="ch-axis" x={m.l + iw / 2} y={H - 1} textAnchor="middle">Pin circle, {u.sym('length')}</text>
        <text className="ch-axis" x={0} y={0} textAnchor="middle" transform={`translate(10 ${m.t + ih / 2}) rotate(-90)`}>K1</text>
        {[0.4, 0.6, 0.85].map((k) => (
          <text key={k} className="ch-axis" x={m.l - 5} y={y(k) + 4} textAnchor="end">{k.toFixed(2)}</text>
        ))}
        {showCur && (
          <circle className="hm-cur" cx={x(curD)} cy={y(Math.min(K1[K1.length - 1], Math.max(K1[0], curK1)))} r={5} />
        )}
        {showBest && <path className="hm-best" d={`M${x(res.minD!)} ${y(res.bestK1!) - 7} l6 6 l-6 6 l-6 -6 z`} />}
      </svg>
      <div className="ch-legend">
        {kinds.has('hm-ok') && <span><i className="hm-swatch hm-ok" /> OK</span>}
        {kinds.has('hm-marginal') && <span><i className="hm-swatch hm-marginal" /> Near limit</span>}
        {kinds.has('hm-fail') && <span><i className="hm-swatch hm-fail" /> Fails</span>}
        {kinds.has('hm-none') && <span><i className="hm-swatch hm-none" /> Cannot be built</span>}
        {showCur && <span><i className="hm-mark" /> Now</span>}
        {showBest && <span><i className="hm-mark is-best" /> Smallest that passes</span>}
      </div>
    </div>
  );
}

/**
 * Housing OD of the solver's answer with the current inputs: D + 2 rr + 2 wall for pins, 2 R_h + 2 wall for an integral
 * ring (R_h grows with e). null when there is no answer or it cannot be computed.
 */
export function solverHousingOD(res: SolverResult | null, eff: GearboxInputs): number | null {
  if (!res || res.minD == null || res.bestE == null) return null;
  try {
    const od = deriveGeometry(applySolverSolution(eff, res.minD, res.bestE)).housingOD;
    return Number.isFinite(od) ? od : null;
  } catch {
    return null;
  }
}

export function SolverPanel({ slot, eff, K1 }: { slot: Slot; eff: GearboxInputs; K1: number }) {
  const { applyGearboxChange, u, solverMemo, rememberSolver, state, arm } = useStore();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  // the last result of this slot lives in the store, so it survives collapsing the section or switching joints
  const memo = solverMemo[slot] ?? null;
  const res = memo?.res ?? null;
  const key = memo?.key ?? '';
  const job = useRef<CalcJob<SolverResult> | null>(null);

  useEffect(() => () => { job.current?.cancel(); }, []);
  // the button goes away once the answer is there: the keyboard focus then moves to the answer
  const box = useRef<HTMLDivElement>(null);
  const onRun = useFocusAnswer(running, box);

  const run = () => {
    onRun();
    job.current?.cancel();
    setRunning(true);
    setProgress(0);
    const k = solverKey(eff);
    const j = getCalcClient().solve(eff, {}, (p) => { if (job.current === j) setProgress(p.fraction); });
    job.current = j;
    void j.promise.then((r) => {
      if (job.current !== j) return;
      job.current = null;
      setRunning(false);
      if (r.cancelled) return;
      rememberSolver(slot, r, k);
    });
  };
  const cancel = () => {
    job.current?.cancel();
    job.current = null;
    setRunning(false);
  };

  const stale = res != null && key !== solverKey(eff);
  // the search is exact, so running it again on the same gearbox gives the same answer: no button for that
  const fresh = res != null && !stale;
  // a result for other inputs is shown greyed with a refresh hint, but it is not applied
  const canApply = !!res && !stale && res.valid && !res.noSolution && res.minD != null && res.bestE != null;
  const housing = useMemo(() => solverHousingOD(res, eff), [res, eff]);
  const jointName = slotLabel(state.arm, slot);

  if (waitsForArm(state, slot, arm)) {
    return <WaitForArm joint={slot}>The solver can look for a size once the torque on the joint is known.</WaitForArm>;
  }
  return (
    <div className="solver-panel" ref={box} role="group" aria-label="Minimum size" tabIndex={-1}>
      <p className="section-note">
        {u.text('Finds the smallest pin circle whose contact checks pass, changing only the pin circle (30 to 120 mm) and the eccentricity. To change everything at once, use the Design Advisor.')}
      </p>
      {(!fresh || running) && (
        <div className="run-row">
          {running ? (
            <Button variant="secondary" onClick={cancel}>Cancel</Button>
          ) : (
            <Button variant="primary" onClick={run}>{res ? 'Run again' : 'Find the smallest size'}</Button>
          )}
          {!res && !running && <span className="muted small">Takes under a second. Nothing changes until you apply it.</span>}
        </div>
      )}
      {running && <ProgressBar fraction={progress} label="Solver progress" />}
      {res && !res.valid && (
        <Notice kind="error" title="The solver could not run">
          {u.text(plainError(res.errors[0] ?? 'Check the values under Gearbox design.'))}
        </Notice>
      )}
      {res && res.valid && (
        <div className={`solver-out${stale ? ' is-stale' : ''}`}>
          {stale && <Notice kind="info" title="The gearbox changed since this run">Run it again before you apply it.</Notice>}
          {res.noSolution ? (
            <Notice kind="warning" title={`No pin circle up to ${u.fu('length', res.Dmax, { dp: 0 })} works`}>
              {res.floorD != null
                ? `The parts fit from ${u.fu('length', res.floorD, { dp: 0 })}, but the contact stress is too high at every size. `
                : 'The parts do not fit at any size with these pins and this bore. '}
              Try two discs, a thicker disc, a stronger disc material, larger pins, or lower loads.
            </Notice>
          ) : (
            <div className="solver-hero">
              <div>
                <div className="solver-big">{u.fu('length', res.minD, { dp: 0 })} pin circle</div>
                <div className="solver-sub">
                  With an eccentricity of {u.fu('length', res.bestE, { dp: 3 })} (K1 {fixed(res.bestK1, 3)}). The housing is {u.fu('length', housing, { dp: 1, trim: true })} across.
                  You have {u.fu('length', eff.D, { dp: 1, trim: true })} now.
                </div>
              </div>
              <div className="solver-side">
                <StatusChip kind={(res.bestScore ?? 2) <= 0.85 ? 'ok' : (res.bestScore ?? 2) <= 1 ? 'marginal' : 'fail'} size="sm">
                  Contact at {util(res.bestScore)} of its limit
                </StatusChip>
              </div>
            </div>
          )}
          {canApply && (
            <div className="solver-actions">
              <Button
                variant="primary"
                onClick={() => {
                  applyGearboxChange(slot, (g) => applySolverSolution(g, res.minD as number, res.bestE as number),
                    `${jointName}: the pin circle is now ${u.fu('length', res.minD, { dp: 0 })} and the eccentricity ${u.fu('length', res.bestE, { dp: 3 })}.`);
                  refocus(() => box.current);
                }}
              >
                Apply this size
              </Button>
              <span className="muted small">Changes the pin circle and the eccentricity only.</span>
            </div>
          )}
          <Heat res={res} curD={eff.D} curK1={K1} />
          <p className="muted small">
            Colours show the highest of the four contact stresses. Bending and the bearing are not part of this search, so look at Checks after applying it.
            {res.floorD != null && <> Below {u.fu('length', res.floorD, { dp: 0 })} the parts do not fit.</>}
          </p>
        </div>
      )}
    </div>
  );
}
