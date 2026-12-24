import { GREEN_LIMIT, POLYMER_WARNING_LINES, type Check, type Fix, type FixReport, type GearboxResult, type InnerPinSupport } from '../../calc';
import { FixLine } from '../components/FixChips';
import { OnceButton } from '../components/OnceButton';
import { InfoTip } from '../components/InfoTip';
import { HELP } from '../help';
import { patchMotor } from '../motorUi';
import { CUSTOM, type Slot } from '../session';
import { fixResultText, fixesGearbox } from '../fixes';
import { Button, Card, DataTable, Notice, STATUS_WORD, StatusChip, UtilBar, verdictKind, type StatusKind } from '../components/primitives';
import { checkLimit, checkValue, fixed, hours, num, util, DASH } from '../format';
import { PLAIN, checkTitle, fixPhrase, verdictHeadline } from '../plain';
import { isOneValue, plainError } from '../plainError';
import { useStore } from '../store';

// ---------------------------------------------------------------------------
// Verdict block
// ---------------------------------------------------------------------------

/** Fix search state for the banner and the checks table (see src/ui/fixes.tsx). */
export interface FixesView {
  report: FixReport | null;
  pending: boolean;
  onApply?: (f: Fix) => void;
}

/** The "To fix it" sentence of the gearbox: the real top fixes when the search has run, else the generic advice. */
export function toFixText(r: GearboxResult, fx: FixesView | undefined, text: (s: string) => string): string {
  const generic = r.governing ? PLAIN[r.governing.id].fix : '';
  const rep = fx?.report;
  if (!rep) return fx?.pending ? `${generic} Looking for the smallest single changes that fix it…` : generic;
  // the checks are the gearbox's: with a motor that falls short, these changes do not help the motor
  const whom = (rep.motorUtil ?? 0) > 1 ? ' for the gearbox' : '';
  const pass = rep.fixes.filter(fixesGearbox).slice(0, 3);
  if (pass.length) {
    const list = pass.map((f) => text(fixPhrase(f)));
    const any = list.length > 1 ? `Any one of these is enough${whom}: ${list.slice(0, -1).join('; ')}; or ${list[list.length - 1]}` : `One change is enough${whom}: ${list[0]}`;
    return `${any}. The fields are marked in Gearbox design.`;
  }
  const help = rep.fixes.slice(0, 3);
  if (help.length) {
    const list = help.map((f) => `${text(fixPhrase(f))}, down to ${fixResultText(f)}`).join('; ');
    return `No single change gets every check to ${util(GREEN_LIMIT)}. The ones that help most: ${list}. Combine two of them, or let the Design Advisor find a design.`;
  }
  return `${generic} No single change helps; try the Design Advisor.`;
}

export function VerdictBanner({ r, fixes }: { r: GearboxResult; fixes?: FixesView }) {
  const { u } = useStore();
  const kind: StatusKind = verdictKind(r.verdict);
  const head = verdictHeadline(r);
  return (
    <div className={`verdict verdict-${kind}`} role="status" aria-live="polite">
      <StatusChip kind={kind}>{r.verdict === 'invalid' ? 'Check the inputs' : STATUS_WORD[kind]}</StatusChip>
      <p className="verdict-text">{head.text}</p>
      {r.governing && r.verdict !== 'pass' && (
        <p className="verdict-fix"><strong className="verdict-fix-tag">To fix it:</strong> {toFixText(r, fixes, u.text)}</p>
      )}
    </div>
  );
}

export function InvalidCard({ r }: { r: GearboxResult }) {
  const { u } = useStore();
  return (
    <Notice kind="error" title="These inputs cannot be computed yet">
      <ul className="plain-list">
        {r.errors.slice(0, 5).map((e) => <li key={e}>{u.text(plainError(e))}</li>)}
      </ul>
      {r.errors.some((e) => !isOneValue(e)) && (
        <p>Usually that means a larger pin circle diameter, a smaller eccentricity, or smaller pins. Your other values are kept.</p>
      )}
    </Notice>
  );
}

// ---------------------------------------------------------------------------
// Key data table
// ---------------------------------------------------------------------------

export function KeyData({ r, discs }: { r: GearboxResult; discs: number }) {
  const { u } = useStore();
  const d = r.derived;
  const k1Ok = d.K1 >= 0.4 && d.K1 <= 0.85;
  return (
    <Card title="Key data">
      <DataTable
        rows={[
          { label: 'Gear ratio', value: `${num(d.ratio, 0)}:1`, note: `Zp ${num(d.ratio + 1, 0)}, ${num(d.Zc, 0)} lobes` },
          { label: 'K1 (eccentricity ratio)', value: fixed(d.K1, 3), flag: k1Ok ? 'ok' : 'marginal', note: k1Ok ? 'usual 0.40 to 0.85' : 'outside 0.40 to 0.85' },
          { label: 'Inner pin circle radius, Rw', value: u.fu('length', d.Rw, { dp: 1 }), note: d.RwIsOverride ? 'overridden' : 'automatic' },
          { label: 'Housing outside diameter', value: u.fu('length', d.housingOD, { dp: 1 }), note: d.integral ? 'ring root circle and walls' : 'pin circle, pins and walls' },
          ...(d.integral ? [
            { label: 'Ring root diameter, 2·R_h', value: u.fu('length', 2 * d.integral.Rh, { dp: 2 }), note: `disc reach + ${u.fu('length', d.integral.rootClearance, { dp: 2 })} clearance` },
            { label: 'Tooth height / base width', value: `${u.fu('length', d.integral.toothHeight, { dp: 2 })} / ${u.fu('length', d.integral.baseChord, { dp: 2 })}`, note: 'from the root circle' },
            { label: 'Largest end-mill radius', value: u.fu('length', d.integral.maxToolRadius, { dp: 2 }), note: 'keeps 0.05 mm from the disc' },
          ] : []),
          { label: d.integral ? 'Peak ring tooth force' : 'Peak outer pin force', value: u.fu('force', r.loads.FRingPeak, { dp: 0 }), note: 'at design torque' },
          { label: 'Peak inner pin force', value: u.fu('force', r.loads.FInnerPeak, { dp: 0 }), note: 'at design torque' },
          { label: 'Peak eccentric bearing load', value: u.fu('force', r.loads.bearingPeak, { dp: 0 }), note: 'limit is the static rating C0' },
          { label: 'Bearing life, L10h', value: hours(r.loads.L10h), note: `at ${u.fu('force', r.loads.bearingWorking, { dp: 0 })} working load` },
          { label: 'Disc mass', value: u.fu('mass', r.mass.total_g, { dp: 0 }), note: discs > 1 ? `${discs} discs, ${u.fu('mass', r.mass.perDisc_g, { dp: 0 })} each` : '1 disc' },
        ]}
      />
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Polymer warning
// ---------------------------------------------------------------------------

export function PolymerCard() {
  return (
    <Notice kind="warning" title="Polymer part: read this before trusting the numbers">
      <ul className="plain-list">
        {POLYMER_WARNING_LINES.map((l) => <li key={l}>{l}</li>)}
      </ul>
      <p>This is a warning, not a failed check.</p>
    </Notice>
  );
}

// ---------------------------------------------------------------------------
// Integral (machined) ring notice
// ---------------------------------------------------------------------------

/** Suggested gearbox efficiency for a sliding (pinless) ring. */
export const INTEGRAL_ETA = 0.78;

/** The sliding-contact notice of a machined ring (kind 'integral') or a shoulder bolt ring without bushings ('shoulder'). */
export function IntegralCard({ slot, kind = 'integral' }: { slot: Slot | null; kind?: 'integral' | 'shoulder' | 'standoff' }) {
  const { state, updateArm } = useStore();
  const joint = slot && slot !== CUSTOM ? state.arm.joints.find((j) => j.id === slot) : undefined;
  const motor = joint?.drive === 'cycloidal' ? joint.motor : undefined;
  const eta = motor?.efficiency;
  const shoulder = kind === 'shoulder';
  const standoff = kind === 'standoff';
  return (
    <Notice kind="info" title={shoulder ? 'Shoulder bolts: the disc slides on the ground shoulders' : standoff ? 'Round standoffs: the disc slides on the standoffs' : 'Machined ring: the disc slides on the teeth'}>
      <ul className="plain-list">
        <li>{shoulder || standoff
          ? `Sliding contact (no rolling bushings): grease the ${standoff ? 'standoffs' : 'shoulders'}, and expect more wear and a lower efficiency, about 0.75 to 0.8.`
          : 'Sliding contact (no rolling bushings): grease the teeth, and expect more wear and a lower efficiency, about 0.75 to 0.8.'}</li>
        <li>
          Set the motor efficiency to match, so the recommended ratio has enough torque.
          {motor ? (
            <>
              {' '}It is {eta != null ? eta.toFixed(2) : '—'} now.{' '}
              {eta !== INTEGRAL_ETA && (
                <OnceButton size="sm" variant="secondary" onClick={() => updateArm((a) => patchMotor(a, joint!.id, { efficiency: INTEGRAL_ETA }))}>
                  Set η {INTEGRAL_ETA}
                </OnceButton>
              )}
            </>
          ) : ' Enter a motor under Motor & ratio to use it.'}
        </li>
        {standoff ? (
          <>
            <li>A Delrin disc on stainless or brass standoffs is a good pair; aluminum standoffs on an aluminum disc gall.</li>
            <li>Round standoffs only (not hex). The standoff length sets the plate spacing (±0.1 mm typical): check the axial gaps or set the spacing with the housing ring.</li>
          </>
        ) : shoulder ? (
          <>
            <li>A Delrin or acetal disc on the steel shoulders is an excellent pair: low friction, quiet, no galling.</li>
            <li>An aluminum disc on steel needs grease, or hard-anodize the disc.</li>
            <li>The shoulder length is only held to about ±0.1 mm: set the plate spacing with the housing ring, not the bolt.</li>
          </>
        ) : (
          <>
            <li>Aluminum on aluminum galls: pair different materials (steel or plastic discs) or hard-anodize the housing.</li>
            <li>Plastic discs (POM, nylon) in a metal ring work well: low friction and quiet.</li>
          </>
        )}
      </ul>
    </Notice>
  );
}

// ---------------------------------------------------------------------------
// Checks table
// ---------------------------------------------------------------------------

function checkNote(c: Check, u: ReturnType<typeof useStore>['u'], used: InnerPinSupport): string | null {
  if (c.info && c.id === 'boltBending') {
    return `fixed-fixed ${u.fu('stress', c.info.fixedFixed, { dp: 0 })}, simply supported ${u.fu('stress', c.info.simplySupported, { dp: 0 })} (used)`;
  }
  if (c.info && c.id === 'standoffBending') return standoffNote(c, used, u);
  if (c.info && c.id === 'toothRoot') {
    return `bending ${u.fu('stress', c.info.bending, { dp: 1 })}, shear ${u.fu('stress', c.info.shear, { dp: 1 })}, combined ${u.fu('stress', c.info.combined, { dp: 1 })} (used); base ${u.fu('length', c.info.baseChord, { dp: 2 })}, height ${u.fu('length', c.info.toothHeight, { dp: 2 })}, length ${u.fu('length', c.info.toothLength, { dp: 2 })}`;
  }
  if (c.info && c.id === 'toolFillet') {
    return `tool radius ${u.fu('length', c.info.toolRadius, { dp: 2 })}; largest that clears: ${u.fu('length', c.info.maxToolRadius, { dp: 2 })}`;
  }
  return null;
}

/** "Ring (bolted) 61 MPa (used) · ring (pinned) 84 MPa · cantilever 113 MPa": the model used plus the other two as info. */
export function standoffNote(c: Check, used: InnerPinSupport, u: ReturnType<typeof useStore>['u']): string {
  const info = c.info ?? {};
  const parts: [InnerPinSupport, string, number | undefined][] = [
    ['ringClamped', 'ring (bolted)', info.ringClamped],
    ['ringPinned', 'ring (pinned)', info.ringPinned],
    ['cantilever', 'cantilever', info.cantilever],
  ];
  const s = parts
    .map(([id, label, v]) => `${label} ${u.fu('stress', v ?? NaN, { dp: 0 })}${id === used ? ' (used)' : ''}`)
    .join(' · ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const CHECK_HELP: Partial<Record<Check['id'], (typeof HELP)[string]>> = {
  toothRoot: HELP.checkToothRoot,
  toolFillet: HELP.checkToolFillet,
};

/**
 * Every check as one block: name and status on top, then value against limit with the utilization bar, the fix line of a
 * check over the green limit and, when switched on, how the limit is worked out. Reads well from a 300 px phone to a wide
 * inspector, and the governing check is marked in text as well as by its background.
 */
export function CheckCards({ r, fixes }: { r: GearboxResult; fixes?: FixesView }) {
  const { u, state, patchWb } = useStore();
  const formulas = state.wb.formulas;
  return (
    <Card title={`All ${r.checks.length} checks`}
      actions={<Button size="sm" variant="ghost" onClick={() => patchWb({ formulas: !formulas })}>{formulas ? 'Hide the formulas' : 'Show the formulas'}</Button>}>
      <p className="card-sub">Each bar shows how much of its limit a part uses. The two ticks mark 85%, where it gets near, and 100%, the limit.</p>
      <ul className="check-list">
        {r.checks.map((c) => {
          const kind = c.status as StatusKind;
          const gov = r.governing?.id === c.id;
          const valueText = c.id === 'cusp' && !Number.isFinite(c.value) ? DASH : checkValue(c.id, c.value, c.unit, u);
          const limitText = checkLimit(c.id, c.limit, c.unit, c.kind, u);
          const note = checkNote(c, u, r.innerPinSupport) ?? (c.id === 'cusp' && !Number.isFinite(c.value) ? 'no convex lobe to measure' : c.basis);
          const entry = c.utilization > GREEN_LIMIT + 1e-9 ? fixes?.report?.byCheck.find((b) => b.id === c.id) : undefined;
          const showFix = c.utilization > GREEN_LIMIT + 1e-9 && fixes && (entry || fixes.pending);
          return (
            <li key={c.id} className={`check-item check-${kind}${gov ? ' is-gov' : ''}`}>
              <div className="ci-head">
                <span className="ci-name">{checkTitle(c)}{CHECK_HELP[c.id] && <InfoTip help={CHECK_HELP[c.id]!} label={checkTitle(c)} />}</span>
                {gov && <span className="gov-tag" title="The governing check: it uses the most of its limit, so it decides the verdict">Weakest point</span>}
                <StatusChip kind={kind}>{STATUS_WORD[kind]}</StatusChip>
              </div>
              <div className="ci-vals">
                <span className="ci-value">{valueText}</span>
                <span className="ci-limit">{limitText}</span>
                <UtilBar value={c.utilization} kind={kind} label={`${util(c.utilization)} of its limit`} />
                <span className="util-num" aria-hidden="true">{util(c.utilization)}</span>
              </div>
              {formulas && <p className="ci-basis"><b>{c.label}.</b> {note.charAt(0).toUpperCase() + u.text(note).slice(1)}</p>}
              {showFix && (
                <div className="ci-fix">
                  {entry && fixes.report && fixes.onApply
                    ? <FixLine entry={entry} report={fixes.report} onApply={fixes.onApply} />
                    : <div className="fix-line"><span className="fix-line-h">How to fix</span> <span className="muted">looking for the smallest change…</span></div>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {r.warnings.length > 0 && (
        <ul className="plain-list warn-list">
          {r.warnings.map((w) => <li key={w}>{u.text(plainError(w))}</li>)}
        </ul>
      )}
    </Card>
  );
}

