// UI side of "how to fix": the TO FIX sentence, the count badges and the per-field view of a fix report.
import { describe, expect, it } from 'vitest';
import { checkGearbox, defaultGearboxInputs, presetInputs, suggestFixes } from '../../calc';
import { fixCountText, fixIntro, fixResultText, fixWord, fixesByField, fixKey, needsFixes, needsWork, oneFix } from '../fixes';
import { toFixText } from '../screens/GearboxResults';

const id = (s: string) => s;

describe('fix report in the UI', () => {
  it('TO FIX lists the real top fixes when one passes, the closest ones when none does, the generic advice while pending', () => {
    const inp = { ...presetInputs('J3'), D: 60, e: 1.0, Treq: 1.6, Tdes: 2.5 };
    const r = checkGearbox(inp);
    const rep = suggestFixes(inp);
    const t = toFixText(r, { report: rep, pending: false }, id);
    // whole instructions with the value now, not symbols; only the changes that are enough on their own, at most three
    expect(t).toBe('Any one of these is enough: make the pin circle 64 mm (now 60 mm); make the disc from Aluminum 7075-T6; '
      + 'or make the discs 9.525 mm thick (now 6.35 mm). The fields are marked in Gearbox design.');
    expect(rep.fixes[0].passesTarget).toBe(true);

    const spec = defaultGearboxInputs();
    const t2 = toFixText(checkGearbox(spec), { report: suggestFixes(spec), pending: false }, id);
    expect(t2).toMatch(/^No single change gets every check to 85%\. The ones that help most: make the discs 12\.7 mm thick \(now 6\.35 mm\), down to 96%;/);
    expect(t2).toMatch(/Design Advisor/);

    const t3 = toFixText(checkGearbox(spec), { report: null, pending: true }, id);
    expect(t3).toMatch(/Looking for the smallest single changes/);
  });

  it('count badges and the per-field view', () => {
    const rep = suggestFixes({ ...presetInputs('J3'), D: 60, e: 1.0, Treq: 1.6, Tdes: 2.5 });
    const pass = rep.fixes.filter((f) => f.passesTarget).length;
    expect(fixCountText(rep.fixes, rep)).toMatch(new RegExp(`^${pass} fixes`));
    expect(fixCountText([], rep)).toBeNull();
    // when no single change is enough, the badge says so instead of promising a fix
    const none = suggestFixes(defaultGearboxInputs());
    expect(none.fixes.some((f) => f.passesTarget)).toBe(false);
    expect(fixCountText(none.fixes, none)).toBe(`${none.fixes.length} partial fixes`);
    expect(fixCountText(none.fixes.slice(0, 1), none)).toBe('1 partial fix');
    const by = fixesByField(rep);
    expect(by.D?.toValue).toBe(64);
    expect(Object.keys(by).length).toBe(rep.fixes.length);
  });

  it('oneFix: the cheapest change that passes; for a motor that falls short also the ratio that just lets it work', () => {
    const inp = { ...presetInputs('J2'), Treq: 5.87, Tdes: 8.81 };
    const nema17 = { Tpeak_Nm: 0.45, efficiency: 0.85 };
    const short = suggestFixes(inp, { motor: nema17 }); // 17:1 gives 74% of the torque; 24:1 leaves the motor at 96%
    expect(short.fixes.some((f) => f.passesTarget)).toBe(false);
    expect(oneFix(short)).toMatchObject({ field: 'Zp', toValue: 25 });
    expect(oneFix(suggestFixes(inp))?.passesTarget).toBe(true);
    expect(oneFix(null)).toBeNull();
    // a motor no ratio helps
    expect(oneFix(suggestFixes(inp, { motor: { Tpeak_Nm: 0.05, efficiency: 0.85 } }))).toBeNull();
  });

  it('the marks at the fields say what each change is for: the ratio for a motor that falls short, the rest for the gearbox', () => {
    const inp = { ...presetInputs('J2'), Treq: 5.87, Tdes: 8.81 }; // the gearbox at 95%
    const rep = (Tpeak_Nm: number, at = inp) => suggestFixes(at, { motor: { Tpeak_Nm, efficiency: 0.85 } });
    const by = (r: ReturnType<typeof rep>, field: string) => r.fixes.find((f) => f.field === field)!;
    // both fall short of their target. The motor's 135% never shows at a field that cannot change it
    const weak = rep(0.45);
    expect(fixWord(by(weak, 'Zp'), weak)).toBe('fixes the motor');
    expect(fixWord(by(weak, 'D'), weak)).toBe('fixes the gearbox');
    expect(fixResultText(by(weak, 'D'))).toBe('passes');
    expect(fixWord(by(weak, 'rr'), weak)).toMatch(/^helps \(to 9\d%\)$/);
    expect(fixCountText(weak.fixes.filter((f) => f.field === 'Zp'), weak)).toBe('1 fix');
    expect(fixIntro(weak)).toBe('The gear ratio is marked for the motor, which falls short. Any one of the other marked fields is enough for the gearbox. Click a button to apply the change; you can undo it.');
    expect(toFixText(checkGearbox(inp), { report: weak, pending: false }, id)).toMatch(/^Any one of these is enough for the gearbox: make the disc from Aluminum 7075-T6; .*; or make the discs 9\.525 mm thick/);
    // no ratio is enough for this motor: the fields still help the gearbox
    const hopeless = rep(0.05);
    expect(by(hopeless, 'Zp')).toBeUndefined();
    expect(fixWord(by(hopeless, 'D'), hopeless)).toBe('fixes the gearbox');
    expect(fixIntro(hopeless)).toBe('Any one of the marked fields is enough for the gearbox. The motor falls short too: see Motor & ratio.');
    // the motor carries its torque: everything is about the gearbox, and another ratio only helps it
    const fine = rep(0.7);
    expect(fixWord(by(fine, 'D'), fine)).toBe('fixes it');
    expect(fixWord(by(fine, 'Zp'), fine)).toMatch(/^helps \(to 9\d%\)$/);
    expect(fixCountText(fine.fixes.filter((f) => f.field === 'Zp'), fine)).toBe('1 partial fix');
    expect(fixIntro(fine)).toBe('Any one of the marked fields can fix this gearbox. Click a button to apply the change; you can undo it.');
    // the gearbox is fine and only its motor falls short
    const J4 = presetInputs('J4');
    const onlyMotor = rep(0.05, J4);
    expect(onlyMotor.fixes.map((f) => f.field)).toEqual(['Zp']);
    expect(fixWord(onlyMotor.fixes[0], onlyMotor)).toBe('fixes it');
    expect(fixIntro(onlyMotor)).toBe('Another gear ratio is all this joint needs. Click a button to apply the change; you can undo it.');
  });

  it('a motor that carries its torque with little margin is nothing to fix, only a motor that falls short is', () => {
    const inp = presetInputs('J1'); // its gearbox is at 80%
    const motorAt = (util: number) => ({ Tpeak_Nm: inp.Tdes / (util * 0.85 * (inp.Zp - 1)), efficiency: 0.85 });
    const tight = suggestFixes(inp, { motor: motorAt(0.9) });
    expect(tight.fixes).toMatchObject([{ field: 'Zp', passesTarget: true }]); // Motor & ratio offers it for more margin
    expect(needsWork(tight)).toBe(false);
    expect(needsWork(suggestFixes(inp, { motor: motorAt(1.1) }))).toBe(true);
    // with a gearbox check above the target there is something to fix, whatever the motor
    expect(needsWork(suggestFixes(presetInputs('J2'), { motor: motorAt(0.5) }))).toBe(true);
  });

  it('needsFixes follows the 0.85 line (motor included) and the key changes with the inputs', () => {
    expect(needsFixes(presetInputs('J1'), null)).toBe(false);
    expect(needsFixes(defaultGearboxInputs(), null)).toBe(true);
    const inp = { ...presetInputs('J3'), Treq: 1, Tdes: 1.5 };
    expect(needsFixes(inp, null)).toBe(false);
    expect(needsFixes(inp, { Tpeak_Nm: 0.1, efficiency: 0.85 })).toBe(true);
    expect(fixKey(inp, null)).not.toBe(fixKey({ ...inp, D: 71 }, null));
  });
});
