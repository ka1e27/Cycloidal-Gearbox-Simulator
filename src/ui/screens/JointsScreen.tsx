import { useDeferredValue, useMemo, type MouseEvent, type ReactNode } from 'react';
import { summarizeAllJoints, type JointMotorInfo, type JointSummaryRow, type ServoRow } from '../../calc';
import { Button, Notice, StatusChip, UtilBar } from '../components/primitives';
import { JointTag } from '../components/JointTag';
import { ArmProblem } from '../components/ArmProblem';
import { DASH, fixed, num, thickness, util } from '../format';
import { motorChip } from '../motorUi';
import { plainName, summaryLine, weakDriveLine } from '../plain';
import { jointArmError, plainError } from '../plainError';
import { waitsForArm } from '../session';
import { useStore } from '../store';
import { useToleranceVersion } from '../tolerance';
import { gearboxStatus, plainMotor, plainStatus } from '../workbench/status';
import { useJointStatuses } from '../workbench/useStatuses';

/** The ratio the motor needs, as a small line under the gearbox: "motor needs 24:1 (Zp 25)"; "only" when less would do. */
function motorRatio(zp: number, info: JointMotorInfo | null): { text: string; bad?: boolean } | null {
  const rec = info?.recommendation ?? null;
  if (!rec || rec.status === 'incomplete') return null;
  // a motor that is too slow at this ratio needs the lower one, so that is no "only"
  const less = rec.Zp != null && rec.Zp < zp && info?.check.status !== 'short';
  if (rec.Zp != null) return { text: rec.Zp === zp ? 'ratio matches the motor' : `motor needs ${less ? 'only ' : ''}${rec.Zp - 1}:1 (Zp ${rec.Zp})` };
  if (rec.infeasibleBy === 'range') return { text: `motor needs ${fixed(rec.ratioMin, 1)}:1 or more`, bad: true };
  return { text: rec.headline, bad: true };
}

/** A table cell: the main value on top, details in small lines below. `label` names it when the row is a card. */
function Cell({ label, main, children, className }: { label: string; main: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <td role="cell" data-label={label} className={className}>
      <span className="jt-main">{main}</span>
      {children}
    </td>
  );
}

function MotorLine({ info }: { info: JointMotorInfo | null }) {
  const { u } = useStore();
  if (!info) return null;
  const c = motorChip(info);
  return <span className="jt-sub jt-motor" title={u.text(c.title)}><StatusChip kind={c.kind}>{plainMotor(c.word)}</StatusChip></span>;
}

/** Every joint side by side (CLAUDE.md Addition 4), shown as the Summary stage. Clicking a row selects that joint. */
export function JointsSummary() {
  const { state, selectItem, openSection, patchWb, runAdvisor, u } = useStore();
  const statuses = useJointStatuses();
  const dep = useDeferredValue({ arm: state.arm, gb: state.gearboxes, use: state.useArmLoads });
  const tv = useToleranceVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sum = useMemo(() => summarizeAllJoints(dep.arm, dep.gb, { useArmLoads: dep.use }), [dep, tv]);
  // gearbox rows and servo rows together, in arm order
  const lines = useMemo(() => {
    const all: ({ kind: 'gear'; i: number; row: JointSummaryRow } | { kind: 'servo'; i: number; row: ServoRow })[] = [
      ...sum.rows.map((row) => ({ kind: 'gear' as const, i: row.index, row })),
      ...sum.servos.map((row) => ({ kind: 'servo' as const, i: row.index, row })),
    ];
    return all.sort((a, b) => a.i - b.i);
  }, [sum]);

  const open = (joint: string) => { selectItem(joint); patchWb({ mobile: 'details' }); };
  const design = (joint: string) => { openSection('advisor', joint); runAdvisor(joint); };
  /** Row click: select the joint unless the click was on a button inside the row */
  const rowClick = (joint: string) => (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, a, input')) return;
    selectItem(joint);
  };
  const cls = (joint: string, extra = '') => `is-clickable${state.wb.sel === joint ? ' is-selected' : ''}${extra}`;
  const T = (x: number) => u.fu('torque', x, { fixed: true });
  const armOk = sum.arm.valid;
  // with an error in the arm, a gearbox that takes its torques from it has no result (the engine's uses older torques)
  const waits = (r: JointSummaryRow) => waitsForArm({ useArmLoads: dep.use }, r.joint, sum.arm);
  const checked = sum.rows.filter((r) => !waits(r));
  const count = (v: JointSummaryRow['verdict']) => checked.filter((r) => r.verdict === v).length;
  const answer = summaryLine({
    pass: count('pass'), marginal: count('marginal'), fail: count('fail'), invalid: count('invalid'), waiting: sum.rows.length - checked.length,
  });
  // a gearbox can hold while its motor cannot drive it, so the answer names both
  const motors = (word: string) => checked.filter((r) => motorChip(r.motor).word === word).length;
  const servos = (word: string) => sum.servos.filter((r) => statuses[r.index]?.word === word).length;
  const headline = [
    answer,
    weakDriveLine(motors('TOO WEAK'), servos('SERVO TOO SMALL')),
    weakDriveLine(motors('TOO SLOW'), servos('SERVO TOO SLOW'), 'too slow'),
  ].filter(Boolean).join(' ');

  return (
    <div className="summary-view">
      <div className="summary-head">
        <h2 className="summary-title">All joints</h2>
        {headline && <p className="summary-line">{headline}</p>}
      </div>

      {!armOk && (
        <ArmProblem title="The arm cannot be computed yet" errors={sum.arm.errors}>
          Until then the joints that take their torque from the arm are not checked.
        </ArmProblem>
      )}
      {sum.rows.length === 0 && (
        <Notice kind="info" title="No joint has a gearbox">
          Every joint of this arm is a servo, so there is no gearbox to check. To add one, pick a joint, press Change and choose the cycloidal gearbox.
        </Notice>
      )}

      {/* the explicit roles keep it a table for screen readers when narrow screens lay the rows out as cards */}
      <table className="jtable" role="table">
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader" scope="col">Joint</th>
            <th role="columnheader" scope="col">Status<small>and weakest point</small></th>
            <th role="columnheader" scope="col">Torque<small>design, working</small></th>
            <th role="columnheader" scope="col">Gearbox<small>ratio and pin circle</small></th>
            <th role="columnheader" scope="col">Output bearing<small>load it must carry</small></th>
            <th role="columnheader" scope="col"><span className="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {lines.map((line) => {
            const joint = state.arm.joints[line.i];
            if (!joint) return null;
            const { row } = line;
            const name = (
              <th role="rowheader" scope="row">
                <JointTag joint={joint} index={line.i} showDrive={false}>
                  <button type="button" className="linkish strong" onClick={() => open(row.joint)} title="Open the details of this joint">J{line.i + 1}</button>
                </JointTag>
              </th>
            );
            if (line.kind === 'servo') {
              const st = statuses[line.i];
              return (
                <tr role="row" key={row.joint} className={cls(row.joint, ' is-servo')} onClick={rowClick(row.joint)}>
                  {name}
                  <Cell label="Status" main={<StatusChip kind={st?.kind ?? 'neutral'}>{plainStatus(st)}</StatusChip>} />
                  <Cell label="Design torque" main={armOk ? T(row.Tdes) : DASH}>
                    {armOk && <span className="jt-sub">{u.f('torque', row.Treq, { fixed: true })} working</span>}
                  </Cell>
                  <td role="cell" colSpan={2} data-label="Servo" className="jt-servo">
                    <span className="jt-sub">
                      {armOk
                        ? `Servo, no gearbox to check. It needs ${T(row.Treq)} continuous and ${T(row.Tdes)} peak (${T(line.row.Tstatic)} to hold, ${T(line.row.Tdyn)} to speed up).`
                        : 'Servo, no gearbox to check.'}
                    </span>
                  </td>
                  <td role="cell" className="jt-act">
                    <Button size="sm" variant="secondary" onClick={() => openSection('motor', row.joint)} title="Enter or change the torque ratings of this servo">Ratings</Button>
                  </td>
                </tr>
              );
            }
            const { result: r, geometry: g } = line.row;
            const waiting = waits(line.row);
            const motor = waiting ? null : line.row.motor;
            const own = gearboxStatus(line.row.verdict, line.row.maxUtilization, null);
            // the joint list says the same: a value of its own is wrong, or it waits for the arm
            const st = (waiting || jointArmError(sum.arm.errors, line.i) ? statuses[line.i] : null) ?? own;
            const ratio = motorRatio(g.Zp, motor);
            return (
              <tr role="row" key={row.joint} className={cls(row.joint)} onClick={rowClick(row.joint)}>
                {name}
                <Cell label="Status" className="jt-status" main={<StatusChip kind={st.kind}>{plainStatus(st)}</StatusChip>}>
                  {!waiting && r.valid && <UtilBar value={line.row.maxUtilization} kind={own.kind} label={`Highest load ${util(line.row.maxUtilization)} of its limit`} />}
                  {!waiting && <span className="jt-sub">{r.valid && r.governing ? plainName(r.governing) : u.text(plainError(r.errors[0] ?? 'Some values need fixing.'))}</span>}
                  <MotorLine info={motor} />
                </Cell>
                <Cell label="Design torque" main={waiting ? DASH : T(row.Tdes)}>
                  {!waiting && <span className="jt-sub">{u.f('torque', row.Treq, { fixed: true })} working</span>}
                  {!waiting && !line.row.loadsFromArm && <span className="jt-sub" title="This joint does not follow the arm model (Loads section)">typed by hand</span>}
                </Cell>
                <Cell label="Gearbox" main={`${num(g.ratio, 0)}:1, ${u.fu('length', g.D, { dp: 1, trim: true })}`}>
                  <span className="jt-sub">{g.discs} disc{g.discs > 1 ? 's' : ''} × {thickness(u, g.L)}{r.valid && `, ${u.fu('mass', line.row.discMass_g, { dp: 0, fixed: true })}`}</span>
                  <span className="jt-sub">e {u.fu('length', g.e, { dp: 3 })}, K1 {Number.isFinite(g.K1) ? fixed(g.K1, 3) : DASH}</span>
                  {ratio && <span className={`jt-sub jt-ratio${ratio.bad ? ' is-bad' : ''}`}>{u.text(ratio.text)}</span>}
                </Cell>
                <Cell label="Output bearing" main={armOk
                  ? `${u.fu('force', line.row.verticalAxis ? line.row.bearingAxial_N : line.row.bearingRadial_N, { fixed: true })} ${line.row.verticalAxis ? 'axial' : 'radial'}`
                  : DASH}>
                  {armOk && <span className="jt-sub">{T(line.row.bearingTiltMoment_Nm)} tilting</span>}
                </Cell>
                <td role="cell" className="jt-act">
                  <Button size="sm" variant={own.kind === 'ok' || waiting ? 'secondary' : 'primary'} onClick={() => design(row.joint)}
                    title="Find the smallest gearbox that passes every check for this joint">Design</Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="summary-note">Click a joint to see its details. Design finds the smallest gearbox that passes every check. The disc mass counts all its discs.</p>
    </div>
  );
}
