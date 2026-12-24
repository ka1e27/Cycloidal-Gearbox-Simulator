import { useMemo, type ReactNode } from 'react';
import {
  BEARINGS,
  BEARING_NOTE,
  INNER_PIN_SUPPORTS,
  INNER_PIN_OPTIONS,
  JOINT_IDS,
  JOINT_PRESET_SPECS,
  MATERIALS,
  MATERIAL_FAMILIES,
  OUTER_PIN_OPTIONS,
  REAMED_HOLE_PLAY,
  SHOULDER_BOLT_STEEL,
  SPEC_STEEL,
  STANDOFF_DIA_TOL,
  STANDOFF_MATERIAL_IDS,
  STANDOFF_MATERIAL_LABEL,
  outerStandoffFor,
  outerStandoffSpecOf,
  outerStandoffsOf,
  standoffGalls,
  standoffHolePlay,
  standoffMaterialProps,
  SUPPLIER_DATA_NOTE,
  bearingsBySeries,
  discStockFor,
  integralSpecOf,
  materialForm,
  materialProps,
  matchProcess,
  processSpec,
  ringTolOf,
  sameMaterialProps,
  shoulderBoltFor,
  shoulderBoltsOf,
  validateGearboxInputs,
  type Fix,
  type FixField,
  type GearboxInputs,
  type GearboxResult,
  type InnerPinSupport,
  type MaterialProps,
  type OuterPinConstruction,
  type OuterPinSpec,
  type StandoffMaterialId,
} from '../../calc';

const STANDOFF_MATERIAL_SHORT: Record<StandoffMaterialId, string> = { stainless: 'Stainless', aluminum: 'Aluminum', brass: 'Brass' };
import { FixBadge, FixChip } from '../components/FixChips';
import { fixIntro, fixesByField, fixesGearbox, useApplyFix, useFixes } from '../fixes';
import { Advanced, Button, FieldRow, Notice, Section, SelectField, Segmented, Switch } from '../components/primitives';
import { NumberField } from '../components/NumberField';
import { InfoTip } from '../components/InfoTip';
import { refocusSection } from '../components/refocus';
import { HELP } from '../help';
import { fieldError, plainError } from '../plainError';
import { CUSTOM, armToggle, gearboxOf, presetFor, presetIdFor, slotLabel, waitsForArm, type Slot } from '../session';
import { useStore } from '../store';
import { useStandoffPockets } from '../tolerance';
import { inchFraction, type U } from '../units';

// ---------------------------------------------------------------------------
// Inner pin support (how the far ends of the inner pins are held)
// ---------------------------------------------------------------------------

export const INNER_PIN_SUPPORT_OPTIONS: Record<InnerPinSupport, { label: string; tip: string }> = {
  ringClamped: {
    label: 'Recessed + bolted tie ring (default)',
    tip: 'Pins recessed and bolted into the output face, far ends bolted to one floating tie ring, so the tips cannot tilt.',
  },
  ringPinned: {
    label: 'Tie ring, pins free to rotate in it',
    tip: 'Far ends tied together by the ring but free to tilt in it (loose fit), which gives a higher, more conservative stress.',
  },
  cantilever: {
    label: 'No tie ring (cantilever)',
    tip: 'Each pin is held only at the output face and bends as a cantilever: the most conservative case.',
  },
};

// ---------------------------------------------------------------------------
// Material picker
// ---------------------------------------------------------------------------

const SPEC_STEEL_ID = 'spec-steel';

const matchesMaterial = sameMaterialProps;

/** The bearing picker's options, grouped by series (ultra-thin 67xx, thin 618xx, standard 60xx). */
export function bearingOptions(u: U): { value: string; label: string; group: string }[] {
  return bearingsBySeries().flatMap((g) => g.indices.map((i) => {
    const b = BEARINGS[i];
    return {
      value: b.name,
      group: g.label,
      label: u.prefs.length === 'mm'
        ? `${b.name}  (${b.bore}×${b.OD}×${b.width} mm)`
        : `${b.name}  (${b.bore}×${b.OD}×${b.width} mm, OD ${u.fu('length', b.OD)})`,
    };
  }));
}

/** Library materials as select options grouped by family (Metals; Machined plastics; 3D-printed plastics). */
function materialOptions(u: U): { value: string; label: string; group?: string }[] {
  const out: { value: string; label: string; group?: string }[] = [];
  for (const f of MATERIAL_FAMILIES) {
    if (f.id === 'metal') out.push({ value: SPEC_STEEL_ID, label: u.text('Steel, generic (E 200 GPa)'), group: f.label });
    for (const m of MATERIALS) if (m.family === f.id) out.push({ value: m.id, label: m.name, group: f.label });
  }
  return out;
}

function currentMaterialId(m: MaterialProps): string {
  if (matchesMaterial(m, SPEC_STEEL)) return SPEC_STEEL_ID;
  const hit = MATERIALS.find((x) => matchesMaterial(m, x));
  return hit ? hit.id : 'custom';
}

/** "5 mm" in metric, "5 mm (0.197 in)" when lengths are shown in inches. */
function odLabel(u: U, mm: number): string {
  const metric = `${mm} mm`;
  return u.prefs.length === 'mm' ? metric : `${metric} (${u.fu('length', mm)})`;
}

function MaterialPicker({
  label,
  value,
  onChange,
  reference,
  errors,
  errPrefix,
  full,
  help,
  extra,
  showForm,
  fixClass,
  fixChip,
  advBadge,
}: {
  label: string;
  value: MaterialProps;
  onChange: (m: MaterialProps) => void;
  reference: MaterialProps;
  errors: string[];
  errPrefix: string;
  /** Show Sy, sigma_f, density and kind too (disc and solid pins). Otherwise only E and nu (contact pair). */
  full: boolean;
  help?: (typeof HELP)[string];
  /** Extra advanced rows shown above the property rows */
  extra?: ReactNode;
  /** Show the stock form (plate / printed) switch: the disc only */
  showForm?: boolean;
  /** Fix highlight for the select and its chip */
  fixClass?: string;
  fixChip?: ReactNode;
  /** Marker on the Advanced header when a fixing field sits inside it */
  advBadge?: ReactNode;
}) {
  const { u } = useStore();
  const id = currentMaterialId(value);
  const lib = MATERIALS.find((m) => m.id === id);
  const err = (key: string) => errors.find((e) => e.startsWith(`${errPrefix}: ${key}`)) ?? null;
  const set = (patch: Partial<MaterialProps>) => onChange({ ...value, ...patch });
  const options = [
    ...materialOptions(u),
    { value: 'custom', label: 'Custom (edited values)', disabled: id !== 'custom' },
  ];
  const pick = (v: string) => {
    if (v === SPEC_STEEL_ID) onChange({ ...SPEC_STEEL });
    else if (v !== 'custom') onChange(materialProps(v as never));
  };
  return (
    <>
      <SelectField
        label={label}
        value={id}
        onChange={pick}
        options={options}
        help={help}
        note={lib ? lib.note : id === SPEC_STEEL_ID ? 'E 200 GPa, ν 0.30. Pressed on 6061-T6, the pair has E* = 57,259 MPa.' : 'Edited values. Pick a material to reset them.'}
        className={fixClass}
        addon={fixChip}
      />
      <Advanced label={`Advanced: ${full ? 'strength and stiffness' : 'contact stiffness'}`} badge={advBadge}>
        {extra}
        <NumberField label="Young’s modulus" symbol="E" quantity="stress" value={value.E} onChange={(v) => set({ E: v ?? 0 })}
          defaultValue={reference.E} error={err('E ')} help={HELP.E} step={1000} />
        <NumberField label="Poisson’s ratio" symbol={'ν'} value={value.nu} onChange={(v) => set({ nu: v ?? 0 })}
          defaultValue={reference.nu} error={err('Poisson')} help={HELP.nu} step={0.01} />
        {full && (
          <>
            <NumberField label="Yield strength" symbol="Sy" quantity="stress" value={value.Sy} onChange={(v) => set({ Sy: v ?? 0 })}
              defaultValue={reference.Sy} error={err('yield')} help={HELP.Sy} step={10} />
            <NumberField label="Fatigue strength, 10⁷ cycles" symbol={'σf'} quantity="stress" value={value.sigmaF}
              onChange={(v) => set({ sigmaF: v ?? 0 })} defaultValue={reference.sigmaF} error={err('fatigue')} help={HELP.sigmaF} step={5} />
            <NumberField label="Density" unit={'g/cm³'} value={value.density} onChange={(v) => set({ density: v ?? 0 })}
              defaultValue={reference.density} error={err('density')} help={HELP.density} step={0.1} />
            <FieldRow label="Material type" help={HELP.materialKind}>
              <Segmented
                size="sm"
                label={`${label} type`}
                value={value.kind}
                onChange={(k) => set({ kind: k })}
                options={[{ value: 'metal', label: 'Metal' }, { value: 'polymer', label: 'Polymer' }]}
              />
            </FieldRow>
            {showForm && (
              <FieldRow label="Stock form" help={HELP.materialForm}>
                <Segmented
                  size="sm"
                  label={`${label} stock form`}
                  value={materialForm(value)}
                  onChange={(f) => set({ form: f })}
                  options={[{ value: 'plate', label: 'Plate' }, { value: 'printed', label: 'Printed' }]}
                />
              </FieldRow>
            )}
          </>
        )}
      </Advanced>
    </>
  );
}

// ---------------------------------------------------------------------------
// Main panel
// ---------------------------------------------------------------------------

/**
 * The gearbox inputs of a slot. `part` splits it for the workbench inspector: 'loads' is the "Loads from arm model"
 * switch with T_req / T_des (the joint's Loads section), 'design' is everything else (Gearbox design); Custom has no
 * Loads section, so its typed torques stay in 'design'. 'all' (default) is the whole panel.
 */
export function GearboxInputsPanel({ slot, eff, result, part = 'all' }: { slot: Slot; eff: GearboxInputs; result: GearboxResult; part?: 'all' | 'loads' | 'design' }) {
  const { state, arm, updateGearbox, applyGearboxChange, dispatch, openSection, fromArm, u } = useStore();
  const g = gearboxOf(state, slot);
  const ref = useMemo(() => presetFor(slot, state.presetBase), [slot, state.presetBase]);
  const startedFrom = slot !== CUSTOM && !(JOINT_IDS as readonly string[]).includes(slot) && state.presetBase[slot] ? presetIdFor(slot, state.presetBase) : null;
  const set = (patch: Partial<GearboxInputs>) => updateGearbox(slot, (x) => ({ ...x, ...patch }));
  const v = useMemo(() => validateGearboxInputs(eff), [eff]);
  // fix highlights ("how to fix"): every field that appears in a fix gets an accent border and a chip
  const fx = useFixes(part === 'loads' ? null : slot);
  const applyFix = useApplyFix();
  const byField = useMemo(() => fixesByField(fx.report), [fx.report]);
  const fixOf = (f: FixField): Fix | undefined => byField[f];
  const hl = (...f: FixField[]) => (f.some((x) => byField[x]) ? 'has-fix' : undefined);
  const chip = (f: FixField) => {
    const x = byField[f];
    return x ? <FixChip fix={x} report={fx.report!} onApply={(fix) => applyFix(slot, fix)} /> : undefined;
  };
  const badgeFor = (...f: FixField[]) => {
    const list = f.map((x) => byField[x]).filter((x): x is Fix => !!x);
    return list.length ? <FixBadge fixes={list} report={fx.report} /> : undefined;
  };
  const insideBadge = (f: FixField) => (fixOf(f) ? <span className="fix-badge is-inside">{fixesGearbox(fixOf(f)!) ? 'fix inside' : 'helps inside'}</span> : undefined);
  const pick = (list: string[], ...prefixes: string[]) => list.find((m) => prefixes.some((p) => m.startsWith(p))) ?? null;
  const E = (...p: string[]) => pick(v.errors, ...p);
  const W = (...p: string[]) => pick(v.warnings, ...p);
  const usedPrefixes = ['Zp ', 'Zw ', 'D ', 'e ', 'L ', 'rr ', 'rw ', 'Db ', 't_min ', 'discs ', 'gap ', 'wall ', 'Rw override', 'K1 ',
    'T_req ', 'T_des ', 'Kc ', 'Kc_life ', 'Input speed', 'Required life', 'Disc share', 'Bearing C', 'Disc material', 'Outer pin material',
    'Inner pin material', 'Bolt ', 'Standoff ', 'Housing material', 'Root clearance', 'Tool radius', 'Tooth radius', 'Ring teeth'];
  const orphan = v.errors.filter((m) => !usedPrefixes.some((p) => m.startsWith(p)));

  const arm_ = slot === CUSTOM ? null : arm.joints.find((x) => x.joint === slot) ?? null;
  const fromArmNow = fromArm(slot);
  const toggle = slot === CUSTOM ? null : armToggle(state, slot);

  const outerMatch = OUTER_PIN_OPTIONS.find((o) => Math.abs(2 * g.rr - o.od) < 1e-9);
  const integral = g.outerPin.construction === 'integral';
  const ispec = integralSpecOf(g.outerPin);
  const refSpec = integralSpecOf(ref.outerPin);
  const setOuter = (p: Partial<OuterPinSpec>) => set({ outerPin: { ...g.outerPin, ...p } });
  const maxTool = result.valid ? result.derived.integral?.maxToolRadius : undefined;
  const shoulder = g.outerPin.construction === 'shoulderBolt';
  const shoulderMatch = shoulderBoltFor(g.rr);
  const standoffRing = g.outerPin.construction === 'standoff';
  const standoffMatch = standoffRing ? outerStandoffFor(g.rr, g.outerPin.standoffId) : null;
  const sspec = outerStandoffSpecOf(g.outerPin);
  const setPockets = useStandoffPockets(slot);
  const setConstruction = (c: OuterPinConstruction) => {
    if (c === g.outerPin.construction) return;
    // switching to the machined ring fills its fields (older sessions have none), so they show and save
    let outerPin: OuterPinSpec = c === 'integral' ? { ...g.outerPin, ...integralSpecOf(g.outerPin), construction: c } : { ...g.outerPin, construction: c };
    // a shoulder bolt snaps rr to the nearest catalog shoulder (inch sizes when the length unit is inches)
    let rr = g.rr;
    if (c === 'shoulderBolt' && !shoulderBoltFor(rr)) {
      const list = shoulderBoltsOf(imperial ? 'inch' : 'metric');
      rr = list.reduce((a, b) => (Math.abs(b.dia - 2 * g.rr) < Math.abs(a.dia - 2 * g.rr) ? b : a)).dia / 2;
    }
    // a round standoff snaps rr to the nearest catalog standoff and fills its fields (stainless, in pockets)
    if (c === 'standoff') {
      const cur = outerStandoffFor(rr, g.outerPin.standoffId);
      const so = cur ?? outerStandoffsOf(imperial ? 'inch' : 'metric')
        .reduce((a, b) => (Math.abs(b.od - 2 * g.rr) < Math.abs(a.od - 2 * g.rr) ? b : a));
      rr = so.od / 2;
      const sp = outerStandoffSpecOf(g.outerPin);
      outerPin = { ...outerPin, standoffId: so.id, standoffMaterial: sp.standoffMaterial, pocketLocated: sp.pocketLocated };
    }
    // a stored process preset is re-fitted for the new construction (a shoulder bolt gets reamed holes); custom values stay
    let tolerance = g.tolerance;
    if (tolerance) {
      const next = { ...g, rr, outerPin };
      const pid = matchProcess(tolerance, ringTolOf(g));
      const holePlay = c === 'shoulderBolt' ? REAMED_HOLE_PLAY
        : c === 'standoff' ? standoffHolePlay(outerPin.pocketLocated !== false) : tolerance.holePlay;
      tolerance = pid && tolerance.fitMode !== 'statistical'
        ? processSpec(pid, { integral: ringTolOf(next), holePlay, keep: tolerance })
        : { ...tolerance, holePlay, ...(c === 'standoff' ? { pinDiaTol: STANDOFF_DIA_TOL } : {}) };
    }
    set({ rr, outerPin, tolerance });
  };
  const innerMatch = INNER_PIN_OPTIONS.find((o) => Math.abs(2 * g.rw - o.od) < 1e-9);
  const bearingMatch = BEARINGS.find((b) => b.name === g.bearing.name && b.C === g.bearing.C && b.C0 === g.bearing.C0);
  const stock = discStockFor(g.discMaterial);
  const plate = materialForm(g.discMaterial) === 'plate';
  const stockMatch = stock.find((s) => Math.abs(s - g.L) < 1e-9);
  const imperial = u.prefs.length === 'in';
  const stockLabel = (s: number) => (imperial && plate ? `${inchFraction(s)} plate` : u.fu('length', s, { dp: 3, trim: true }));

  const derived = result.derived;
  const k1Note = Number.isFinite(derived.K1)
    ? `K1 = ${derived.K1.toFixed(2)} (usual range 0.40 to 0.85)${Number.isFinite(derived.Rw) ? `. Inner pin circle radius ${u.fu('length', derived.Rw, { dp: 1 })}` : ''}`
    : undefined;

  const torqueFixed = (x: number) => u.f('torque', x, { fixed: true });

  const loadSwitch = slot !== 'custom' && toggle !== null ? (
    <div className="switch-block">
      <Switch
        checked={toggle}
        onChange={(val) => dispatch({ type: 'useArm', joint: slot, value: val })}
        label="Loads from arm model"
        help={HELP.armLoads}
        description={
          toggle
            ? 'The torques come from the arm: its masses, lengths and accelerations.'
            : 'Off: you type the torques yourself.'
        }
      />
      {toggle && <button type="button" className="linkish" onClick={() => openSection('joint', slot)}>Edit the joint and link</button>}
    </div>
  ) : (
    <p className="section-note">Custom uses the torques you type here.</p>
  );
  const torqueFields = (
    <>
      <NumberField label="Working torque" symbol="T_req" quantity="torque"
        value={fromArmNow ? eff.Treq : g.Treq} disabled={fromArmNow}
        onChange={(x) => set({ Treq: x ?? 0 })} defaultValue={fromArmNow ? undefined : ref.Treq}
        error={fromArmNow ? null : E('T_req ')} help={HELP.Treq} step={0.1}
        note={fromArmNow && arm_?.treqOverridden ? 'You typed this under Joint & link' : undefined} />
      <NumberField label="Design torque" symbol="T_des" quantity="torque"
        value={fromArmNow ? eff.Tdes : g.Tdes} disabled={fromArmNow}
        onChange={(x) => set({ Tdes: x ?? 0 })} defaultValue={fromArmNow ? undefined : ref.Tdes}
        error={fromArmNow ? null : E('T_des ')} warning={fromArmNow ? null : W('T_des ')} help={HELP.Tdes} step={0.1}
        note={fromArmNow && arm_?.tdesOverridden ? 'You typed this under Joint & link' : undefined} />
    </>
  );

  if (part === 'loads') {
    return (
      <div className="gb-loads">
        {loadSwitch}
        {!toggle && torqueFields}
      </div>
    );
  }
  // in the inspector a joint's torques sit in its Loads section; Custom keeps them here
  const withTorques = part === 'all' || slot === CUSTOM;

  return (
    <div className="panel">
      {slot === 'custom' && (
        <SelectField
          inline
          label="Copy values from"
          help={HELP.copyFrom}
          value=""
          onChange={(val) => {
            if (val === 'defaults') applyGearboxChange(CUSTOM, () => structuredClone(presetFor(CUSTOM)), 'The Custom gearbox is back to its default values.');
            else if (val) applyGearboxChange(CUSTOM, () => structuredClone(presetFor(val as never)), `The Custom gearbox is now a copy of the ${JOINT_PRESET_SPECS[val as keyof typeof JOINT_PRESET_SPECS].label} preset.`);
          }}
          options={[
            { value: '', label: 'Choose…' },
            ...JOINT_IDS.map((j) => ({ value: j as string, label: JOINT_PRESET_SPECS[j].label })),
            { value: 'defaults', label: 'Default values' },
          ]}
        />
      )}

      {startedFrom && (
        <Notice kind="info" title="Started from a preset">
          This is a joint you added, so its gearbox started as a copy of the {JOINT_PRESET_SPECS[startedFrom].label} preset, the one with the closest
          working torque. Change anything below, or use Reset to preset to return to it.
        </Notice>
      )}

      {orphan.length > 0 && (
        <Notice kind="error" title="This geometry cannot be computed">
          {u.text(plainError(orphan[0]))} Adjust the highlighted fields.
        </Notice>
      )}

      {fx.report && fx.report.fixes.length > 0 && (
        <p className="fix-intro" role="note">{fixIntro(fx.report)}</p>
      )}

      <Section title="Geometry" remember="gb.geometry" badge={badgeFor('Zp', 'Zw', 'D', 'e', 'L', 'discs')}
        summary={`${u.fu('length', eff.D, { dp: 1, trim: true })} pin circle, ${eff.discs} disc${eff.discs > 1 ? 's' : ''}`}>
        <NumberField label="Outer pins (count)" symbol="Zp" value={g.Zp} onChange={(x) => set({ Zp: x ?? 0 })}
          defaultValue={ref.Zp} error={E('Zp ')} help={HELP.Zp} step={1}
          note={Number.isInteger(g.Zp) && g.Zp >= 8 ? `Ratio ${g.Zp - 1}:1` : undefined} className={hl('Zp')} addon={chip('Zp')} />
        <NumberField label="Inner pins (count)" symbol="Zw" value={g.Zw} onChange={(x) => set({ Zw: x ?? 0 })}
          defaultValue={ref.Zw} error={E('Zw ')} help={HELP.Zw} step={1} className={hl('Zw')} addon={chip('Zw')} />
        <NumberField label="Pin circle diameter" symbol="D" quantity="length" value={g.D} onChange={(x) => set({ D: x ?? 0 })}
          defaultValue={ref.D} error={E('D ', 'Outer pin circle')} help={HELP.D} step={1} className={hl('D')} addon={chip('D')} />
        <NumberField label="Eccentricity" symbol="e" quantity="length" value={g.e} onChange={(x) => set({ e: x ?? 0 })}
          defaultValue={ref.e} error={E('e ', 'K1 ')} warning={W('K1 ')} help={HELP.e} step={0.01} note={k1Note} className={hl('e')} addon={chip('e')} />
        <NumberField label="Disc thickness" symbol="L" quantity="length" value={g.L} onChange={(x) => set({ L: x ?? 0 })}
          defaultValue={ref.L} error={E('L ')} help={HELP.L} step={0.5} className={hl('L')} addon={chip('L')} />
        <SelectField
          inline
          className={hl('L')}
          label="Stock thickness"
          help={HELP.stockThickness}
          value={stockMatch != null ? String(stockMatch) : 'custom'}
          onChange={(val) => { if (val !== 'custom') set({ L: Number(val) }); }}
          options={[
            ...stock.map((s) => ({ value: String(s), label: stockLabel(s) })),
            { value: 'custom', label: 'Custom', disabled: stockMatch != null },
          ]}
        />
        <FieldRow label="Discs" help={HELP.discs} message={E('discs ') ? fieldError(E('discs ')!) : undefined} messageKind={E('discs ') ? 'error' : undefined}
          className={hl('discs')} addon={chip('discs')}>
          <Segmented label="Number of discs" value={g.discs} onChange={(n) => set({ discs: n })}
            options={[{ value: 1, label: '1' }, { value: 2, label: '2' }]} />
        </FieldRow>
        <Advanced>
          <NumberField label={integral ? 'Tooth radius' : 'Outer pin radius'} symbol="rr" quantity="length" value={g.rr} onChange={(x) => set({ rr: x ?? 0 })}
            defaultValue={ref.rr} error={E('rr ')} warning={W('Neighbouring')} help={integral ? HELP.toothRadius : HELP.rr} step={0.25} />
          <NumberField label="Inner pin radius" symbol="rw" quantity="length" value={g.rw} onChange={(x) => set({ rw: x ?? 0 })}
            defaultValue={ref.rw} error={E('rw ')} help={HELP.rw} step={0.25} />
          <NumberField label="Centre bore" symbol="Db" quantity="length" value={g.Db} onChange={(x) => set({ Db: x ?? 0 })}
            defaultValue={ref.Db} error={E('Db ')} help={HELP.Db} step={1} />
          <NumberField label="Thinnest disc wall allowed" symbol="t_min" quantity="length" value={g.tMin} onChange={(x) => set({ tMin: x ?? 0 })}
            defaultValue={ref.tMin} error={E('t_min ', 'Inner pin circle radius')} help={HELP.tMin} step={0.25} />
          <NumberField label="Axial gap" symbol="gap" quantity="length" value={g.gap} onChange={(x) => set({ gap: x ?? 0 })}
            defaultValue={ref.gap} error={E('gap ')} help={HELP.gap} step={0.1} />
          <NumberField label="Inner pin circle radius, override" symbol="Rw" quantity="length" value={g.RwOverride} nullable
            onChange={(x) => set({ RwOverride: x })} defaultValue={null} error={E('Rw override')}
            placeholder={Number.isFinite(derived.Rw) && !derived.RwIsOverride ? `auto ${u.f('length', derived.Rw, { dp: 1 })}` : 'auto'}
            help={HELP.RwOverride} step={0.5} />
          <NumberField label={integral ? 'Housing wall (outside the root circle)' : 'Housing wall'} quantity="length" value={g.wall} onChange={(x) => set({ wall: x ?? 0 })}
            defaultValue={ref.wall} error={E('wall ')} help={HELP.wall} step={0.5} />
        </Advanced>
      </Section>

      <Section title="Pins and materials" remember="gb.materials" defaultOpen={false} badge={badgeFor('discMaterial', 'rr', 'rw', 'innerPinSupport', 'outerPin.material', 'outerPin.boltYield', 'innerPin.material', 'outerPin.housingMaterial', 'outerPin.toolRadius', 'outerPin.standoffMaterial')}
        summary={MATERIALS.find((m) => matchesMaterial(m, g.discMaterial))?.name ?? 'Custom disc'}>
        <p className="section-note">{SUPPLIER_DATA_NOTE}</p>
        <h4 className="subgroup-h">Disc</h4>
        <MaterialPicker label="Disc material" value={g.discMaterial} onChange={(m) => set({ discMaterial: m })}
          reference={ref.discMaterial} errors={v.errors} errPrefix="Disc material" full help={HELP.discMaterial} showForm
          fixClass={hl('discMaterial')} fixChip={chip('discMaterial')} />

        <h4 className="subgroup-h">{integral ? 'Ring (machined into the housing)' : shoulder ? 'Outer pins (shoulder bolts)' : standoffRing ? 'Outer pins (round standoffs)' : 'Outer pins (ring)'}</h4>
        <FieldRow label="Construction" help={integral ? HELP.integralRing : shoulder ? HELP.shoulderBolt : standoffRing ? HELP.outerStandoff : HELP.outerConstruction} stacked>
          <Segmented label="Outer pin construction" value={g.outerPin.construction} fullWidth wrap
            onChange={setConstruction}
            options={[
              { value: 'boltBushing', label: 'Bolt + bushing' },
              { value: 'solid', label: 'Solid pin' },
              { value: 'shoulderBolt', label: 'Shoulder bolt' },
              { value: 'standoff', label: 'Standoff' },
              { value: 'integral', label: 'Machined into housing' },
            ]} />
        </FieldRow>
        {shoulder ? (
          <>
            <SelectField
              label="Shoulder bolt size"
              help={HELP.shoulderBoltSize}
              className={hl('rr')}
              addon={chip('rr')}
              value={shoulderMatch ? shoulderMatch.id : 'custom'}
              onChange={(val) => {
                const o = shoulderBoltsOf('metric').concat(shoulderBoltsOf('inch')).find((x) => x.id === val);
                if (o) set({ rr: o.dia / 2 });
              }}
              options={[
                ...(['metric', 'inch'] as const).flatMap((sys) => shoulderBoltsOf(sys).map((o) => ({
                  value: o.id,
                  group: sys === 'metric' ? 'Metric' : 'Inch',
                  label: `${o.label} shoulder, ${o.thread} thread`,
                  title: `Shoulder ${o.dia} mm, ${o.upper.toFixed(3)} / ${o.lower.toFixed(3)} mm; tap drill ${o.tapDrill} mm`,
                }))),
                { value: 'custom', label: `Not a catalog size (${u.fu('length', 2 * g.rr, { dp: 3, trim: true })}): pick one`, disabled: !!shoulderMatch },
              ]}
              note={shoulderMatch ? `Shoulder ${shoulderMatch.dia} mm (${(shoulderMatch.dia + shoulderMatch.lower).toFixed(3)} to ${(shoulderMatch.dia + shoulderMatch.upper).toFixed(3)} mm ground), ${shoulderMatch.thread} thread` : undefined}
            />
            <FieldRow label="Bolt steel" help={HELP.shoulderBoltSteel} stacked>
              <p className="section-note">
                Alloy steel, class 12.9 (fixed): E {u.fu('stress', SHOULDER_BOLT_STEEL.E, { dp: 0 })}, yield {u.fu('stress', SHOULDER_BOLT_STEEL.Sy, { dp: 0 })}, fatigue {u.fu('stress', SHOULDER_BOLT_STEEL.sigmaF, { dp: 0 })}; bending limit {u.fu('stress', Math.min(0.4 * SHOULDER_BOLT_STEEL.Sy, SHOULDER_BOLT_STEEL.sigmaF), { dp: 0 })}.
              </p>
            </FieldRow>
            <Notice kind="info" title="Ground shoulder, no bushing: the disc slides on the pin">
              <ul className="plain-list">
                <li>Sliding contact like a machined ring: grease the shoulders. The Checks section suggests the efficiency (η ≈ 0.78).</li>
                <li>Delrin or acetal discs on steel are excellent; an aluminum disc needs grease or hard anodizing. <InfoTip help={HELP.shoulderPairing} label="Disc material on a shoulder bolt" /></li>
                <li>The shoulder length is only ±0.1 mm: set the plate spacing with the housing ring. <InfoTip help={HELP.shoulderLength} label="Shoulder length tolerance" /></li>
              </ul>
            </Notice>
          </>
        ) : standoffRing ? (
          <>
            <SelectField
              label="Outer standoff size"
              help={HELP.outerStandoffSize}
              className={hl('rr')}
              addon={chip('rr')}
              value={standoffMatch ? standoffMatch.id : 'custom'}
              onChange={(val) => {
                const o = outerStandoffsOf('metric').concat(outerStandoffsOf('inch')).find((x) => x.id === val);
                if (o) set({ rr: o.od / 2, outerPin: { ...g.outerPin, standoffId: o.id } });
              }}
              options={[
                ...(['metric', 'inch'] as const).flatMap((sys) => outerStandoffsOf(sys).map((o) => ({
                  value: o.id,
                  group: sys === 'metric' ? 'Metric' : 'Inch',
                  label: `${o.thread} thread, ${o.label} OD`,
                  title: `Round standoff OD ${o.od} mm, ${o.thread} tapped (bore ${o.bore} mm); screw clearance hole ${o.clearanceHole} mm`,
                }))),
                { value: 'custom', label: `Not a catalog size (${u.fu('length', 2 * g.rr, { dp: 3, trim: true })}): pick one`, disabled: !!standoffMatch },
              ]}
              note={standoffMatch
                ? `Round, female-female: OD ${standoffMatch.od} mm, ${standoffMatch.thread} tapped through (bore ${standoffMatch.bore} mm, hollow section for bending)`
                : undefined}
            />
            <SelectField
              label="Outer standoff material"
              help={HELP.outerStandoffMaterial}
              className={hl('outerPin.standoffMaterial')}
              addon={chip('outerPin.standoffMaterial')}
              value={sspec.standoffMaterial}
              onChange={(val) => setOuter({ standoffMaterial: val as StandoffMaterialId })}
              options={STANDOFF_MATERIAL_IDS.map((id) => ({ value: id, label: STANDOFF_MATERIAL_SHORT[id], title: STANDOFF_MATERIAL_LABEL[id] }))}
              note={(() => {
                const m = standoffMaterialProps(sspec.standoffMaterial);
                return `${STANDOFF_MATERIAL_LABEL[sspec.standoffMaterial]}: E ${u.fu('stress', m.E, { dp: 0 })}, yield ${u.fu('stress', m.Sy, { dp: 0 })}, fatigue ${u.fu('stress', m.sigmaF, { dp: 0 })}; bending limit ${u.fu('stress', Math.min(0.4 * m.Sy, m.sigmaF), { dp: 0 })}`;
              })()}
            />
            <Switch checked={sspec.pocketLocated} onChange={(v) => setPockets(eff, v)}
              label="Located in pockets" help={HELP.standoffPockets}
              description={sspec.pocketLocated
                ? 'Ends sit in milled pockets of the standoff OD in both plates: hole play 0.02 mm'
                : 'Screwed on through clearance holes only: hole play 0.1 mm (more backlash)'} />
            {standoffGalls(g) && (
              <Notice kind="warning" title="Aluminum on aluminum galls">
                Aluminum standoffs sliding on an aluminum disc gall and pick up. Use stainless or brass standoffs, a Delrin disc, or hard-anodize the disc. <InfoTip help={HELP.standoffPairing} label="Disc material on a standoff" />
              </Notice>
            )}
            <Notice kind="info" title="Round standoff, no bushing: the disc slides on the pin">
              <ul className="plain-list">
                <li>Sliding contact like a machined ring: grease the standoffs. The Checks section suggests the efficiency (η ≈ 0.78).</li>
                <li>A Delrin disc on stainless or brass standoffs is a good pair. <InfoTip help={HELP.standoffPairing} label="Disc material on a standoff" /></li>
                <li>Round standoffs only (not hex). The standoff length sets the plate spacing (±0.1 mm typical): check the axial gaps or set the spacing with the housing ring.</li>
              </ul>
            </Notice>
          </>
        ) : integral ? (
          <>
            <NumberField label="Tooth radius" symbol="rr" quantity="length" value={g.rr} onChange={(x) => set({ rr: x ?? 0 })}
              defaultValue={ref.rr} error={E('rr ', 'Tooth radius', 'Ring teeth')} help={HELP.toothRadius} step={0.25}
              className={hl('rr')} addon={chip('rr')} />
            <MaterialPicker
              label="Housing material"
              value={ispec.housingMaterial}
              onChange={(m) => setOuter({ housingMaterial: m })}
              reference={refSpec.housingMaterial}
              errors={v.errors}
              errPrefix="Housing material"
              help={HELP.housingMaterial}
              full
              fixClass={hl('outerPin.housingMaterial')}
              fixChip={chip('outerPin.housingMaterial')}
            />
            <NumberField label="Root clearance" symbol="c_root" quantity="length" value={ispec.rootClearance}
              onChange={(x) => setOuter({ rootClearance: x ?? 0 })} defaultValue={refSpec.rootClearance}
              error={E('Root clearance')} help={HELP.rootClearance} step={0.05} />
            <NumberField label="Tool radius" symbol="r_tool" quantity="length" value={ispec.toolRadius}
              onChange={(x) => setOuter({ toolRadius: x ?? 0 })} defaultValue={refSpec.toolRadius}
              error={E('Tool radius')} help={HELP.toolRadius} step={0.25}
              note={maxTool != null && Number.isFinite(maxTool)
                ? (maxTool > 0 ? `Largest that fits: ${u.fu('length', maxTool, { dp: 2 })} (end mill dia ${u.fu('length', 2 * maxTool, { dp: 1 })})` : 'No end mill radius clears the disc: raise the root clearance')
                : undefined}
              className={hl('outerPin.toolRadius')} addon={chip('outerPin.toolRadius')} />
          </>
        ) : (
          <>
        <SelectField
          label={g.outerPin.construction === 'solid' ? 'Pin size' : 'Bolt and bushing size'}
          help={HELP.outerPinSize}
          className={hl('rr')}
          addon={chip('rr')}
          value={outerMatch ? String(outerMatch.od) : 'custom'}
          onChange={(val) => {
            const o = OUTER_PIN_OPTIONS.find((x) => String(x.od) === val);
            if (o) set({ rr: o.od / 2, outerPin: { ...g.outerPin, shankDia: o.shank } });
          }}
          options={[
            ...OUTER_PIN_OPTIONS.map((o) => ({
              value: String(o.od),
              label: g.outerPin.construction === 'solid' ? `${odLabel(u, o.od)} pin` : `${o.bolt} bolt, ${odLabel(u, o.od)} bushing`,
            })),
            { value: 'custom', label: 'Custom (set the radius under Geometry, Advanced)', disabled: !!outerMatch },
          ]}
        />
        <MaterialPicker
          label={g.outerPin.construction === 'solid' ? 'Pin material' : 'Bushing material'}
          value={g.outerPin.material}
          onChange={(m) => set({ outerPin: { ...g.outerPin, material: m } })}
          reference={ref.outerPin.material}
          errors={v.errors}
          errPrefix="Outer pin material"
          help={HELP.pinMaterial}
          full={g.outerPin.construction === 'solid'}
          fixClass={hl('outerPin.material')}
          fixChip={chip('outerPin.material')}
          advBadge={insideBadge('outerPin.boltYield')}
          extra={g.outerPin.construction === 'boltBushing' ? (
            <>
              <NumberField label="Bolt shank diameter" quantity="length" value={g.outerPin.shankDia}
                onChange={(x) => set({ outerPin: { ...g.outerPin, shankDia: x ?? 0 } })}
                defaultValue={ref.outerPin.shankDia} error={E('Bolt shank')} help={HELP.shankDia} step={0.5} />
              <NumberField label="Bolt yield strength" quantity="stress" value={g.outerPin.boltYield}
                onChange={(x) => set({ outerPin: { ...g.outerPin, boltYield: x ?? 0 } })}
                defaultValue={ref.outerPin.boltYield} error={E('Bolt yield')} help={HELP.boltYield} step={10}
                className={hl('outerPin.boltYield')} addon={chip('outerPin.boltYield')} />
            </>
          ) : undefined}
        />
          </>
        )}

        <h4 className="subgroup-h">Inner pins (output)</h4>
        <FieldRow label="Construction" help={HELP.innerConstruction} stacked>
          <Segmented label="Inner pin construction" value={g.innerPin.construction} fullWidth
            onChange={(c) => set({ innerPin: { ...g.innerPin, construction: c } })}
            options={[{ value: 'standoff', label: 'Steel standoff' }, { value: 'solid', label: 'Solid pin' }]} />
        </FieldRow>
        <SelectField
          label={g.innerPin.construction === 'solid' ? 'Pin size' : 'Standoff size'}
          help={HELP.innerPinSize}
          className={hl('rw')}
          addon={chip('rw')}
          value={innerMatch ? String(innerMatch.od) : 'custom'}
          onChange={(val) => {
            const o = INNER_PIN_OPTIONS.find((x) => String(x.od) === val);
            if (o) set({ rw: o.od / 2, innerPin: { ...g.innerPin, od: o.od, bore: o.bore } });
          }}
          options={[
            ...INNER_PIN_OPTIONS.map((o) => ({
              value: String(o.od),
              label: g.innerPin.construction === 'solid' ? `${odLabel(u, o.od)} pin` : `${o.thread} standoff, ${odLabel(u, o.od)} OD`,
            })),
            { value: 'custom', label: 'Custom (set the radius under Geometry, Advanced)', disabled: !!innerMatch },
          ]}
        />
        <SelectField
          label="Inner pin support"
          value={g.innerPinSupport}
          onChange={(val) => {
            const v = INNER_PIN_SUPPORTS.find((x) => x === val);
            if (v) set({ innerPinSupport: v });
          }}
          options={INNER_PIN_SUPPORTS.map((v) => ({ value: v, label: INNER_PIN_SUPPORT_OPTIONS[v].label, title: INNER_PIN_SUPPORT_OPTIONS[v].tip }))}
          help={HELP.innerPinSupport}
          note={INNER_PIN_SUPPORT_OPTIONS[g.innerPinSupport]?.tip}
          className={hl('innerPinSupport')}
          addon={chip('innerPinSupport')}
        />
        <MaterialPicker
          label={g.innerPin.construction === 'solid' ? 'Pin material' : 'Standoff material'}
          value={g.innerPin.material}
          onChange={(m) => set({ innerPin: { ...g.innerPin, material: m } })}
          reference={ref.innerPin.material}
          errors={v.errors}
          errPrefix="Inner pin material"
          help={HELP.pinMaterial}
          full={g.innerPin.construction === 'solid'}
          fixClass={hl('innerPin.material')}
          fixChip={chip('innerPin.material')}
          advBadge={g.innerPin.construction === 'standoff' ? insideBadge('innerPin.material') : undefined}
          extra={g.innerPin.construction === 'standoff' ? (
            <>
              <NumberField label="Standoff outside diameter" quantity="length" value={g.innerPin.od}
                onChange={(x) => set({ innerPin: { ...g.innerPin, od: x ?? 0 } })}
                defaultValue={ref.innerPin.od} error={E('Standoff OD', 'Standoff bore must')} help={HELP.standoffOd} step={0.5} />
              <NumberField label="Standoff bore" quantity="length" value={g.innerPin.bore}
                onChange={(x) => set({ innerPin: { ...g.innerPin, bore: x ?? 0 } })}
                defaultValue={ref.innerPin.bore} error={E('Standoff bore')} help={HELP.standoffBore} step={0.1} />
              <NumberField label="Standoff yield strength" quantity="stress" value={g.innerPin.standoffYield}
                onChange={(x) => set({ innerPin: { ...g.innerPin, standoffYield: x ?? 0 } })}
                defaultValue={ref.innerPin.standoffYield} error={E('Standoff yield')} help={HELP.standoffYield} step={10} />
            </>
          ) : undefined}
        />
      </Section>

      <Section title={withTorques ? 'Loads and bearing' : 'Bearing and load factors'} badge={badgeFor('bearing')}
        remember={withTorques ? 'gb.loads' : 'gb.bearing'} defaultOpen={withTorques}
        summary={withTorques ? `${torqueFixed(eff.Tdes)} ${u.sym('torque')} design torque` : g.bearing.name}>
        {withTorques && loadSwitch}
        {withTorques && torqueFields}
        {!withTorques && !waitsForArm(state, slot, arm) && (
          <p className="section-note">
            Checked for a working torque of {u.fu('torque', eff.Treq, { fixed: true })} and a design torque of {u.fu('torque', eff.Tdes, { fixed: true })}.{' '}
            <button type="button" className="linkish" onClick={() => openSection('loads', slot)}>Change the loads</button>
          </p>
        )}
        <SelectField
          label="Eccentric bearing"
          help={HELP.bearing}
          className={hl('bearing')}
          addon={chip('bearing')}
          value={bearingMatch ? bearingMatch.name : 'custom'}
          onChange={(val) => {
            const b = BEARINGS.find((x) => x.name === val);
            if (b) set({ bearing: { name: b.name, C: b.C, C0: b.C0 }, Db: b.OD });
          }}
          options={[
            ...bearingOptions(u),
            { value: 'custom', label: 'Custom ratings', disabled: !!bearingMatch },
          ]}
          note={`${BEARING_NOTE} Choosing one also sets the centre bore.`}
        />
        <Advanced>
          <NumberField label="Load concentration, strength" symbol="Kc" value={g.Kc} onChange={(x) => set({ Kc: x ?? 0 })}
            defaultValue={ref.Kc} error={E('Kc ')} warning={W('Kc below')} help={HELP.Kc} step={0.1} />
          <NumberField label="Load concentration, life" symbol="Kc_life" value={g.KcLife} onChange={(x) => set({ KcLife: x ?? 0 })}
            defaultValue={ref.KcLife} error={E('Kc_life ')} help={HELP.KcLife} step={0.1} />
          <NumberField label="Disc share of torque" value={g.discShare} nullable onChange={(x) => set({ discShare: x })}
            defaultValue={null} error={E('Disc share')} placeholder={`auto ${derived.share.toFixed(2)}`} help={HELP.discShare} step={0.05} />
          <NumberField label="Input speed" unit="rpm" value={g.rpm} onChange={(x) => set({ rpm: x ?? 0 })}
            defaultValue={ref.rpm} error={E('Input speed')} help={HELP.rpm} step={10} />
          <NumberField label="Required bearing life" unit="h" value={g.reqLifeH} onChange={(x) => set({ reqLifeH: x ?? 0 })}
            defaultValue={ref.reqLifeH} error={E('Required life')} help={HELP.reqLifeH} step={100} />
          <NumberField label="Bearing dynamic rating" symbol="C" quantity="force" value={g.bearing.C}
            onChange={(x) => set({ bearing: { ...g.bearing, C: x ?? 0 } })}
            defaultValue={ref.bearing.C} error={E('Bearing C ')} help={HELP.bearingC} step={10} />
          <NumberField label="Bearing static rating" symbol="C0" quantity="force" value={g.bearing.C0}
            onChange={(x) => set({ bearing: { ...g.bearing, C0: x ?? 0 } })}
            defaultValue={ref.bearing.C0} error={E('Bearing C0')} help={HELP.bearingC0} step={10} />
        </Advanced>
        {part === 'all' && arm_ && arm.valid && (
          <p className="section-note">
            Output bearing of this joint, from the arm model: {arm_.motion === 'yaw'
              ? `axial thrust ${u.fu('force', arm_.bearingAxial_N, { fixed: true })}${arm_.tiltedYaw ? `, radial load ${u.fu('force', arm_.bearingRadial_N, { fixed: true })}` : ''}, overturning moment`
              : `radial load ${u.fu('force', arm_.bearingRadial_N, { fixed: true })}, tilting moment`} {u.fu('torque', arm_.bearingTiltMoment_Nm, { fixed: true })}.
          </p>
        )}
      </Section>
      {slot !== CUSTOM && (
        <div className="form-foot">
          <Button size="sm" variant="ghost"
            onClick={(e) => { refocusSection(e.currentTarget); applyGearboxChange(slot, () => structuredClone(ref), `The gearbox of ${slotLabel(state.arm, slot)} is back to its starting values.`); }}
            disabled={JSON.stringify(g) === JSON.stringify(ref)} title={`Put back the starting values of this gearbox (the ${JOINT_PRESET_SPECS[presetIdFor(slot, state.presetBase)].label} preset)`}>
            Reset to preset
          </Button>
        </div>
      )}
    </div>
  );
}
