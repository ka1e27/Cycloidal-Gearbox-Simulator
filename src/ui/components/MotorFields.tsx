// The motor (or servo) fields of a joint (CLAUDE.md Addition 8): typical motors to pick, torque and speed fields, the
// gearbox efficiency, and a servo's one-line result.
import { useMemo } from 'react';
import { analyzeJointMotor, validateMotor, type ArmJoint, type ArmJointLoad, type MotorSpec } from '../../calc';
import { HELP } from '../help';
import { MOTOR_NOTE, MOTOR_PRESETS, applyPreset, makeCustom, patchMotor, presetIdOf, setMotor, shortWord } from '../motorUi';
import { plainError } from '../plainError';
import { useStore } from '../store';
import { NumberField } from './NumberField';
import { Advanced, SelectField, StatusChip } from './primitives';

export function MotorFields({ joint: j, load, armOk }: { joint: ArmJoint; load: ArmJointLoad | undefined; armOk: boolean }) {
  const { updateArm, u } = useStore();
  const servo = j.drive === 'servo';
  const m = j.motor;
  const errors = useMemo(() => validateMotor(m).errors, [m]);
  const err = (prefix: string) => errors.find((e) => e.startsWith(prefix)) ?? null;
  const patch = (p: Partial<MotorSpec>) => updateArm((a) => patchMotor(a, j.id, p));

  const sel = presetIdOf(m);
  const onPick = (v: string) => {
    if (v === '') updateArm((a) => setMotor(a, j.id, undefined));
    else if (v === 'custom') updateArm((a) => makeCustom(a, j.id));
    else updateArm((a) => applyPreset(a, j.id, v));
  };

  return (
    <div className="motor-box" data-testid={`motor-${j.id}`}>
      {!m && (
        <p className="section-note">
          {servo
            ? 'Enter the servo’s torque to check that it can hold and move this joint.'
            : 'Enter your motor’s torque to see the gear ratio this joint needs.'}
        </p>
      )}
      <SelectField
        label={servo ? 'Servo' : 'Motor'}
        help={HELP.motorPreset}
        value={sel}
        onChange={onPick}
        note={sel && sel !== 'custom' ? MOTOR_NOTE : undefined}
        options={[
          { value: '', label: 'Not chosen yet' },
          ...MOTOR_PRESETS.map((p) => ({ value: p.id, label: `${p.label}, ${u.fu('torque', p.Tpeak_Nm, { trim: true })}, ${p.maxSpeed_rpm} rpm` })),
          { value: 'custom', label: 'Custom: type your own values' },
        ]}
      />
      <NumberField label={servo ? 'Servo peak torque' : 'Motor max torque'} symbol="T_peak" quantity="torque" value={m?.Tpeak_Nm ?? null} nullable
        onChange={(v) => patch({ Tpeak_Nm: v })} error={err('Motor peak torque')} help={servo ? HELP.servoPeak : HELP.motorPeak} step={0.05}
        placeholder="required" />
      <NumberField label={servo ? 'Servo rated torque' : 'Motor continuous torque'} symbol="T_cont" quantity="torque" value={m?.Tcont_Nm ?? null} nullable
        onChange={(v) => patch({ Tcont_Nm: v })} error={err('Motor continuous torque')} help={servo ? HELP.servoCont : HELP.motorCont} step={0.05}
        placeholder="optional" />
      <NumberField label={servo ? 'Servo max speed' : 'Motor max speed'} unit="rpm" value={m?.maxSpeed_rpm ?? null} nullable
        onChange={(v) => patch({ maxSpeed_rpm: v })} error={err('Motor max speed')} help={HELP.motorSpeed} step={50} placeholder="optional" />
      <NumberField label="Required joint speed" unit="deg/s" value={m?.requiredSpeed_degps ?? null} nullable
        onChange={(v) => patch({ requiredSpeed_degps: v })} error={err('Required joint speed')} help={HELP.motorReqSpeed} step={10} placeholder="optional" />
      {!servo && (
        <Advanced label="Gearbox efficiency" defaultOpen={!!m && m.efficiency !== 0.85}>
          <NumberField label="Gearbox efficiency" symbol="η" value={m ? m.efficiency : 0.85} disabled={!m}
            onChange={(v) => patch({ efficiency: v ?? 0.85 })} defaultValue={0.85} error={err('Gearbox efficiency')} help={HELP.motorEta} step={0.01}
            note={m ? undefined : 'Enter a motor torque first.'} />
        </Advanced>
      )}
      <MotorLine joint={j} load={load} armOk={armOk} />
    </div>
  );
}

/** One live line under a servo's fields: strong enough, too weak or slow, or what is missing. A gearbox joint has the ratio card. */
function MotorLine({ joint: j, load, armOk }: { joint: ArmJoint; load: ArmJointLoad | undefined; armOk: boolean }) {
  const { u } = useStore();
  // without the arm there is no torque to compare with: the section says so (WaitForArm)
  if (!j.motor || j.drive !== 'servo' || !armOk || !load) return null;
  const info = analyzeJointMotor(j, { Treq: load.Treq, Tdes: load.Tdes }, null);
  if (!info) return null;
  const c = info.check;
  if (c.status === 'incomplete') return <p className="motor-line muted small">Enter the servo’s peak torque to check it.</p>;
  if (c.status === 'invalid') return <p className="motor-line is-bad small">{u.text(plainError(c.errors[0] ?? 'The servo values need fixing.'))}</p>;
  return (
    <div className={`motor-line ${c.status === 'ok' ? 'is-ok' : 'is-bad'}`} role="status">
      <StatusChip kind={c.status === 'ok' ? 'ok' : 'fail'}>{c.status === 'ok' ? 'Servo OK' : `Servo ${shortWord(c)}`}</StatusChip>
      <p className="small">{u.text((c.status === 'ok' ? c.info : c.problems).join(' '))}</p>
    </div>
  );
}
