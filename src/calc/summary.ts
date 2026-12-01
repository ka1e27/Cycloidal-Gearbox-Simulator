// All-joints summary (CLAUDE.md Addition 4, generalized by Addition 7): one row per cycloidal joint, plus a servo row
// for every direct-drive joint, for any arm of 1 to 8 joints.

import { computeArm, type ArmInputs, type ArmJoint, type ArmJointLoad, type ArmResult, type DriveType, type MotionType } from './arm';
import { checkGearbox } from './gearbox';
import { analyzeJointMotor, type JointMotorInfo } from './motor';
import { closestPresetId, presetInputs } from './presets';
import type { GearboxInputs, GearboxResult, ResolutionOptions, Verdict } from './types';

export interface JointSummaryRow {
  /** Stable joint id (ArmJoint.id): the key of its gearbox inputs */
  joint: string;
  /** Position in the arm, 0-based */
  index: number;
  name: string;
  motion: MotionType;
  /** True if T_req / T_des came from the arm model; false if the gearbox inputs' own torques were used */
  loadsFromArm: boolean;
  Treq: number;
  Tdes: number;
  /** Weight of everything outboard of the joint, N */
  outboardWeight_N: number;
  /** Output-bearing radial load, N */
  bearingRadial_N: number;
  /** Output-bearing axial (thrust) load, N (a yaw) */
  bearingAxial_N: number;
  /** Output-bearing tilting moment, N*m (see ArmJointLoad.bearingTiltMoment_Nm) */
  bearingTiltMoment_Nm: number;
  /** The joint axis is vertical in every pose (a base yaw, or a roll in the base column): its bearing load is axial */
  verticalAxis: boolean;
  /** A pitch whose axis an upstream roll or tilted yaw can turn vertical: its bearing has an axial load too */
  tiltedPitch: boolean;
  /** The inputs that were actually checked (torques applied) */
  inputs: GearboxInputs;
  result: GearboxResult;
  verdict: Verdict;
  /** Governing failure mode label, '' if invalid */
  governing: string;
  maxUtilization: number;
  /** Total disc mass, g */
  discMass_g: number;
  /** Short geometry read-out */
  geometry: { Zp: number; ratio: number; D: number; e: number; K1: number; L: number; discs: number };
  /** Motor recommendation and check (CLAUDE.md Addition 8); null when the joint has no motor data */
  motor: JointMotorInfo | null;
}

export interface ServoRow {
  joint: string;
  index: number;
  name: string;
  motion: MotionType;
  drive: DriveType;
  /** Static + dynamic torque the servo must deliver, N*m */
  Treq: number;
  /** SF x Treq (servo sizing margin), N*m */
  Tdes: number;
  Tstatic: number;
  Tdyn: number;
  outboardWeight_N: number;
  /** Servo torque check against the entered servo ratings; null when the joint has no motor data */
  motor: JointMotorInfo | null;
}

export interface AllJointsSummary {
  arm: ArmResult;
  /** One per cycloidal joint, in arm order */
  rows: JointSummaryRow[];
  /** One per servo joint, in arm order */
  servos: ServoRow[];
  /** Number of rows that fail / are marginal / pass, for a header read-out (gearbox rows only) */
  counts: { pass: number; marginal: number; fail: number; invalid: number };
}

export interface SummaryOptions {
  /** Per joint id: use the arm-model torques (default true for all). false = keep the gearbox inputs' own T_req / T_des */
  useArmLoads?: boolean | Record<string, boolean | undefined>;
  resolution?: ResolutionOptions;
}

function useArm(opt: SummaryOptions['useArmLoads'], id: string): boolean {
  if (opt === undefined) return true;
  if (typeof opt === 'boolean') return opt;
  return opt[id] ?? true;
}

/**
 * Table data for the All Joints tab. Never throws (a missing or broken arm, gearbox map or options give rows built from
 * the fallback joints of the invalid arm result). A cycloidal joint without stored inputs gets its closest preset.
 */
export function summarizeAllJoints(
  armInputs: ArmInputs,
  gearboxes: Record<string, GearboxInputs>,
  opts: SummaryOptions = {},
): AllJointsSummary {
  const arm = computeArm(armInputs);
  const counts = { pass: 0, marginal: 0, fail: 0, invalid: 0 };
  const rows: JointSummaryRow[] = [];
  const servos: ServoRow[] = [];
  const inputJoints: unknown[] = Array.isArray(armInputs?.joints) ? armInputs.joints : [];
  const gbs: Record<string, GearboxInputs> = gearboxes && typeof gearboxes === 'object' ? gearboxes : {};
  const useLoads = opts?.useArmLoads;
  /** The input joint behind a load (for its motor data), only when it really is that joint: an unusable joint list is
   *  replaced by default joints in the invalid arm result, and those must not pick up another joint's motor. */
  const inputJoint = (load: ArmJointLoad, idx: number): ArmJoint | null => {
    const j = inputJoints[idx] as ArmJoint | null | undefined;
    return j && typeof j === 'object' && j.id === load.joint ? j : null;
  };
  arm.joints.forEach((load: ArmJointLoad, idx) => {
    if (load.drive === 'servo') {
      servos.push({
        joint: load.joint, index: idx, name: load.name, motion: load.motion, drive: load.drive,
        Treq: load.Treq, Tdes: load.Tdes, Tstatic: load.TstaticModel, Tdyn: load.TdynModel,
        outboardWeight_N: load.outboardWeight_N,
        motor: analyzeJointMotor(inputJoint(load, idx), arm.valid ? { Treq: load.Treq, Tdes: load.Tdes } : { Treq: NaN, Tdes: NaN }, null),
      });
      return;
    }
    const fromArm = useArm(useLoads, load.joint) && arm.valid;
    const own = Object.prototype.hasOwnProperty.call(gbs, load.joint) ? gbs[load.joint] : undefined;
    const g = own ?? presetInputs(closestPresetId(arm.valid ? load.Treq : null));
    const inputs: GearboxInputs = fromArm ? { ...g, Treq: load.Treq, Tdes: load.Tdes } : g;
    const result = checkGearbox(inputs, opts?.resolution);
    counts[result.verdict]++;
    rows.push({
      joint: load.joint, index: idx, name: load.name, motion: load.motion,
      loadsFromArm: fromArm,
      Treq: inputs.Treq,
      Tdes: inputs.Tdes,
      outboardWeight_N: load.outboardWeight_N,
      bearingRadial_N: load.bearingRadial_N,
      bearingAxial_N: load.bearingAxial_N,
      bearingTiltMoment_Nm: load.bearingTiltMoment_Nm,
      verticalAxis: load.verticalAxis,
      tiltedPitch: load.tiltedPitch,
      inputs,
      result,
      verdict: result.verdict,
      governing: result.governing?.label ?? '',
      maxUtilization: result.maxUtilization,
      discMass_g: result.mass.total_g,
      geometry: {
        Zp: inputs.Zp, ratio: inputs.Zp - 1, D: inputs.D, e: inputs.e,
        K1: result.derived.K1, L: inputs.L, discs: inputs.discs,
      },
      motor: analyzeJointMotor(inputJoint(load, idx), { Treq: inputs.Treq, Tdes: inputs.Tdes }, inputs.Zp),
    });
  });
  return { arm, rows, servos, counts };
}
