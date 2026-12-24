// Inspector section bodies and their one-line summaries (CLAUDE.md Addition 10). The light sections live in the main
// chunk; the heavy ones (Disc, Solver, Advisor, DXF) load on demand, with a skeleton while they load.
import { Component, lazy, type ComponentType, type ReactNode } from 'react';
import { MOTION_LABEL, analyzeJointMotor, validateMotor, withTolerance, type ArmJoint, type Fix } from '../../calc';
import { useApplyFix, useFixes } from '../fixes';
import { OldTorqueNote, WaitForArm } from '../components/ArmProblem';
import { MotorFields } from '../components/MotorFields';
import { util } from '../format';
import { armToggle, gearboxOf, ownGet, slotLabel, slotShort, waitsForArm, CUSTOM, type Session, type Slot } from '../session';
import { useStore, type AdvisorRun } from '../store';
import { shortWord } from '../motorUi';
import { jointArmError } from '../plainError';
import type { U } from '../units';
import { GearboxInputsPanel } from '../screens/GearboxInputsPanel';
import { CheckCards, IntegralCard, InvalidCard, KeyData, PolymerCard, VerdictBanner } from '../screens/GearboxResults';
import { MotorCard } from '../screens/MotorCard';
import { ArmSlopCard, ArmSlopSummary, TolerancePanel, ToleranceSummary } from '../screens/TolerancePanel';
import type { SlotModel } from '../screens/GearboxScreen';
import { ArmSettings, JointArmLoads, JointLinkFields, ServoRequirement, TorqueTable } from '../screens/ArmScreen';
import { gearboxStatus, plainStatus } from './status';
import { useOpenJoint } from './openJoint';
import type { SectionId } from './wbState';
import { solverKey } from './solverKey';

/** What a section body gets: the selection, its joint (if any), the gearbox slot (if any) and its live model. */
export interface SectionCtx {
  sel: string;
  joint: ArmJoint | null;
  /** Position of the joint in the arm (0-based), -1 for Custom / Arm */
  index: number;
  /** Gearbox slot: a cycloidal joint id or 'custom'; null for a servo joint and the Arm item */
  slot: Slot | null;
  sm: SlotModel | null;
}

export type SectionBodies = Record<SectionId, ComponentType<SectionCtx>>;

// ---------------------------------------------------------------------------
// Light bodies (main chunk)
// ---------------------------------------------------------------------------

function JointBody({ joint, index }: SectionCtx) {
  if (!joint) return null;
  return <JointLinkFields joint={joint} index={index} />;
}

function MotorBody({ joint, index, slot, sm }: SectionCtx) {
  const { state, arm } = useStore();
  if (!joint) return null;
  const waits = !arm.valid && (!slot || waitsForArm(state, slot, arm));
  return (
    <>
      <MotorFields joint={joint} load={arm.joints[index]} armOk={arm.valid} />
      {waits ? joint.motor && <WaitForArm joint={joint.id}>This shows whether it is strong enough once the torque on the joint is known.</WaitForArm>
        : slot && sm && <MotorCard slot={slot} eff={sm.eff} />}
    </>
  );
}

function LoadsBody({ joint, index, slot, sm }: SectionCtx) {
  const { state } = useStore();
  if (!joint) return null;
  if (joint.drive === 'servo' || !slot || !sm) return <ServoRequirement index={index} />;
  return (
    <>
      <GearboxInputsPanel slot={slot} eff={sm.eff} result={sm.model.result} part="loads" />
      <JointArmLoads index={index} typed={armToggle(state, slot) === false} />
    </>
  );
}

function DesignBody({ slot, sm }: SectionCtx) {
  if (!slot || !sm) return null;
  return <GearboxInputsPanel slot={slot} eff={sm.eff} result={sm.model.result} part="design" />;
}

function ChecksBody({ slot, sm }: SectionCtx) {
  const { state, arm } = useStore();
  const fx = useFixes(slot);
  const apply = useApplyFix();
  if (!sm) return null;
  if (slot && waitsForArm(state, slot, arm)) return <WaitForArm joint={slot}>The checks show here once the torque on the joint is known.</WaitForArm>;
  const r = sm.model.result;
  const view = { report: fx.report, pending: fx.pending, onApply: slot ? (f: Fix) => apply(slot, f) : undefined };
  return (
    <div className={`checks-body${sm.pending ? ' is-pending' : ''}`}>
      <VerdictBanner r={r} fixes={view} />
      {!r.valid ? <InvalidCard r={r} /> : (
        <>
          {r.polymerWarning && <PolymerCard />}
          {r.derived.integral && <IntegralCard slot={slot} />}
          {!r.derived.integral && sm.eff.outerPin.construction === 'shoulderBolt' && <IntegralCard slot={slot} kind="shoulder" />}
          {!r.derived.integral && sm.eff.outerPin.construction === 'standoff' && <IntegralCard slot={slot} kind="standoff" />}
          <CheckCards r={r} fixes={view} />
          <KeyData r={r} discs={sm.deferred.discs} />
        </>
      )}
    </div>
  );
}

function ToleranceBody({ slot, sm, index }: SectionCtx) {
  if (!slot || !sm) return null;
  return (
    <>
      <OldTorqueNote slot={slot} />
      <TolerancePanel slot={slot} eff={sm.eff} result={sm.model.result} index={index} />
    </>
  );
}

function ArmSlopBody() {
  return <ArmSlopCard />;
}

function ArmSettingsBody() {
  return <ArmSettings />;
}

function ArmTorquesBody() {
  const { state, arm } = useStore();
  return <TorqueTable armInputs={state.arm} arm={arm} errors={arm.errors} onSelect={useOpenJoint()} />;
}

// ---------------------------------------------------------------------------
// Heavy bodies (lazy)
// ---------------------------------------------------------------------------

const LazyDisc = lazy(() => import('./DiscViews').then((m) => ({
  default: function DiscBody({ slot, sm }: SectionCtx) {
    const { setStage, patchWb } = useStore();
    if (!slot || !sm) return null;
    return (
      <>
        <OldTorqueNote slot={slot} />
        <m.DiscPreview model={sm.model} onOpenStage={() => { setStage('disc'); patchWb({ mobile: 'view' }); }} />
      </>
    );
  },
})));
const LazySolver = lazy(() => import('../screens/SolverPanel').then((m) => ({
  default: function SolverBody({ slot, sm }: SectionCtx) {
    if (!slot || !sm) return null;
    return <m.SolverPanel slot={slot} eff={sm.eff} K1={sm.model.result.derived.K1} />;
  },
})));
const LazyAdvisor = lazy(() => import('../screens/AdvisorScreen').then((m) => ({
  default: function AdvisorBody({ slot }: SectionCtx) {
    if (!slot) return null;
    return <m.AdvisorPanel slot={slot} />;
  },
})));
const LazyDxf = lazy(() => import('../components/ExportDxfPanel').then((m) => ({
  default: function DxfBody({ slot, sm }: SectionCtx) {
    const { state, updateGearbox } = useStore();
    if (!slot || !sm) return null;
    return <m.ExportDxfPanel inputs={sm.deferred} label={slotShort(state.arm, slot)} model={sm.model}
      onTolerance={(p) => updateGearbox(slot, (g) => withTolerance(g, p))} />;
  },
})));

/** Section bodies as the app uses them (heavy ones lazy). Tests pass eager ones instead (see eager.tsx). */
export const LAZY_BODIES: SectionBodies = {
  joint: JointBody,
  motor: MotorBody,
  loads: LoadsBody,
  design: DesignBody,
  checks: ChecksBody,
  tolerance: ToleranceBody,
  disc: LazyDisc as unknown as ComponentType<SectionCtx>,
  solver: LazySolver as unknown as ComponentType<SectionCtx>,
  advisor: LazyAdvisor as unknown as ComponentType<SectionCtx>,
  dxf: LazyDxf as unknown as ComponentType<SectionCtx>,
  armSettings: ArmSettingsBody,
  armTorques: ArmTorquesBody,
  armSlop: ArmSlopBody,
};

export const LIGHT_BODIES = { JointBody, MotorBody, LoadsBody, DesignBody, ChecksBody, ToleranceBody, ArmSettingsBody, ArmTorquesBody, ArmSlopBody };

// ---------------------------------------------------------------------------
// One-line summaries shown on a collapsed section
// ---------------------------------------------------------------------------

export interface SummaryInput {
  state: Session;
  arm: ReturnType<typeof useStore>['arm'];
  u: U;
  advisorRun: AdvisorRun;
  solverMemo: ReturnType<typeof useStore>['solverMemo'];
  discDeg: number;
}

/** A summary that fails to render shows a dash; it never takes the inspector (or the workbench) down with it. */
class SummaryBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    // eslint-disable-next-line no-console
    console.error('Section summary failed', error);
  }

  render() {
    return this.state.failed ? '—' : this.props.children;
  }
}

/** The one-line summary of a closed section. Never throws: a summary that cannot be worked out reads as a dash. */
export function sectionSummary(id: SectionId, c: SectionCtx, x: SummaryInput): ReactNode {
  try {
    const out = summaryOf(id, c, x);
    // component summaries render later, inside the header button: give them their own boundary
    return out != null && typeof out === 'object' ? <SummaryBoundary>{out}</SummaryBoundary> : out;
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('Section summary failed', e);
    return '—';
  }
}

function summaryOf(id: SectionId, c: SectionCtx, x: SummaryInput): ReactNode {
  const { state, arm, u } = x;
  const j = c.joint;
  const T = (v: number) => u.fu('torque', v, { fixed: true });
  const waits = !arm.valid && !!j && (!c.slot || waitsForArm(state, c.slot, arm));
  switch (id) {
    case 'joint':
      if (!j) return null;
      if (jointArmError(arm.errors, c.index)) return 'A value needs fixing';
      return `${u.fu('mass', j.mass_g, { dp: 0, trim: true })}, ${u.fu('length', j.length_mm, { dp: 0, trim: true })} link`;
    case 'motor': {
      if (!j) return null;
      if (!j.motor) return j.drive === 'servo' ? 'Not entered yet' : 'No motor yet';
      const name = (j.motor.name ?? 'Custom').replace(/ \(typical\)$/, '');
      if (waits) return name;
      if (validateMotor(j.motor, j.drive).errors.length) return `${name}, a value needs fixing`;
      if (j.drive === 'servo') {
        const l = arm.joints[c.index];
        const info = l ? analyzeJointMotor(j, { Treq: l.Treq, Tdes: l.Tdes }, null) : null;
        const st = info?.check.status;
        return `${name}, ${st === 'ok' ? 'OK' : info && st === 'short' ? shortWord(info.check) : 'incomplete'}`;
      }
      const eff = c.sm?.eff;
      const info = eff ? analyzeJointMotor(j, { Treq: eff.Treq, Tdes: eff.Tdes }, eff.Zp) : null;
      const rec = info?.recommendation;
      const cur = eff && Number.isInteger(eff.Zp) ? `${eff.Zp - 1}:1` : '—';
      if (info?.check.status === 'ok') return `${name}, OK at ${cur}`;
      if (info?.check.status === 'short') return rec?.ratio != null ? `${name}, needs ${rec.ratio}:1 (now ${cur})` : `${name}, ${shortWord(info.check)}`;
      // the gearbox has a value to fix, so its ratio is not known
      if (info?.check.status === 'invalid') return `${name}, not checked yet`;
      return `${name}, incomplete`;
    }
    case 'loads': {
      if (!j) return null;
      if (waits) return 'Not known yet';
      if (c.sm) return `${T(c.sm.eff.Tdes)}${c.slot && armToggle(state, c.slot) ? '' : ', typed by you'}`;
      const l = arm.joints[c.index];
      return l ? T(l.Tdes) : '—';
    }
    case 'design': {
      if (!c.slot) return null;
      const g = gearboxOf(state, c.slot);
      return `${Number.isInteger(g.Zp) ? g.Zp - 1 : '—'}:1, ${u.fu('length', g.D, { dp: 1, trim: true })}, ${g.discs} disc${g.discs > 1 ? 's' : ''}`;
    }
    case 'checks': {
      const r = c.sm?.model.result;
      if (!r) return null;
      if (waits) return 'Not checked yet';
      return plainStatus(gearboxStatus(r.verdict, r.maxUtilization, null));
    }
    case 'tolerance':
      return c.slot ? <ToleranceSummary slot={c.slot} /> : null;
    case 'armSlop':
      return <ArmSlopSummary />;
    case 'disc': {
      const m = c.sm?.model;
      if (!m || !m.result.valid) return '—';
      const pins = m.pinsAt((x.discDeg * Math.PI) / 180);
      return `${pins ? pins.filter((p) => p.loaded).length : '—'} of ${pins?.length ?? '—'} pins loaded`;
    }
    case 'solver': {
      if (!c.slot || !c.sm) return null;
      const memo = ownGet(x.solverMemo, c.slot);
      if (!memo) return 'Not run yet';
      const r = memo.res;
      const stale = memo.key !== solverKey(c.sm.eff) ? ' (out of date)' : '';
      if (!r.valid) return 'Could not run';
      if (r.noSolution || r.minD == null) return `No size works${stale}`;
      return `${u.fu('length', r.minD, { dp: 0 })} pin circle${stale}`;
    }
    case 'advisor': {
      if (!c.slot) return null;
      const run = x.advisorRun;
      if (run.slot !== c.slot) return 'Not run yet';
      if (run.status === 'running') return `Searching, ${Math.round((run.progress?.fraction ?? 0) * 100)}%`;
      const res = run.result;
      if (!res) return 'Not run yet';
      if (!res.valid) return 'Could not run';
      const d = res.best ?? res.closest;
      if (!d) return 'No design found';
      return `${res.best ? 'Found' : 'Closest'}: ${u.fu('length', d.housingOD, { dp: 0 })} housing, ${util(d.maxUtilization)}`;
    }
    case 'dxf':
      return u.prefs.length === 'in' ? 'In inches' : 'In mm';
    case 'armSettings':
      return `${u.fu('mass', state.arm.payload_g, { dp: 0, trim: true })} payload`;
    case 'armTorques': {
      if (!arm.valid) return 'A value needs fixing';
      let k = -1;
      arm.joints.forEach((l, i) => { if (k < 0 || l.Tdes > arm.joints[k].Tdes) k = i; });
      return k >= 0 ? `Highest: J${k + 1}, ${T(arm.joints[k].Tdes)}` : '—';
    }
    default:
      return null;
  }
}

/** Header label of a selection: "J2 shoulder", "Custom gearbox", "Arm". */
export function selectionLabel(state: Session, sel: string): string {
  if (sel === 'arm') return 'Arm';
  if (sel === CUSTOM) return 'Custom gearbox';
  return slotLabel(state.arm, sel);
}

export const motionWord = (j: ArmJoint) => MOTION_LABEL[j.motion];
