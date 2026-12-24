// Arm & Loads content for the workbench (CLAUDE.md Additions 1, 7 and 10): the Arm item's settings and torque table,
// the "Joint & link" fields of one joint, adding joints, and a servo joint's requirement. These used to make up the
// 01 Arm & Loads page; they now live in the inspector.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  DRIVE_LABEL, JOINT_PRESET_SPECS, MAX_JOINTS, MOTION_LABEL, analyzeJointMotor, defaultArmInputs, jointLabel, validateArmInputs,
  type ArmInputs, type ArmJoint, type ArmResult, type DriveType, type MotionType,
} from '../../calc';
import { Advanced, Button, DataTable, FieldRow, Notice, Segmented, StatusChip } from '../components/primitives';
import { JointTag } from '../components/JointTag';
import { InfoTip } from '../components/InfoTip';
import { ArmProblem, WaitForArm } from '../components/ArmProblem';
import { NumberField } from '../components/NumberField';
import { refocus, refocusSection } from '../components/refocus';
import { HELP } from '../help';
import { DASH, fixed } from '../format';
import { recommendedText, shortWord } from '../motorUi';
import { plainError } from '../plainError';
import { addJoint, patchJoint, setMotion } from '../armEdit';
import { MotionIcon } from '../viz/armSymbols';
import { JointSlider } from '../viz/JointSlider';
import { useStore } from '../store';
import { effectiveInputs, loadsFromArm, presetIdFor, slotLabel } from '../session';
import { usePoseLiveOptional } from '../workbench/poseLive';

const D = defaultArmInputs();

export const MOTION_OPTIONS = (['yaw', 'pitch', 'roll'] as MotionType[]).map((m) => ({
  value: m,
  label: <span className="seg-icon"><MotionIcon motion={m} size={20} /><span>{MOTION_LABEL[m]}</span></span>,
  title: { yaw: 'Turns about a vertical axis (the base)', pitch: 'Bends about an axis perpendicular to the link', roll: 'Turns about the link axis' }[m],
}));
export const DRIVE_OPTIONS = (['cycloidal', 'servo'] as DriveType[]).map((d) => ({
  value: d, label: DRIVE_LABEL[d], title: d === 'cycloidal' ? 'Gets a gearbox check, an advisor run and a Summary row' : 'Direct-drive servo: only the required torque is reported',
}));

/** Errors of the arm inputs, looked up by message prefix. */
function useArmErrors(a: ArmInputs) {
  const errors = useMemo(() => validateArmInputs(a), [a]);
  const err = (prefix: string) => errors.errors.find((e) => e.startsWith(prefix)) ?? null;
  return { errors, err };
}

// ---------------------------------------------------------------------------
// Adding a joint (rail and Arm item)
// ---------------------------------------------------------------------------

/** What each joint type does, in words a newcomer knows. */
const MOTION_HINT: Record<MotionType, string> = {
  yaw: 'Turns around a vertical axis, like the base',
  pitch: 'Swings up and down, like a shoulder or elbow',
  roll: 'Twists along the link, like turning a wrist',
};

/**
 * Adds a joint at the tip of the arm. `compact` (the rail): one button that opens the three joint types with a line on
 * what each does; otherwise a type chooser next to the button. `onAdded` receives the new joint's id.
 */
export function AddJoint({ onAdded, compact }: { onAdded?: (id: string) => void; compact?: boolean }) {
  const { state, updateArm, notify } = useStore();
  const a = state.arm;
  const n = a.joints.length;
  const [newType, setNewType] = useState<MotionType>('pitch');
  const full = n >= MAX_JOINTS;
  const onAdd = (type: MotionType) => {
    const next = addJoint(a, type);
    if (next === a) return;
    const added = next.joints[next.joints.length - 1];
    updateArm(() => next);
    onAdded?.(added.id);
    // the store gives it a gearbox started from the closest preset; say so
    window.setTimeout(() => notify('info', `Added ${jointLabel(added, next.joints.length - 1)}. Its gearbox starts from the preset whose torque is closest (see Gearbox design), and you can change everything.`), 0);
  };
  const title = full ? `An arm has at most ${MAX_JOINTS} joints` : 'Add a joint at the tip of the arm';
  if (compact) return <AddJointMenu disabled={full} title={title} onAdd={onAdd} />;
  return (
    <div className="joint-add">
      <Segmented<MotionType> value={newType} onChange={setNewType} label="Type of the joint to add" size="sm" help={HELP.jointMotion} helpLabel="Joint type" options={MOTION_OPTIONS} />
      <Button variant="secondary" size="sm" disabled={full} onClick={() => onAdd(newType)} title={title}>+ Add joint</Button>
      {full && <p className="section-note">The arm is at the maximum of {MAX_JOINTS} joints.</p>}
    </div>
  );
}

function AddJointMenu({ disabled, title, onAdd }: { disabled: boolean; title: string; onAdd: (t: MotionType) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    window.setTimeout(() => items.current[1]?.focus(), 0); // pitch is by far the most common
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);
  const onKey = (e: KeyboardEvent) => {
    const list = items.current.filter((x): x is HTMLButtonElement => !!x);
    const k = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); list[(k + 1) % list.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(k - 1 + list.length) % list.length]?.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); trigger.current?.focus(); }
    else if (e.key === 'Tab') setOpen(false);
  };
  return (
    <div className="joint-add is-compact" ref={wrap}>
      <button ref={trigger} type="button" className="btn btn-secondary btn-sm" disabled={disabled} aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? id : undefined} title={title} onClick={() => setOpen((o) => !o)}>
        + Add joint
      </button>
      {open && (
        <div id={id} className="popover menu joint-add-menu" role="menu" aria-label="Type of joint to add" onKeyDown={onKey}>
          {(['yaw', 'pitch', 'roll'] as const).map((t, i) => (
            <button key={t} ref={(el) => { items.current[i] = el; }} role="menuitem" type="button" className="menu-item joint-add-item"
              onClick={() => { setOpen(false); onAdd(t); }}>
              <MotionIcon motion={t} size={22} />
              <span><strong>{MOTION_LABEL[t]}</strong><small>{MOTION_HINT[t]}</small></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Arm item: settings and totals
// ---------------------------------------------------------------------------

export function ArmSettings() {
  const { state, arm, updateArm, undoable, u } = useStore();
  const a = state.arm;
  const { errors, err } = useArmErrors(a);
  const dirty = JSON.stringify(a) !== JSON.stringify(D);
  const n = a.joints.length;
  const firstPitch = a.joints.findIndex((j) => j.motion === 'pitch');
  return (
    <div className="arm-settings">
      <p className="section-note">Masses and lengths you have not changed are placeholders until you have your own from CAD or a scale. Pick a joint to change them.</p>
      <NumberField label="Payload at tool tip" quantity="mass" value={a.payload_g}
        onChange={(v) => updateArm((x) => ({ ...x, payload_g: v ?? 0 }))} defaultValue={D.payload_g}
        error={err('Payload')} help={HELP.payload} step={10} />
      <NumberField label="Service factor" symbol="SF" value={a.SF} onChange={(v) => updateArm((x) => ({ ...x, SF: v ?? 0 }))}
        defaultValue={D.SF} error={err('Service factor')} warning={errors.warnings[0] ?? null} help={HELP.SF} step={0.1} />
      <NumberField label="Minimum design torque" quantity="torque" value={a.TdesFloor}
        onChange={(v) => updateArm((x) => ({ ...x, TdesFloor: v ?? 0 }))} defaultValue={D.TdesFloor}
        error={err('T_des floor')} help={HELP.TdesFloor} step={0.1} />
      <h4 className="subgroup-h">Totals <InfoTip help={HELP.jointCount} label="Joints of the arm" /></h4>
      <DataTable columns={1} rows={[
        { label: 'Joints', value: n, note: `${n} degree${n === 1 ? '' : 's'} of freedom` },
        { label: 'Total arm mass', value: arm.valid ? u.fu('mass', arm.totalMass_g, { dp: 1, trim: true }) : DASH, note: 'joints, links, tool and payload' },
        {
          label: 'Reach', value: arm.valid && firstPitch >= 0 ? u.fu('length', arm.reach_mm, { dp: 1, trim: true }) : DASH,
          note: firstPitch >= 0 ? `straight out from ${slotLabel(a, a.joints[firstPitch].id).split(' ')[0]} (the first pitch joint)` : 'no pitch joint, so no horizontal reach',
        },
      ]} />
      <h4 className="subgroup-h">Add a joint at the tip</h4>
      <AddJoint onAdded={undefined} />
      <div className="arm-settings-foot">
        <Button size="sm" variant="ghost" disabled={!dirty}
          onClick={(e) => { refocusSection(e.currentTarget); undoable('The arm is back to its default values.', () => updateArm(() => defaultArmInputs())); }}>Reset arm to defaults</Button>
      </div>
      {arm.valid && arm.notes.length > 0 && (
        <Notice kind="info" title="How these joints are modelled">
          <ul className="note-list">
            {arm.notes.map((t) => <li key={t}>{t}</li>)}
          </ul>
        </Notice>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One joint: "Joint & link" fields (the name, motion and drive sit in the inspector header)
// ---------------------------------------------------------------------------

export function JointLinkFields({ joint: j, index: i }: { joint: ArmJoint; index: number }) {
  const { state, arm, updateArm, u } = useStore();
  const a = state.arm;
  const { err } = useArmErrors(a);
  const last = i === a.joints.length - 1;
  const load = arm.joints[i];
  const armOk = arm.valid;
  // "modified" dots compare with the default of the same joint (by id); an added joint has none
  const dflt = D.joints.find((x) => x.id === j.id);
  const patch = (p: Partial<ArmJoint>) => updateArm((x) => patchJoint(x, j.id, p));
  // a gearbox joint and a servo joint have their own page: the focus moves to the same choice on the new one
  const setDrive = (d: DriveType) => {
    patch({ drive: d });
    refocus(() => document.querySelector<HTMLElement>(`[role="radiogroup"][aria-label="Drive of J${i + 1}"] [aria-checked="true"]`));
  };
  const offsetErr = err(`Link offset J${i + 1} `);
  const presetNote = j.drive === 'cycloidal' && !(['J1', 'J2', 'J3', 'J4'] as string[]).includes(j.id) && state.presetBase[j.id]
    ? `Gearbox started from the ${JOINT_PRESET_SPECS[presetIdFor(j.id, state.presetBase)].label} preset (closest torque).` : null;
  return (
    <div className="joint-fields">
      {presetNote && <p className="section-note">{presetNote}</p>}
      <FieldRow label="Joint type" help={HELP.jointMotion} stacked>
        <Segmented<MotionType> value={j.motion} onChange={(m) => updateArm((x) => setMotion(x, j.id, m))} label={`Motion type of J${i + 1}`} fullWidth options={MOTION_OPTIONS} />
      </FieldRow>
      <FieldRow label="Driven by" help={HELP.jointDrive} stacked>
        <Segmented<DriveType> value={j.drive} onChange={setDrive} label={`Drive of J${i + 1}`} fullWidth options={DRIVE_OPTIONS} />
      </FieldRow>
      <NumberField label="Joint mass" quantity="mass" value={j.mass_g} onChange={(v) => patch({ mass_g: v ?? 0 })}
        defaultValue={dflt?.mass_g} error={err(`Joint mass ${i + 1} `)} help={HELP.jointMass} step={10} />
      <NumberField label={last ? 'Tool length, joint to tip' : i === 0 && j.motion === 'yaw' ? 'Height to the next joint' : 'Link length to the next joint'} quantity="length" value={j.length_mm}
        onChange={(v) => patch({ length_mm: v ?? 0 })} defaultValue={dflt?.length_mm} error={err(`Bar length ${i + 1} `)}
        help={last ? HELP.toolLength : i === 0 && j.motion === 'yaw' ? HELP.baseColumnLength : HELP.barLength} step={5} />
      <NumberField label={last ? 'Tool mass' : i === 0 && j.motion === 'yaw' ? 'Turntable / bracket mass' : 'Link mass'} quantity="mass" value={j.linkMass_g}
        onChange={(v) => patch({ linkMass_g: v ?? 0 })} defaultValue={dflt?.linkMass_g} error={err(`Bar mass ${i + 1} `)}
        help={last ? HELP.toolMass : i === 0 && j.motion === 'yaw' ? HELP.baseColumnMass : HELP.barMass} step={5} />
      <NumberField label="Acceleration" symbol="α" unit="rad/s²" value={j.alpha} onChange={(v) => patch({ alpha: v ?? 0 })}
        defaultValue={dflt?.alpha} error={err(`Angular acceleration ${i + 1} `)} help={HELP.alpha} step={0.5} />
      <PoseAngle joint={j} index={i} />
      <Advanced label="Bearing offset and manual torques" defaultOpen={j.override.Treq != null || j.override.Tdes != null}
        badge={offsetErr ? <span className="fix-badge is-inside">check inside</span> : undefined}>
        <NumberField label="Link offset from the output bearing" quantity="length" value={j.linkOffset_mm}
          onChange={(v) => patch({ linkOffset_mm: v ?? 0 })} defaultValue={dflt?.linkOffset_mm} error={offsetErr} help={HELP.linkOffset} step={1}
          note={j.motion === 'roll' ? 'Not used by a roll joint: its tilt comes from the geometry.' : 'Along the joint axis. Only the bearing loads use it.'} />
        <p className="section-note">A torque you type here replaces the one worked out from the arm, everywhere. Leave it empty to use the arm.</p>
        <NumberField label="Working torque" symbol="T_req" quantity="torque" value={j.override.Treq} nullable
          placeholder={armOk && load ? u.f('torque', load.TreqModel, { fixed: true }) : 'model'}
          onChange={(v) => patch({ override: { ...j.override, Treq: v } })} defaultValue={null} error={err(`Manual T_req for J${i + 1}`)} help={HELP.ovTreq} step={0.1} />
        <NumberField label="Design torque" symbol="T_des" quantity="torque" value={j.override.Tdes} nullable placeholder="auto"
          onChange={(v) => patch({ override: { ...j.override, Tdes: v } })} defaultValue={null} error={err(`Manual T_des for J${i + 1}`)} help={HELP.ovTdes} step={0.1} />
      </Advanced>
    </div>
  );
}

/** The joint's angle in the 3D view and its limits (display only: the torques always use the worst case). */
function PoseAngle({ joint: j, index: i }: { joint: ArmJoint; index: number }) {
  const live = usePoseLiveOptional();
  const { updateArm } = useStore();
  const uid = useId().replace(/:/g, '');
  if (!live) return null;
  return (
    <div className="pose-angle">
      <h4 className="subgroup-h">Angle in the 3D view</h4>
      <JointSlider joint={j} index={i} uid={uid} angle={live.angles[i] ?? 0} atStop={live.stop?.i === i ? live.stop.side : null} label="Pose angle"
        onAngle={(d) => { live.setPlaying(false); live.setOne(i, d); }}
        onLimits={(lim) => updateArm((x) => patchJoint(x, j.id, { limits: lim }))} />
      <p className="section-note">Only moves the picture. The torques and checks always use the worst case, the arm straight out.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export function TorqueTable({ armInputs, arm, errors, onSelect }: { armInputs: ArmInputs; arm: ArmResult; errors: string[]; onSelect?: (id: string) => void }) {
  const { u, state } = useStore();
  const ok = arm.valid;
  // motor columns appear once any joint has motor data. A gearbox joint's motor is checked at the torques its gearbox is
  // checked with (the arm model's, or its typed ones when "Loads from arm model" is off: tagged "typed"), the same numbers as
  // the Gearbox page, the summary and the rail; a servo at the arm model's
  const anyMotor = armInputs.joints.some((j) => !!j.motor);
  const motorInfo = arm.joints.map((l, i) => {
    const j = armInputs.joints[i];
    if (!ok || !j?.motor) return null;
    if (j.drive !== 'cycloidal') return analyzeJointMotor(j, { Treq: l.Treq, Tdes: l.Tdes }, null);
    const eff = effectiveInputs(state, j.id, arm);
    return analyzeJointMotor(j, { Treq: eff.Treq, Tdes: eff.Tdes }, eff.Zp);
  });
  const typedLoads = arm.joints.map((_, i) => {
    const j = armInputs.joints[i];
    return ok && !!j?.motor && j.drive === 'cycloidal' && !loadsFromArm(state, j.id, arm);
  });
  const T = (x: number) => u.f('torque', x, { fixed: true });
  const F = (x: number) => u.f('force', x, { fixed: true });
  const nm = u.sym('torque');
  const nf = u.sym('force');
  const head = (i: number) => (
    <th scope="row">
      <JointTag joint={armInputs.joints[i] ?? arm.joints[i]} index={i}>
        {onSelect ? <button type="button" className="linkish strong" onClick={() => onSelect(arm.joints[i].joint)} title="Open this joint">J{i + 1}</button> : undefined}
      </JointTag>
    </th>
  );
  const geared = arm.joints.some((j) => j.drive !== 'servo');
  return (
    <div className="torque-table">
      {!ok && (
        <ArmProblem title="The torques cannot be computed yet" errors={errors} />
      )}
      <p className="section-note">The torque each joint must carry in the worst case, with the arm straight out.</p>
      <table className="ctable">
        <caption className="visually-hidden">Torque each joint must carry, {nm}</caption>
        <thead>
          <tr>
            <th scope="col">Joint</th>
            <th scope="col">To hold still<small>{nm}</small></th>
            <th scope="col">To speed up<small>{nm}</small></th>
            <th scope="col">Working<small>T_req, {nm}</small></th>
            <th scope="col">Design<small>T_des, {nm}</small></th>
          </tr>
        </thead>
        <tbody>
          {arm.joints.map((j, i) => (
            <tr key={j.joint}>
              {head(i)}
              <td>{ok ? T(j.TstaticModel) : DASH}</td>
              <td>{ok ? T(j.TdynModel) : DASH}</td>
              <td className="strong">{ok ? T(j.Treq) : DASH}{ok && j.treqOverridden && <small>typed</small>}</td>
              <td className="strong">{ok ? T(j.Tdes) : DASH}{ok && j.tdesOverridden && <small>typed</small>}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h4 className="subgroup-h">Motors</h4>
      {anyMotor ? (
        <table className="ctable">
          <caption className="visually-hidden">Recommended ratio and torque margin of each motor</caption>
          <thead>
            <tr>
              <th scope="col">Joint</th>
              <th scope="col">Recommended ratio <InfoTip help={HELP.recRatio} label="Recommended ratio" /></th>
              <th scope="col">Motor margin <InfoTip help={HELP.motorMargin} label="Motor margin" /></th>
            </tr>
          </thead>
          <tbody>
            {arm.joints.map((j, i) => (armInputs.joints[i]?.motor ? (
              <tr key={j.joint}>
                {head(i)}
                <MotorCells info={motorInfo[i]} servo={j.drive === 'servo'} typed={typedLoads[i]} />
              </tr>
            ) : null))}
          </tbody>
        </table>
      ) : (
        <p className="section-note">Give a joint a motor (under Motor & ratio) to see the gear ratio it needs and its torque margin here.</p>
      )}

      {geared && (
        <>
          <h4 className="subgroup-h">Loads on each output bearing</h4>
          <table className="ctable">
            <caption className="visually-hidden">Loads on the output bearing of each gearbox joint</caption>
            <thead>
              <tr>
                <th scope="col">Joint</th>
                <th scope="col">Radial<small>{nf}</small></th>
                <th scope="col">Axial<small>{nf}</small></th>
                <th scope="col">Tilting moment<small>{nm}</small></th>
              </tr>
            </thead>
            <tbody>
              {arm.joints.map((j, i) => (j.drive === 'servo' ? null : (
                <tr key={j.joint}>
                  {head(i)}
                  <td>{ok && !j.verticalAxis ? F(j.bearingRadial_N) : DASH}</td>
                  <td>{ok && (j.verticalAxis || j.tiltedYaw || j.tiltedPitch) ? F(j.bearingAxial_N) : DASH}</td>
                  <td>{ok ? T(j.bearingTiltMoment_Nm) : DASH}</td>
                </tr>
              )))}
            </tbody>
          </table>
          <p className="section-note">To size those bearings. These loads are not checked here.</p>
        </>
      )}
    </div>
  );
}

/**
 * The two motor cells of a torque-table row: recommended ratio and margin. `typed`: the joint's gearbox uses its typed
 * torques (Loads from arm model off), so these cells do too, not the T_req / T_des of this row.
 */
function MotorCells({ info, servo, typed = false }: { info: ReturnType<typeof analyzeJointMotor>; servo: boolean; typed?: boolean }) {
  const { u } = useStore();
  if (!info) return <><td>{DASH}<small>fix the arm first</small></td><td>{DASH}</td></>;
  if (servo) {
    const c = info.check;
    const margin = c.outputPeak_Nm != null && c.peakUtil ? 1 / c.peakUtil : null;
    return (
      <>
        <td>direct drive<small>no gearbox</small></td>
        <td className={c.status === 'short' ? 'flag-fail' : undefined}>
          {c.status === 'incomplete' || c.status === 'invalid' ? DASH : <>{margin != null ? `${fixed(margin, 2)}×` : DASH}<small>{c.status === 'ok' ? 'servo OK' : `servo ${shortWord(c)}`}</small></>}
        </td>
      </>
    );
  }
  const rec = info.recommendation;
  const rt = recommendedText(rec);
  const bad = !rec || rec.status === 'infeasible' || rec.status === 'invalid';
  return (
    <>
      <td className={bad ? 'flag-fail' : undefined}>
        <span className="strong">{rt.text}</span>
        {typed && <small title="This joint’s gearbox uses torques you typed (Loads from arm model is off), so the motor is checked at those, not at the ones in the table above.">for the torques you typed</small>}
        {rt.reason && <small>{u.text(rt.reason)}</small>}
      </td>
      <td>
        {rec && rec.marginPeak != null ? (
          <>
            {fixed(rec.marginPeak, 2)}×{rec.marginCont != null && <>, {fixed(rec.marginCont, 2)}×</>}
            <small>{rec.marginCont != null ? 'peak, continuous' : 'peak'}</small>
          </>
        ) : DASH}
      </td>
    </>
  );
}

/**
 * How one joint's torque adds up in the worst case, and the loads on its output bearing (the Loads section).
 * `typed`: the gearbox uses torques typed by the user, so this is only what the arm would ask for.
 */
export function JointArmLoads({ index: i, typed = false }: { index: number; typed?: boolean }) {
  const { state, arm, u } = useStore();
  const l = arm.joints[i];
  if (!arm.valid || !l) {
    return <WaitForArm joint={state.arm.joints[i]?.id ?? ''}>{typed ? 'What the arm would ask for shows' : 'The torques show'} here once the arm can be computed.</WaitForArm>;
  }
  const T = (x: number) => u.fu('torque', x, { fixed: true });
  const F = (x: number) => u.fu('force', x, { fixed: true });
  const servo = l.drive === 'servo';
  const { SF } = state.arm;
  const torque = [
    { label: 'To hold the arm still', value: T(l.TstaticModel), note: 'gravity' },
    { label: 'To speed it up', value: T(l.TdynModel), note: 'acceleration × inertia' },
    ...(l.treqOverridden ? [{ label: 'Together', value: T(l.TreqModel), note: 'not used: you typed the working torque' }] : []),
    {
      label: servo ? 'Continuous torque (T_req)' : 'Working torque (T_req)', value: T(l.Treq),
      note: l.treqOverridden ? 'typed by you under Joint & link' : undefined, main: true,
    },
    {
      label: servo ? 'Peak torque (T_des)' : 'Design torque (T_des)', value: T(l.Tdes), main: true,
      note: l.tdesOverridden ? 'typed by you under Joint & link'
        : Math.abs(l.Tdes - SF * l.Treq) <= 1e-9 * Math.max(1, l.Tdes) ? `${parseFloat(SF.toFixed(2))} × for safety` : 'the minimum set for the arm',
    },
  ];
  // a vertical axis (base yaw, or a roll with no pitch upstream) carries the weight as thrust; a yaw or pitch whose axis
  // an upstream joint can turn vertical gets both (worst case)
  const bearing = servo ? [] : [
    ...(!l.verticalAxis ? [{ label: 'Radial load', value: F(l.bearingRadial_N), note: 'the weight it carries' }] : []),
    ...(l.verticalAxis || l.tiltedYaw || l.tiltedPitch
      ? [{ label: 'Axial load', value: F(l.bearingAxial_N), note: l.verticalAxis ? 'the weight it carries' : 'the weight it carries, with its axis turned vertical' }] : []),
    { label: l.verticalAxis ? 'Overturning moment' : 'Tilting moment', value: T(l.bearingTiltMoment_Nm) },
  ];
  return (
    <>
      <h4 className="subgroup-h">{typed ? 'What the arm would ask for' : 'How it adds up'}, arm straight out</h4>
      <DataTable columns={1} rows={torque} />
      {bearing.length > 0 && (
        <>
          <h4 className="subgroup-h">On its output bearing</h4>
          <DataTable columns={1} rows={bearing} />
          <p className="section-note">To size that bearing. These loads are not checked here.</p>
        </>
      )}
    </>
  );
}

/** A servo joint's requirement: T_req / T_des, static + dynamic, and its entered ratings checked against them. */
export function ServoRequirement({ index: i }: { index: number }) {
  const { state, arm } = useStore();
  const j = arm.joints[i];
  const joint = state.arm.joints[i];
  if (!j) return null;
  return (
    <div className="servo-req">
      <p className="section-note">A direct-drive servo has no gearbox, so it must deliver these torques itself. Pick one rated for the continuous torque, with a stall torque above the peak.</p>
      <JointArmLoads index={i} />
      {arm.valid && <ServoCheck joint={joint} Treq={j.Treq} Tdes={j.Tdes} />}
    </div>
  );
}

/** Servo card: the entered servo ratings against T_req / T_des (pass / fail), or a hint to enter them. */
function ServoCheck({ joint, Treq, Tdes }: { joint: ArmJoint | undefined; Treq: number; Tdes: number }) {
  const { u } = useStore();
  const info = joint ? analyzeJointMotor(joint, { Treq, Tdes }, null) : null;
  if (!info) return <p className="muted small">Enter the servo’s torque under Servo ratings to check it here.</p>;
  const c = info.check;
  if (c.status === 'incomplete') return <p className="muted small">Enter the servo’s peak torque under Servo ratings to check it here.</p>;
  if (c.status === 'invalid') return <p className="small flag-fail">{u.text(plainError(c.errors[0] ?? 'The servo values need fixing.'))}</p>;
  return (
    <div className="servo-check" role="status">
      <StatusChip kind={c.status === 'ok' ? 'ok' : 'fail'}>{c.status === 'ok' ? 'Servo OK' : `Servo ${shortWord(c)}`}</StatusChip>
      <ul className="plain-list small">
        {(c.status === 'ok' ? c.info : [...c.problems, ...c.info]).map((t) => <li key={t}>{u.text(t)}</li>)}
      </ul>
    </div>
  );
}
