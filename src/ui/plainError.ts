// What an input is refused for, in words. The engine names its inputs by symbol ("D must be > 0 mm"), which is what its
// tests and the docs use; the screen names them the way the form does ("The pin circle diameter must be more than 0").
// Pure text: numbers keep their metric unit, so the caller can still convert them (u.text).

/** The engine's name of an input, as the form calls it. */
const WORDS: Record<string, string> = {
  Zp: 'number of outer pins', Zw: 'number of inner pins', D: 'pin circle diameter', e: 'eccentricity', L: 'disc thickness',
  rr: 'outer pin radius', rw: 'inner pin radius', Db: 'centre bore', t_min: 'thinnest disc wall allowed',
  discs: 'number of discs', gap: 'axial gap', wall: 'housing wall', T_req: 'working torque', T_des: 'design torque',
  Kc: 'load concentration for strength', Kc_life: 'load concentration for life', 'Rw override': 'typed inner pin circle radius',
  'Required life': 'required bearing life', 'Disc share': 'disc share of torque',
  'Bearing C': 'bearing dynamic rating', 'Bearing C0': 'bearing static rating',
  'Bolt yield': 'bolt yield strength', 'Standoff OD': 'standoff outside diameter', 'Standoff yield': 'standoff yield strength',
  'T_des floor': 'minimum design torque', Payload: 'payload', 'Service factor': 'service factor',
  'Motor peak torque': 'peak torque', 'Motor continuous torque': 'continuous torque', 'Motor max speed': 'max speed',
  // your own values in the advisor
  'disc count': 'number of discs', 'housing OD limit': 'housing outside diameter', 'outer pin OD': 'outer pin outside diameter',
  'inner pin OD': 'inner pin outside diameter', 'bearing OD': 'bearing outside diameter', 'bearing ID': 'bearing bore',
  'bearing C': 'bearing dynamic rating', 'bearing C0': 'bearing static rating',
};
/** Names with the joint number inside: "Bar length 2" is the link after J2. */
const JOINT_WORDS: [RegExp, string][] = [
  [/^Joint mass (\d+)$/, 'mass of J$1'],
  [/^Bar mass (\d+)$/, 'link mass of J$1'],
  [/^Bar length (\d+)$/, 'link length of J$1'],
  [/^Angular acceleration (\d+)$/, 'acceleration of J$1'],
  [/^Link offset J(\d+)$/, 'link offset of J$1'],
  [/^Manual T_req for J(\d+)$/, 'typed working torque of J$1'],
  [/^Manual T_des for J(\d+)$/, 'typed design torque of J$1'],
];
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "D" → "The pin circle diameter", "Disc material: E" → "Young’s modulus of the disc material". */
function subject(name: string): string {
  const own = /^Locked (.+)$/.exec(name);
  if (own) return `Your own value for the ${WORDS[own[1]] ?? own[1]}`;
  const of = /^((?:Disc|Outer pin|Inner pin|Housing) material): (.+)$/.exec(name);
  if (of) {
    const what = of[2] === 'E' ? 'Young’s modulus' : of[2] === 'Poisson ratio' ? 'Poisson’s ratio' : `The ${of[2]}`;
    return `${what} of the ${lowerFirst(of[1])}`;
  }
  for (const [re, w] of JOINT_WORDS) if (re.test(name)) return `The ${name.replace(re, w)}`;
  return `The ${WORDS[name] ?? lowerFirst(name)}`;
}

/** What is wrong with it, without signs: "must be > 0 mm" → "must be more than 0". */
function predicate(p: string): string {
  return p
    .replace(/^is not a number$/, 'needs a number')
    .replace(/^must be >= 0(?: \S+)?$/, 'cannot be negative')
    .replace(/^must be > 0(?: \S+)?$/, 'must be more than 0')
    .replace(/^must be >= (.+)$/, 'must be at least $1')
    .replace(/^must be > (.+)$/, 'must be more than $1')
    .replace(/^must be an integer from /, 'must be a whole number from ')
    .replace(/^must be in \(-1, 0\.5\)$/, 'must be more than -1 and less than 0.5')
    .replace(/^must be in \(0, 1\]$/, 'must be more than 0 and at most 1')
    .replace(/\b\d{5,}\b/g, (n) => Number(n).toLocaleString('en-US'))
    .replace('N*m', 'N·m').replace('g/cm3', 'g/cm³').replace('rad/s^2', 'rad/s²');
}

/** Messages about how several values fit together: they name symbols inside the sentence, so each has its own wording. */
const WHOLE: [RegExp, string][] = [
  [/^K1 = e\*Zp\/Rp = (\S+) must be < 1 \(profile degenerates\): e must stay below (\S+ mm)$/,
    'The eccentricity is too large for this pin circle: the lobes would cross over themselves (K1 is $1 and must stay below 1). Keep it below $2, or use fewer outer pins or a larger pin circle.'],
  [/^Outer pin circle is too small: lobe root radius <= 0$/,
    'The pin circle is too small: the outer pins and the eccentricity leave nothing of the disc. Use a larger pin circle or smaller pins.'],
  [/^Inner pin circle radius Rw <= 0: geometry infeasible \(pins too large for this D\)$/,
    'There is no room for the inner pins inside the lobes. Use smaller inner pins, a thinner wall or a larger pin circle.'],
  [/^rr = \S+ mm is too large: neighbouring outer pins overlap by (\S+ mm) \((\d+) pins on a (\S+ mm) pin circle are (\S+ mm) apart centre to centre\)\. Use .*$/,
    'The outer pins overlap by $1: with $2 pins, a pin circle of $3 puts them $4 apart, centre to centre. Use smaller or fewer outer pins, or a larger pin circle.'],
  [/^Bolt shank diameter (\S+ mm) must be smaller than the bushing OD 2 rr = (\S+ mm) .*$/,
    'The bolt shank ($1) must be thinner than the bushing that turns on it ($2 outside).'],
  [/^Standoff OD (\S+ mm) does not fit its hole in the disc \(dh = 2 rw \+ 2 e = (\S+ mm)\)\. .*$/,
    'The standoff ($1) does not fit its hole in the disc ($2). The standoff is the inner pin, so set the inner pin radius to half its outside diameter.'],
  [/^Standoff OD (\S+ mm) differs from the inner pin diameter 2 rw = (\S+ mm): .*$/,
    'The standoff ($1) is not the size of the inner pin ($2): the hole contact uses the pin and the bending uses the standoff. Set the inner pin radius to half the standoff’s outside diameter.'],
  [/^(?:Locked standoff|Standoff) bore must be smaller than its OD$/, 'The standoff bore must be smaller than its outside diameter.'],
  [/^Locked bearing ID must be smaller than its OD$/, 'The bearing bore must be smaller than its outside diameter.'],
  [/^Locked (outer pin|inner pin|bearing) is not in the catalog$/, 'Your own $1 is not in the catalog. Pick another size.'],
  [/^Tooth radius rr must be larger than e \+ root clearance \/ 2 \((\S+ mm)\), or .*$/,
    'The tooth radius must be larger than $1 (the eccentricity plus half the root clearance), or the teeth would not reach the housing wall.'],
  [/^Tool radius (\S+ mm) is too large to cut the root between two teeth \(largest that fits the gap: (\S+ mm)\)$/,
    'The tool radius ($1) is too large to cut between two teeth. The largest that fits is $2.'],
  [/^Disc share must be 1 with one disc: .*$/, 'The disc share of torque must be 1 with one disc, which carries all of it. Leave the field empty to set it automatically.'],
  [/^Disc share must be at least 0\.5 with two discs: .*$/, 'The disc share of torque must be at least 0.5 with two discs, which carry all of it together.'],
  [/^Motor continuous torque cannot be above the peak torque$/, 'The continuous torque cannot be above the peak torque.'],
  [/^T_des is below T_req\.$/, 'The design torque is below the working torque.'],
  [/^Kc below 1 assumes better than perfect load sharing\.$/, 'A load concentration below 1 assumes better than perfect load sharing.'],
  [/^rr = \S+ mm is not a catalog shoulder bolt \(shoulder (\S+ mm)\): pick a size so (.*)$/,
    'No catalog shoulder bolt has a $1 shoulder. Pick a listed size, so $2'],
  [/^rr = \S+ mm is not a catalog round standoff \(OD (\S+ mm)\): bending assumes a bore of half the OD\. Pick a size so (.*)$/,
    'No catalog standoff is $1 across, so the bending check assumes a bore of half that. Pick a listed size, so $2'],
];

const SIMPLE = /^(.+?) (is not a number|must be .+|cannot be .+)$/;
/** One value is impossible by itself (its own field says so), not a mismatch between several. */
export const isOneValue = (msg: string): boolean => !WHOLE.some(([re]) => re.test(msg)) && SIMPLE.test(msg);
/** Where a value is set, when the message is shown somewhere else ("Tolerances & backlash: …"). */
const PLACE = /^(Tolerances & backlash): (.+)$/;

/** An engine message as one or more full sentences that name the field: "The pin circle diameter must be more than 0." */
export function plainError(msg: string): string {
  const place = PLACE.exec(msg);
  if (place) return plainError(place[2]).replace(/\.$/, `, under ${place[1]}.`);
  for (const [re, to] of WHOLE) if (re.test(msg)) return msg.replace(re, to);
  const m = SIMPLE.exec(msg);
  const s = m ? `${subject(m[1])} ${predicate(m[2])}` : upperFirst(msg);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

/** The same right under its own field, where the name would only repeat the label: "Must be more than 0". */
export function fieldError(msg: string): string {
  if (PLACE.test(msg) || WHOLE.some(([re]) => re.test(msg))) return plainError(msg);
  const m = SIMPLE.exec(msg);
  if (!m) return msg;
  return m[2] === 'is not a number' ? 'Enter a number' : upperFirst(predicate(m[2]));
}

/** The joint a message of the arm model is about (its place in the list), or null when it is about the whole arm. */
export function armErrorJoint(msg: string): number | null {
  const name = SIMPLE.exec(msg)?.[1] ?? '';
  for (const [re] of JOINT_WORDS) {
    const m = re.exec(name);
    if (m) return Number(m[1]) - 1;
  }
  const j = /^Joint (\d+) /.exec(msg);
  return j ? Number(j[1]) - 1 : null;
}

/** The first arm error about this joint (its mass, link, acceleration or typed torques), or null. */
export const jointArmError = (errors: string[], index: number): string | null => errors.find((m) => armErrorJoint(m) === index) ?? null;
