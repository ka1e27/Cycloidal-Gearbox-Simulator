import type { Check, CheckId, Fix, FixCheckId, GearboxResult } from '../calc';
import { util as fmtUtil } from './format';

/** Plain-language names and explanations of the failure modes. One name per check, used wherever a check is shown. */
export const PLAIN: Record<CheckId, { name: string; problem: string; fix: string }> = {
  ringContactStrength: {
    name: 'ring contact strength',
    problem: 'the ring presses on the disc lobes harder than the material can take at peak torque, so the lobes could dent or yield',
    fix: 'Increase the disc thickness or pin diameter, use a stronger disc material, or lower the design torque.',
  },
  ringContactLife: {
    name: 'ring contact fatigue',
    problem: 'the contact stress between the ring and the lobes is above the fatigue limit, so the lobes may pit or wear out early',
    fix: 'Increase the disc thickness or pin diameter, grow the gearbox, or use a stronger disc material.',
  },
  innerContactStrength: {
    name: 'inner pin contact strength',
    problem: 'the inner pins press on their holes in the disc harder than the material can take at peak torque',
    fix: 'Use larger or more inner pins, a thicker disc or a stronger material.',
  },
  innerContactLife: {
    name: 'inner pin contact fatigue',
    problem: 'the contact stress where the inner pins press on their holes is above the fatigue limit, so the holes may wear out early',
    fix: 'Use larger or more inner pins, a thicker disc or a stronger material.',
  },
  ligamentBore: {
    name: 'wall between inner holes and centre bore',
    problem: 'the wall between the inner holes and the centre bore is thinner than the minimum',
    fix: 'Use a smaller bearing, a smaller eccentricity or a larger pin circle.',
  },
  ligamentHoles: {
    name: 'wall between the inner holes',
    problem: 'the wall between neighbouring inner holes is thinner than the minimum',
    fix: 'Use fewer or smaller inner pins, or a smaller eccentricity.',
  },
  ligamentRoot: {
    name: 'wall between inner holes and lobes',
    problem: 'the inner holes come too close to the valleys between the lobes (Rw is set by hand)',
    fix: 'Reduce Rw, or clear it so the app places the inner pins automatically.',
  },
  cusp: {
    name: 'lobe shape (cusp or undercut)',
    problem: 'the disc profile pinches into a cusp, so the lobes cannot be cut cleanly and the pins would not roll correctly',
    fix: 'Reduce K1 (smaller eccentricity or fewer pins on this circle) or use smaller outer pins.',
  },
  boltBending: {
    name: 'outer pin bending',
    problem: 'the outer pins would bend more than the fatigue limit allows',
    fix: 'Use a larger bolt, a stiffer pin, or shorten the span (thinner disc, smaller gap).',
  },
  toothRoot: {
    name: 'ring tooth bending',
    problem: 'the machined ring teeth would bend or shear at their base under the peak ring force',
    fix: 'Use a larger tooth radius, a thicker disc or two discs, a larger pin circle, or a stronger housing material.',
  },
  toolFillet: {
    name: 'tool fillet clearance',
    problem: 'the fillet the end mill leaves where each tooth meets the housing wall reaches into the path of the disc',
    fix: 'Use a smaller end mill (see the largest tool radius that fits) or a larger root clearance.',
  },
  standoffBending: {
    name: 'inner pin bending',
    problem: 'the inner pins would bend more than the limit allows',
    fix: 'Use larger or more inner pins, or a stronger material, or bolt the pin ends to a tie ring.',
  },
  bearingStatic: {
    name: 'eccentric bearing load',
    problem: 'the peak load on the eccentric bearing is above its static rating C0',
    fix: 'Use a larger bearing, add a second disc, or lower the design torque.',
  },
  bearingLife: {
    name: 'eccentric bearing life',
    problem: 'the eccentric bearing would wear out before the required life',
    fix: 'Use a bigger bearing, add a second disc, lower the speed or lower the working torque.',
  },
};

export function plainName(c: Check): string {
  return PLAIN[c.id]?.name ?? c.label;
}
/** The name as a heading: "Ring contact fatigue". */
export function checkTitle(c: Check): string {
  const n = plainName(c);
  return n.charAt(0).toUpperCase() + n.slice(1);
}
/** The same name inside a sentence: "the wall between the inner holes", "ring contact fatigue". */
export function partName(c: Check): string {
  const n = plainName(c);
  return /^(wall|lobe|tool|eccentric)\b/.test(n) ? `the ${n}` : n;
}
/** The check that is the closest to its limit once a fix is applied, by id ('motor': the motor's own torque). */
export const checkNameOf = (id: FixCheckId | null, fallback: string): string =>
  (id === 'motor' ? 'the motor torque' : (id && PLAIN[id]?.name) || fallback.toLowerCase());
/** How close a check is to its limit: "at 95% of its limit", or "below its minimum (138%)" for a wall that is too thin. */
export function howClose(c: Check): string {
  const u = fmtUtil(c.utilization);
  return c.kind === 'min' && c.status === 'fail' ? `below its minimum (${u})` : `at ${u} of its limit`;
}

export function verdictHeadline(r: GearboxResult): { title: string; text: string } {
  const g = r.governing;
  if (!r.valid || !g) return { title: 'Check the inputs', text: 'The inputs cannot be computed yet.' };
  const p = PLAIN[g.id];
  const part = partName(g);
  if (r.verdict === 'pass') {
    return {
      title: 'OK',
      text: `Every check has margin to spare. The closest to its limit is ${part}, at ${fmtUtil(g.utilization)}.`,
    };
  }
  if (r.verdict === 'marginal') {
    return {
      title: 'Near limit',
      text: `It holds, but with little margin: ${part} is ${howClose(g)}.`,
    };
  }
  return {
    title: 'Fails',
    text: `The weakest point is ${part}, ${howClose(g)}: ${p.problem}.`,
  };
}

/** The answer of the Summary in one sentence: "All 4 gearboxes hold, but 2 are near their limit." */
export function summaryLine(c: { pass: number; marginal: number; fail: number; invalid: number; waiting?: number }): string {
  const waiting = c.waiting ?? 0;
  const n = c.pass + c.marginal + c.fail + c.invalid + waiting;
  // with every gearbox waiting for the arm, the notice about the arm says it all
  if (!n || waiting === n) return '';
  const one = n === 1;
  const all = one ? 'The gearbox' : n === 2 ? 'Both gearboxes' : `All ${n} gearboxes`;
  if (c.pass === n) return `${all} ${one ? 'is' : 'are'} strong enough.`;
  if (c.marginal === n) return `${all} ${one ? 'holds, but it is near its limit' : 'hold, but they are near their limit'}.`;
  if (c.fail === n) return `${all} ${one ? 'is' : 'are'} too weak.`;
  if (c.invalid === n) return `${all} cannot be checked yet: fix the inputs first.`;
  const near = c.marginal === 1 ? '1 is near its limit' : `${c.marginal} are near their limit`;
  if (!c.fail && !c.invalid && !waiting) return `${all} hold, but ${near}.`;
  const parts = [
    c.fail && `${c.fail} ${c.fail === 1 ? 'is' : 'are'} too weak`,
    c.marginal && near,
    c.invalid && `${c.invalid} cannot be checked yet`,
    waiting && `${waiting} ${waiting === 1 ? 'waits' : 'wait'} for the arm`,
  ].filter(Boolean);
  const last = parts.pop();
  return `Of ${n} gearboxes, ${parts.length ? `${parts.join(', ')} and ${last}` : last}.`;
}

/** What the Summary adds when a motor or servo cannot drive its joint: "One motor is too weak for its joint.", or ''. */
export function weakDriveLine(motors: number, servos: number, word: 'too weak' | 'too slow' = 'too weak'): string {
  const n = motors + servos;
  if (!n) return '';
  if (n === 1) return `One ${motors ? 'motor' : 'servo'} is ${word} for its joint.`;
  const part = (k: number, word: string) => (k ? `${k} ${word}${k === 1 ? '' : 's'}` : '');
  return `${[part(motors, 'motor'), part(servos, 'servo')].filter(Boolean).join(' and ')} are ${word} for their joints.`;
}

/** "24:1 (Zp 25)" → "24:1": in a sentence the ratio says it all, the pins follow from it. */
const bareRatio = (s: string) => s.replace(/^(\d+:1) \(Zp \d+\)$/, '$1');

/**
 * A fix as an instruction in plain words: "make the disc from Aluminum 7075-T6", "make the pin circle 92 mm (now 85 mm)".
 * Metric like the engine's texts; pass it through `u.text` to show it.
 */
export function fixPhrase(f: Fix): string {
  const now = f.from && f.from !== '—' ? ` (now ${bareRatio(f.from)})` : '';
  switch (f.field) {
    case 'D': return `make the pin circle ${f.to}${now}`;
    case 'e': return `set the eccentricity to ${f.to}${now}`;
    case 'L': return `make the discs ${f.to} thick${now}`;
    case 'discs': return 'use two discs instead of one';
    case 'Zw': return `use ${f.to} inner pins${now}`;
    case 'Zp': return `change the gear ratio to ${bareRatio(f.to)}${now}`;
    case 'discMaterial': return `make the disc from ${f.to}`;
    case 'outerPin.housingMaterial': return `make the housing from ${f.to}`;
    case 'outerPin.standoffMaterial': return `use outer standoffs of ${f.to.toLowerCase()}`;
    case 'tolerance':
      return f.label === 'Standoff location' ? 'locate the standoffs in milled pockets'
        : f.label === 'Outer pin holes' ? 'ream the outer pin holes to size'
          : `machine it to a tighter process: ${f.to}`;
    case 'rr':
      if (!f.label.startsWith('Tooth')) return `make the outer pins bigger: ${f.to}`;
      return `change the tooth radius to ${f.to}${now}`;
    case 'rw': return `make the inner pins bigger: ${f.to}`;
    // grades and choices: the label already names the part ("Bolt grade", "Eccentric bearing")
    default: return `change the ${f.label.toLowerCase()} to ${f.to}`;
  }
}

/** What a fix changed, once it is applied: "The disc is now Aluminum 7075-T6 instead of Aluminum 6061-T6". Metric, like fixPhrase. */
export function fixDone(f: Fix): string {
  const was = f.from && f.from !== '—' ? ` instead of ${bareRatio(f.from)}` : '';
  switch (f.field) {
    case 'D': return `The pin circle is now ${f.to}${was}`;
    case 'e': return `The eccentricity is now ${f.to}${was}`;
    case 'L': return `The discs are now ${f.to} thick${was}`;
    case 'discs': return 'There are now two discs instead of one';
    case 'Zw': return `There are now ${f.to} inner pins${was}`;
    case 'discMaterial': return `The disc is now ${f.to}${was}`;
    case 'outerPin.housingMaterial': return `The housing is now ${f.to}${was}`;
    case 'tolerance':
      return f.label === 'Standoff location' ? 'The standoffs now sit in milled pockets'
        : f.label === 'Outer pin holes' ? 'The outer pin holes are now reamed to size'
          : `The machining process is now ${f.to}${was}`;
    case 'rr': return f.label.startsWith('Tooth') ? `The tooth radius is now ${f.to}${was}` : `The outer pins are bigger now: ${f.to}${was}`;
    case 'rw': return `The inner pins are bigger now: ${f.to}${was}`;
    default: return `The ${f.label.toLowerCase()} is now ${bareRatio(f.to)}${was}`;
  }
}

/** The engine's notes on what else a fix changes ("housing OD 98 → 106 mm"), as clauses. Both numbers keep their unit. */
const COSTS: [RegExp, string][] = [
  [/^housing OD (\S+) → (\S+ mm)$/, 'the housing goes from $1 mm to $2 across'],
  [/^\+(\S+ g) disc mass$/, 'the disc mass goes up by $1'],
  [/^−(\S+ g) disc mass$/, 'the disc mass goes down by $1'],
  [/^K1 (\S+) → (\S+)$/, 'K1 goes from $1 to $2'],
  [/^disc stack (\S+) → (\S+ mm) wide$/, 'the disc stack goes from $1 mm to $2 wide'],
  [/^inner pin circle radius (\S+) → (\S+ mm)$/, 'the inner pin circle radius goes from $1 mm to $2'],
  [/^(?:D \S+ → \S+ mm, )?e (\S+) → (\S+ mm) to keep K1.*$/, 'the eccentricity goes from $1 mm to $2, which keeps the lobe shape (K1)'],
  [/^tolerance Kc (\S+) → (\S+) \(p95\)$/, 'the load concentration Kc goes from $1 to $2'],
  [/^polymer disc: .*$/, 'the polymer disc creeps and softens with heat'],
  [/^DXF: pockets of the standoff OD in both plates$/, 'the DXF gets pockets for the standoffs in both plates'],
  [/^DXF pin holes \+ (\S+ mm): ream them to size$/, 'the DXF pin holes are only $1 larger than the pins, so ream them to size'],
  [/^the motor’s recommended ratio; the joint gets (slower|faster)$/, 'the joint gets $1 (it is the ratio recommended for the motor)'],
  [/^the motor’s recommended (\S+) is harder on this gearbox; the joint gets (slower|faster)$/,
    'the joint gets $2 (the $1 recommended for the motor would be harder on this gearbox)'],
  [/^past the motor’s recommended (\S+) so the motor keeps (\S+) torque margin; the joint gets (slower|faster)$/,
    'the joint gets $3 (a little past the $1 recommended for the motor, which leaves $2 torque to spare)'],
];
/**
 * What else a fix changes, as one sentence: "The housing goes from 98 mm to 106 mm across and the disc mass goes up by 42 g."
 * Leaves out which check is the highest then (`now limited by …`): the text around it says that.
 */
export function fixCosts(f: Fix): string {
  const list = f.sideEffects.filter((x) => !x.startsWith('now limited by ')).map((x) => {
    const hit = COSTS.find(([re]) => re.test(x));
    return hit ? x.replace(hit[0], hit[1]) : x;
  });
  if (!list.length) return 'Nothing else changes.';
  const last = list.pop()!;
  const s = list.length ? `${list.join(', ')}${list.length > 1 ? ',' : ''} and ${last}` : last;
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}
