// Status of each joint for the rail dots and the inspector badge (CLAUDE.md Addition 10): the cycloidal gearbox verdict,
// or the servo check, or a motor warning when that is worse. Pure TypeScript; the gearbox models are cached by inputs so
// the rail, the inspector and the stage share one computation per design.
import {
  analyzeJointMotor, createGearboxModel, kcTag, type ArmJoint, type ArmResult, type GearboxInputs, type GearboxModel,
} from '../../calc';
import { util as utilPct } from '../format';
import { motorChip, shortWord } from '../motorUi';
import { plainName } from '../plain';
import { jointArmError } from '../plainError';
import { effectiveInputs, waitsForArm, type Session } from '../session';
import type { StatusKind } from '../components/primitives';

const CACHE_MAX = 24;
const cache = new Map<string, GearboxModel>();

/**
 * The gearbox model (full SPEC resolution) of a set of inputs, cached by value. With "use tolerance Kc" on, the key also
 * holds the cached tolerance factors, so a model is rebuilt when they arrive.
 */
export function modelFor(inputs: GearboxInputs): GearboxModel {
  const key = JSON.stringify(inputs) + kcTag(inputs);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit); // most recently used last
    return hit;
  }
  const m = createGearboxModel(inputs);
  cache.set(key, m);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  return m;
}

const RANK: Record<StatusKind, number> = { neutral: 0, ok: 1, marginal: 2, fail: 3 };

export interface JointStatus {
  kind: StatusKind;
  /** Short word: PASS, MARGINAL, FAIL, INVALID, SERVO OK, TOO WEAK, ... */
  word: string;
  /** Sentence for the tooltip and the aria label */
  text: string;
  /** Max utilization of the gearbox, when its verdict is the status shown */
  util?: number;
  /** The word comes from the motor check (worse than the gearbox verdict) */
  fromMotor?: boolean;
}

const nameOf = (joint: ArmJoint, index: number) => `J${index + 1}${joint.name.trim() ? ` ${joint.name.trim()}` : ''}`;

/**
 * What an input error of the arm means for one joint: the wrong value is its own, or it waits for torques that cannot be
 * computed. null when the arm is fine, and for a gearbox with torques of its own.
 */
export function armStatus(s: Pick<Session, 'useArmLoads'>, arm: ArmResult, joint: ArmJoint, index: number): JointStatus | null {
  if (arm.valid) return null;
  const name = nameOf(joint, index);
  if (jointArmError(arm.errors, index)) return { kind: 'fail', word: 'CHECK INPUT', text: `${name}: a value needs fixing` };
  if (joint.drive === 'servo' || waitsForArm(s, joint.id, arm)) return { kind: 'neutral', word: 'ARM INPUT', text: `${name}: not checked, because the arm has a value to fix first` };
  return null;
}

/** Status of one joint of the arm. */
export function jointStatus(s: Session, arm: ArmResult, joint: ArmJoint, index: number): JointStatus {
  const waiting = armStatus(s, arm, joint, index);
  if (waiting) return waiting;
  const name = nameOf(joint, index);
  const load = arm.joints[index];
  if (joint.drive === 'servo') {
    if (!load) return { kind: 'neutral', word: 'ARM INPUT', text: `${name}: servo, not checked yet` };
    const info = analyzeJointMotor(joint, { Treq: load.Treq, Tdes: load.Tdes }, null);
    if (!info) return { kind: 'neutral', word: 'NO SERVO DATA', text: `${name}: servo, no ratings entered (needs ${load.Tdes.toFixed(2)} N·m peak)` };
    const c = info.check;
    if (c.status === 'ok') return { kind: 'ok', word: 'SERVO OK', text: `${name}: servo OK` };
    if (c.status === 'short') {
      const short = shortWord(c);
      return { kind: 'fail', word: short === 'too slow' ? 'SERVO TOO SLOW' : 'SERVO TOO SMALL', text: `${name}: servo ${short}. ${c.problems[0] ?? ''}`.trim() };
    }
    if (c.status === 'invalid') return { kind: 'fail', word: 'CHECK INPUT', text: `${name}: servo values need fixing` };
    return { kind: 'neutral', word: 'INCOMPLETE', text: `${name}: servo, enter its peak torque` };
  }
  const eff = effectiveInputs(s, joint.id, arm);
  const r = modelFor(eff).result;
  const base = gearboxStatus(r.verdict, r.maxUtilization, r.governing ? plainName(r.governing) : null);
  let out: JointStatus = { ...base, text: `${name}: gearbox ${base.text}` };
  if (joint.motor) {
    const info = analyzeJointMotor(joint, { Treq: eff.Treq, Tdes: eff.Tdes }, eff.Zp);
    const chip = motorChip(info);
    if (RANK[chip.kind] > RANK[out.kind]) out = { kind: chip.kind, word: chip.word, text: `${out.text}. ${plainMotor(chip.word)}`, fromMotor: true };
    else if (chip.kind === 'fail' || chip.kind === 'marginal') out = { ...out, text: `${out.text}. ${plainMotor(chip.word)}` };
  }
  return out;
}

/** Status of a gearbox from its verdict. */
export function gearboxStatus(verdict: string, maxUtil: number, governing: string | null): JointStatus {
  if (verdict === 'invalid') return { kind: 'fail', word: 'INVALID', text: 'inputs cannot be computed' };
  const kind: StatusKind = verdict === 'pass' ? 'ok' : verdict === 'marginal' ? 'marginal' : 'fail';
  const word = kind === 'ok' ? 'PASS' : kind === 'marginal' ? 'MARGINAL' : 'FAIL';
  const plain = kind === 'ok' ? 'OK' : kind === 'marginal' ? 'near its limit' : 'over its limit';
  return { kind, word, text: `${plain}${governing ? `, ${governing}` : ''} at ${utilPct(maxUtil)}`, util: Number.isFinite(maxUtil) ? maxUtil : undefined };
}

/** The status in plain words, short enough for the joint list: "Near limit 95%", "OK 60%", "No ratings yet". */
export function plainStatus(st: JointStatus | undefined): string {
  if (!st) return 'Checking…';
  const p = st.util != null ? ` ${utilPct(st.util)}` : '';
  if (st.fromMotor) return plainMotor(st.word);
  switch (st.word) {
    case 'PASS': return `OK${p}`;
    case 'MARGINAL': return `Near limit${p}`;
    case 'FAIL': return `Over limit${p}`;
    case 'INVALID': return 'Check the inputs';
    case 'SERVO OK': return 'OK';
    case 'SERVO TOO SMALL': return 'Too weak';
    case 'SERVO TOO SLOW': return 'Too slow';
    case 'NO SERVO DATA': return 'No ratings yet';
    case 'INCOMPLETE': return 'Needs its torque';
    case 'CHECK INPUT': return 'Check its values';
    case 'ARM INPUT': return 'Not checked yet';
    default: return st.word.charAt(0) + st.word.slice(1).toLowerCase();
  }
}

/** The motor check in plain words, from the word of `motorChip`. */
export function plainMotor(word: string): string {
  switch (word) {
    case 'MOTOR OK': return 'Motor OK';
    case 'TOO WEAK': return 'Motor too weak';
    case 'TOO SLOW': return 'Motor too slow';
    case 'LIMIT CURRENT': return 'Limit the motor';
    case 'INCOMPLETE': return 'Motor torque missing';
    default: return 'Check the motor';
  }
}
