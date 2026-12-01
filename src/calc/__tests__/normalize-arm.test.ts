import { describe, expect, it } from 'vitest';
import {
  computeArm, defaultArmInputs, isJointId, JOINT_ID_PATTERN, MAX_JOINT_ID_NUMBER, nextJointId, normalizeArmInputs,
} from '../index';

describe('normalizeArmInputs', () => {
  it('returns the defaults for garbage', () => {
    for (const bad of [null, undefined, 5, 'x', [], {}]) {
      expect(normalizeArmInputs(bad)).toEqual(defaultArmInputs());
    }
  });

  it('keeps valid numbers, replaces bad ones, survives a JSON round trip', () => {
    const a = defaultArmInputs();
    a.payload_g = 500;
    a.joints[2].alpha = 7;
    a.joints[1].override = { Treq: 6, Tdes: null };
    const back = normalizeArmInputs(JSON.parse(JSON.stringify(a)));
    expect(back).toEqual(a);
    const messy = normalizeArmInputs({
      jointMass_g: [1, 'x', null, 4], SF: 'abc', payload_g: 12, override: [{ Treq: 'z', Tdes: 2 }, 7],
    });
    expect(messy.joints.map((j) => j.mass_g)).toEqual([1, 700, 577, 4, 120]);
    expect(messy.SF).toBe(1.5);
    expect(messy.payload_g).toBe(12);
    expect(messy.joints[0].override).toEqual({ Treq: null, Tdes: 2 });
    expect(messy.joints[1].override).toEqual({ Treq: null, Tdes: null });
    expect(computeArm(messy).valid).toBe(true);
  });
});

describe('joint ids (only "J" + a number 1 to 999 is kept)', () => {
  it('replaces foreign ids with fresh unique ones and keeps the usable ones on their joints', () => {
    const bad = ['__proto__', 'constructor', 'toString', 'arm', 'custom', 'J0', 'J007', 'J1000', 'a"b', 'x\\y', ' J2', 5, null];
    const raw = JSON.parse(JSON.stringify({ joints: bad.slice(0, 7).map((id) => ({ id, motion: 'pitch' })) }));
    const n = normalizeArmInputs(raw);
    expect(n.joints).toHaveLength(7);
    for (const j of n.joints) expect(j.id).toMatch(JOINT_ID_PATTERN);
    expect(new Set(n.joints.map((j) => j.id)).size).toBe(7);
    const rest = normalizeArmInputs({ joints: bad.slice(7).map((id) => ({ id, motion: 'roll' })) });
    for (const j of rest.joints) expect(isJointId(j.id)).toBe(true);
    // a prototype key straight from JSON text
    const proto = normalizeArmInputs(JSON.parse('{"joints":[{"id":"__proto__","motion":"yaw"},{"id":"J2","motion":"pitch"}]}'));
    expect(proto.joints.map((j) => j.id)).toEqual(['J3', 'J2']); // J2 stays on its joint; a fresh id takes the number after the largest kept one
    expect(computeArm(n).valid).toBe(true);
  });

  it('a usable id stays on its joint even when an earlier joint needs a fresh one', () => {
    const n = normalizeArmInputs({ joints: [{ id: 'bad', motion: 'yaw' }, { id: 'J1', motion: 'pitch' }, { id: 'J1', motion: 'pitch' }] });
    expect(n.joints.map((j) => j.id)).toEqual(['J2', 'J1', 'J3']); // J1 keeps its gearbox; the repeat gets a fresh id
  });

  it('app-made ids survive a round trip; nextJointId never leaves the pattern (it reuses the smallest free number at J999)', () => {
    const d = defaultArmInputs();
    expect(normalizeArmInputs(JSON.parse(JSON.stringify(d))).joints.map((j) => j.id)).toEqual(['J1', 'J2', 'J3', 'J4', 'J5']);
    expect(nextJointId([{ id: 'J998' }])).toBe('J999');
    expect(nextJointId([{ id: 'J999' }])).toBe('J1');
    expect(nextJointId([{ id: 'J999' }, { id: 'J1' }, { id: 'J2' }])).toBe('J3');
    expect(nextJointId([{ id: 'J7' }])).toBe('J8');
    expect(isJointId(nextJointId([{ id: 'J5000' }]))).toBe(true);
    expect(MAX_JOINT_ID_NUMBER).toBe(999);
  });
});
