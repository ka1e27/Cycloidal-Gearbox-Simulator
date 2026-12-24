// What the entered motor means for a cycloidal joint (CLAUDE.md Addition 8), under the motor fields: recommended ratio vs
// the current one, the torque the motor delivers through each, the overload warning, and a one-click "use this ratio".
import { ADVISOR_ZP_RANGE, analyzeJointMotor, type GearboxInputs } from '../../calc';
import { InfoTip } from '../components/InfoTip';
import { OnceButton } from '../components/OnceButton';
import { Advanced, Button, DataTable, Notice, StatusChip } from '../components/primitives';
import { fixed, util } from '../format';
import { HELP } from '../help';
import { motorChip, rescaleEForZp } from '../motorUi';
import type { AdvisorLockState } from '../advisorLocks';
import { slotLabel, type Slot } from '../session';
import { modelFor, plainMotor } from '../workbench/status';
import { useStore } from '../store';
import { fixCostText } from '../components/FixChips';
import { useApplyFix, useRatioFix } from '../fixes';

/** The engine lists what falls short in sentences; the one about the speed starts like this. */
const isSpeedProblem = (p: string) => p.startsWith('Too slow');

export function MotorCard({ slot, eff }: { slot: Slot; eff: GearboxInputs }) {
  const { state, applyGearboxChange, openSection, runAdvisor, u } = useStore();
  const { fix: ratioFix, pending } = useRatioFix(slot);
  const applyFix = useApplyFix();
  const joint = state.arm.joints.find((j) => j.id === slot);
  if (!joint || joint.drive !== 'cycloidal') return null; // Custom has no joint, so no motor

  if (!joint.motor) return null; // the fields above ask for one

  const info = analyzeJointMotor(joint, { Treq: eff.Treq, Tdes: eff.Tdes }, eff.Zp);
  const rec = info?.recommendation ?? null;
  const check = info?.check ?? null;
  const chip = motorChip(info);
  const T = (x: number | null | undefined) => (x == null ? '—' : u.fu('torque', x, { fixed: true }));
  const curRatio = Number.isInteger(eff.Zp) && eff.Zp >= 2 ? eff.Zp - 1 : null;
  const recZp = rec?.Zp ?? null;
  const same = recZp != null && recZp === eff.Zp;
  const works = check?.status === 'ok' && !same; // another ratio than the recommended one, and right for this motor too
  const pins = eff.outerPin.construction === 'integral' ? 'ring teeth' : 'outer pins'; // a machined ring has no pins
  // K1 = e·Zp / Rp: the button rescales e so K1 stays where it is (D and everything else stay put)
  const resc = recZp != null ? rescaleEForZp(eff, recZp) : null;
  const eText = (x: number) => u.fu('length', x, { dp: 3 });
  const eChange = resc && !resc.unchanged ? `eccentricity from ${eText(eff.e)} to ${eText(resc.e)}, which keeps K1 at ${fixed(resc.k1After, 3)}` : null;

  const apply = () => {
    if (recZp == null) return;
    const r = rescaleEForZp(eff, recZp);
    applyGearboxChange(slot, (g) => ({ ...g, Zp: recZp, ...(r && !r.unchanged ? { e: r.e } : {}) }),
      `${slotLabel(state.arm, slot)}: the gear ratio is now ${recZp - 1}:1${curRatio != null ? ` instead of ${curRatio}:1` : ''}, with ${recZp} ${pins}${r && !r.unchanged ? ` and an eccentricity of ${eText(r.e)}` : ''}. The rest is unchanged.`);
  };

  // what the recommended ratio does to this gearbox: the same numbers its checks would show
  const next = recZp != null && !same ? modelFor({ ...eff, Zp: recZp, ...(resc && !resc.unchanged ? { e: resc.e } : {}) }).result : null;
  const overloads = next != null && !(next.valid && next.maxUtilization <= 1);
  // the fix engine goes past the recommended ratio when that gives the motor a margin
  const margin = ratioFix && ratioFix.toValue !== recZp && ratioFix.newMaxUtil <= 1 ? ratioFix : null;
  const redesign = overloads && !works; // the ratio has to change, and the recommended one is too much for this gearbox

  const designHere = () => {
    if (recZp == null) return;
    const lockZp = (l: AdvisorLockState): AdvisorLockState => ({ ...l, ratioMotor: false, on: { ...l.on, Zp: true }, values: { ...l.values, Zp: recZp } });
    openSection('advisor', slot);
    runAdvisor(slot, lockZp);
  };

  const rows = [] as { label: string; value: React.ReactNode; note?: string; explain?: string; flag?: 'ok' | 'marginal' | 'fail' | 'neutral' }[];
  if (rec && rec.ratioMin != null) {
    const min = `${fixed(rec.ratioMin, 1)}:1`, by = rec.minSetBy === 'continuous' ? 'continuous torque' : 'peak torque';
    const max = rec.ratioMax != null ? `${fixed(rec.ratioMax, 1)}:1` : null;
    rows.push({
      label: 'Ratio the motor needs',
      value: max == null ? `${min} or more` : rec.ratioMax! >= rec.ratioMin ? `${min} to ${max}` : `${min} or more, ${max} at most`,
      note: max == null ? `set by the ${by}` : `the least is set by the ${by}, the most by the speed`,
    });
  }
  if (rec && rec.outputPeak_Nm != null) {
    rows.push({
      label: `Torque at ${rec.ratio}:1${same ? '' : ' (recommended)'}`,
      value: `${T(rec.outputPeak_Nm)} peak`,
      note: [rec.marginPeak != null ? `${fixed(rec.marginPeak, 2)} × the design torque` : null, rec.outputCont_Nm != null ? `${T(rec.outputCont_Nm)} continuous${rec.marginCont != null ? `, ${fixed(rec.marginCont, 2)} × the working torque` : ''}` : null].filter(Boolean).join('; '),
    });
  }
  // at the recommended ratio the row above already says it
  if (check && check.ratio != null && (check.status === 'short' || (check.status === 'ok' && !same))) {
    // each problem is told in the row it belongs to: the torque here, the speed below
    const weak = check.peakOk === false || check.contOk === false;
    rows.push({
      label: `Torque at ${check.ratio}:1 (now)`,
      value: `${T(check.outputPeak_Nm)} peak`,
      flag: weak ? 'fail' : undefined,
      ...(weak
        ? { explain: check.problems.filter((p) => !isSpeedProblem(p)).join(' ') }
        : { note: check.peakUtil != null ? `the design torque is ${Math.round(check.peakUtil * 100)}% of it` : undefined }),
    });
  }
  const spd = rec?.outputSpeed_degps ?? null;
  if (rec && spd != null) {
    rows.push({ label: `Joint speed at ${rec.ratio}:1${same ? '' : ' (recommended)'}`, value: `${fixed(spd, 0)} deg/s`, note: `${fixed(rec.outputSpeed_rpm ?? 0, 1)} rpm, with the motor at full speed` });
  }
  if (check?.speedOk === false && check.outputSpeed_degps != null) {
    rows.push({
      label: `Joint speed at ${check.ratio}:1 (now)`, value: `${fixed(check.outputSpeed_degps, 0)} deg/s`,
      flag: 'fail', explain: check.problems.filter(isSpeedProblem).join(' '),
    });
  }

  return (
    <div className="motor-card">
      <div className="mr-head">
        <h4 className="subgroup-h">The ratio this joint needs</h4>
        <span title={u.text(chip.title)}><StatusChip kind={chip.kind}>{plainMotor(chip.word)}</StatusChip></span>
      </div>

      {rec && (rec.status === 'incomplete' || rec.status === 'invalid') && (
        <p className="section-note">{u.text(rec.reasons[0] ?? 'Enter the motor’s max torque above.')}</p>
      )}

      {rec && (rec.status === 'ok' || rec.status === 'warning') && (
        <div className="mr-compare">
          <div className="mr-cell">
            <div className="mr-label">Recommended <InfoTip help={HELP.recRatio} label="Recommended ratio" /></div>
            <div className="mr-big" data-testid="rec-ratio">{rec.ratio}:1</div>
            <div className="mr-sub">{rec.Zp} {pins}{rec.status === 'warning' ? ', see the notes below' : ''}</div>
          </div>
          <div className="mr-cell">
            <div className="mr-label">Your gearbox now</div>
            <div className={`mr-big${same || works ? ' is-same' : ''}`} data-testid="cur-ratio">{curRatio != null ? `${curRatio}:1` : '—'}</div>
            <div className="mr-sub">{eff.Zp} {pins}{same ? ', as recommended' : works ? ', works too' : ''}</div>
          </div>
        </div>
      )}

      {rec && recZp != null && !same && next && (
        <p className="mr-effect">
          {works && <>{curRatio}:1 works with this motor, so the ratio can stay. </>}
          {overloads
            ? next.valid
              ? <>This gearbox is too weak for {rec.ratio}:1: it would be at {util(next.maxUtilization)} of its limit. {works ? '' : margin ? `${margin.toValue! - 1}:1 works with it. ` : pending ? 'Looking for a ratio it carries… ' : 'A new design is the better way. '}</>
              : <>This gearbox cannot be made with {rec.ratio}:1 as it is{works ? '' : ', so it needs a new design'}. </>
            : works ? <>With {rec.ratio}:1 the joint gets {rec.ratio! < curRatio! ? 'faster' : 'slower'}, and the gearbox is at {util(next.maxUtilization)} of its limit. </>
              : <>The gearbox is then at {util(next.maxUtilization)} of its limit. </>}
          {(!overloads || (redesign && next.valid)) && <>Using {rec.ratio}:1 changes the {pins} to {recZp}{eChange ? ` and the ${eChange}` : ''}. The rest stays.</>}
        </p>
      )}
      {rec && recZp != null && (
        <div className="mr-actions">
          {!same && !overloads && <OnceButton variant={works ? 'secondary' : 'primary'} onClick={apply}>Use {rec.ratio}:1</OnceButton>}
          {/* with the recommended ratio the motor or the gearbox often works near its limit: this one leaves them room */}
          {margin && <OnceButton className="is-fix" variant={redesign ? 'primary' : 'secondary'} onClick={() => applyFix(slot, margin)} title={`${fixCostText(margin, u)} You can undo it.`}>Use {margin.toValue! - 1}:1{redesign ? '' : ' for more margin'}</OnceButton>}
          <Button variant={redesign && !margin && !pending ? 'primary' : 'secondary'} onClick={designHere} title={`Open the Design Advisor with the ratio locked to ${rec.ratio}:1 and run it`}>
            Design a gearbox at {rec.ratio}:1
          </Button>
          {redesign && next!.valid && <OnceButton variant="secondary" onClick={apply}>Use {rec.ratio}:1 anyway</OnceButton>}
        </div>
      )}
      {resc && resc.clamped && !same && (
        <p className="rm-note">
          K1 was {fixed(resc.k1Before, 2)}, outside the usual 0.40 to 0.85, so e is set for K1 {fixed(resc.k1After, 2)}. D is unchanged; run the Design Advisor to size the whole gearbox.
        </p>
      )}

      {rec && rec.status === 'infeasible' && rec.infeasibleBy === 'range' && (
        <Notice kind="warning" title={`This motor needs a ratio of ${fixed(rec.ratioMin, 1)}:1 here`}>
          <p>The Design Advisor goes up to {ADVISOR_ZP_RANGE.max - 1}:1. Use a stronger motor, or add a belt or gears before the gearbox.</p>
          {rec.wideZp != null && <p>One {rec.wideZp - 1}:1 stage with {rec.wideZp} {pins} would carry it too. The Design Advisor does not search that far, but you can type it under Gearbox design.</p>}
        </Notice>
      )}
      {rec && rec.status === 'infeasible' && rec.infeasibleBy !== 'range' && (
        <Notice kind="warning" title={rec.headline}>
          <ul className="plain-list">
            {rec.reasons.slice(-2).map((r) => <li key={r}>{u.text(r)}</li>)}
          </ul>
        </Notice>
      )}

      {rows.length > 0 && <DataTable columns={1} rows={rows.map((r) => ({ ...r, note: r.note && u.text(r.note), explain: r.explain && u.text(r.explain) }))} />}

      {check?.overload?.exceeds && (
        <Notice kind="warning" title={<>Motor can overload this gearbox <InfoTip help={HELP.motorOverload} label="Motor overload" /></>}>
          {u.text(check.overload.message)}
          <span> This does not change the gearbox checks.</span>
        </Notice>
      )}

      {rec && rec.reasons.length > 0 && (
        <div className="mr-why">
          <Advanced label="How this was worked out">
            <ul className="plain-list">
              {rec.reasons.map((r) => <li key={r}>{u.text(r)}</li>)}
            </ul>
            <p className="section-note">η and the ratio come from your motor entries; torques are the ones this gearbox is checked for ({u.fu('torque', eff.Treq, { fixed: true })} T_req, {u.fu('torque', eff.Tdes, { fixed: true })} T_des).</p>
          </Advanced>
        </div>
      )}
    </div>
  );
}
