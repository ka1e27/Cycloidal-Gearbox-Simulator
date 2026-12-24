import { useEffect, useMemo, useState } from 'react';
import { toleranceOf, validateToleranceSpec, type GearboxInputs, type GearboxModel, type ToleranceSpec } from '../../calc';
import { downloadTextFile } from '../../export/download';
import {
  DEFAULT_EXPORT_OPTIONS,
  buildDxf,
  buildParts,
  defaultPocketDepth,
  normalizeExportOptions,
  validateExportOptions,
  type ExportOptions,
  type ExportTarget,
  type PartDrawing,
} from '../../export/parts';
import { DXF_HELP } from '../help';
import { DXF_OPTIONS_EVENT, DXF_OPTIONS_KEY } from '../session';
import { plainError } from '../plainError';
import { useStore } from '../store';
import { NumberField } from './NumberField';
import { Advanced, Button, Card, FieldRow, Notice, Segmented } from './primitives';
import { InfoTip } from './InfoTip';
import '../../styles/export.css';

const STORAGE_KEY = DXF_OPTIONS_KEY;

/** Allowances survive a reload (units do not: they follow the app's length unit). */
function loadOptions(): ExportOptions {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) return normalizeExportOptions(JSON.parse(raw));
  } catch {
    /* private window, blocked storage or bad JSON: use the defaults */
  }
  return { ...DEFAULT_EXPORT_OPTIONS };
}

function saveOptions(o: ExportOptions): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(o));
  } catch {
    /* ignore */
  }
}

const PART_BLURB: Record<string, string> = {
  disc: 'Profile, centre bore and inner pin holes',
  discB: 'The second disc: same profile, holes turned half a lobe (180/Zc)',
  housing: 'Outline and outer pin holes',
  outputPlate: 'Outline and inner pin holes',
  cam: 'Shaft hole and offset bearing circle',
};

/** What the pin drawing holds for this gearbox: "18 bushings, 18 bolts and 6 inner standoffs". */
export function pinSections(g: Pick<GearboxInputs, 'Zp' | 'Zw' | 'outerPin' | 'innerPin'>): string {
  const inner = `${g.Zw} inner ${g.innerPin.construction === 'standoff' ? 'standoffs' : 'pins'}`;
  switch (g.outerPin.construction) {
    case 'boltBushing': return `${g.Zp} bushings, ${g.Zp} bolts and ${inner}`;
    case 'shoulderBolt': return `${g.Zp} shoulder bolts and ${inner}`;
    case 'standoff': return `${g.Zp} outer standoffs and ${inner}`;
    case 'solid': return `${g.Zp} outer pins and ${inner}`;
    case 'integral': return inner; // the teeth are part of the housing
  }
}

/**
 * "Export DXF" card for one gearbox: per-part downloads, an all-parts sheet and the manufacturing allowances.
 * Takes the gearbox inputs as a prop so the Gearbox page and the Design Advisor can both use it.
 *
 * - `title` heads the card where it stands on its own (the advisor's design); in the inspector the section header does.
 * - `label` appears in file names and on the drawing notes (e.g. "J3"); it defaults to "custom".
 * - `model` is optional: pass an already-built `createGearboxModel(inputs)` to skip rebuilding it.
 * - The profile, inner hole and pin hole clearances are gearbox inputs (Tolerances & backlash, one source of truth):
 *   `onTolerance` edits them from here; without it (the advisor's design) they are shown read-only.
 */
export function ExportDxfPanel({
  inputs,
  label = 'custom',
  model,
  title,
  onTolerance,
}: {
  inputs: GearboxInputs;
  label?: string;
  model?: GearboxModel;
  title?: string;
  onTolerance?: (patch: Partial<ToleranceSpec>) => void;
}) {
  const { u, notify } = useStore();
  const appUnit = u.prefs.length;
  const [opts, setOpts] = useState<ExportOptions>(() => ({ ...loadOptions(), units: appUnit }));

  // follow the app's length unit when it changes
  useEffect(() => {
    setOpts((o) => (o.units === appUnit ? o : { ...o, units: appUnit }));
  }, [appUnit]);

  // Import JSON replaced the stored options, or Reset cleared them: show what is stored now
  useEffect(() => {
    const reload = () => setOpts({ ...loadOptions(), units: appUnit });
    window.addEventListener(DXF_OPTIONS_EVENT, reload);
    return () => window.removeEventListener(DXF_OPTIONS_EVENT, reload);
  }, [appUnit]);

  const patch = (p: Partial<ExportOptions>) =>
    setOpts((o) => {
      const n = { ...o, ...p };
      saveOptions(n);
      return n;
    });

  const fieldErrors = useMemo(() => validateExportOptions(opts), [opts]);
  const hasFieldErrors = Object.keys(fieldErrors).length > 0;
  // fall back to defaults for the geometry while a typed allowance is invalid, so the card never goes blank
  const usable = hasFieldErrors ? { ...DEFAULT_EXPORT_OPTIONS, units: opts.units } : opts;
  const res = useMemo(() => buildParts(inputs, usable, label, model), [inputs, usable, label, model]);

  const download = (target: ExportTarget) => {
    if (!res.ok || hasFieldErrors) return;
    try {
      const built = buildDxf(res, target, usable);
      downloadTextFile(built.filename, built.text);
      notify('success', `Saved ${built.filename}`);
    } catch (err) {
      notify('error', `Could not write the DXF: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // the clearances that live in the gearbox inputs are not DXF options (stored values of them are ignored)
  const own = (o: ExportOptions) => ({ ...o, units: 0, profileClearance: 0, pinHoleClearance: 0 });
  const modified = JSON.stringify(own(opts)) !== JSON.stringify(own({ ...DEFAULT_EXPORT_OPTIONS }));
  const tol = toleranceOf(inputs);
  // the clearances that come from Tolerances & backlash: their messages show here too (buildParts refuses them)
  const tolErr = validateToleranceSpec(tol);
  const linked = 'Same value as in Tolerances & backlash';
  const info = res.info;
  const disabled = !res.ok || hasFieldErrors;
  const byId = (id: string): PartDrawing | undefined => res.parts.find((p) => p.id === id);
  const integral = inputs.outerPin.construction === 'integral';
  const shoulder = inputs.outerPin.construction === 'shoulderBolt';
  const standoffRing = inputs.outerPin.construction === 'standoff';
  const pockets = standoffRing && inputs.outerPin.pocketLocated !== false;
  const bushing = inputs.outerPin.construction === 'boltBushing';
  // disc B exists only when the second of two discs cannot be a copy of the first
  const partIds = (['disc', 'discB', 'housing', 'outputPlate', 'cam', 'pins'] as const).filter((id) => id !== 'discB' || !!byId('discB'));
  const second = info?.secondDisc ?? null;

  return (
    <Card
      title={title}
      id="export-dxf"
      className="dxf-card"
      subtitle="One drawing per part for a laser cutter, waterjet or CNC machine. Labels are on their own NOTES layer, so you can hide them."
    >
      <div className="dxf-units">
        <span className="dxf-units-label">
          Units
          <InfoTip help={DXF_HELP.units} label="DXF units" />
        </span>
        <Segmented
          label="DXF units"
          size="sm"
          value={opts.units}
          onChange={(v) => patch({ units: v })}
          options={[{ value: 'mm', label: 'mm' }, { value: 'in', label: 'inches' }]}
        />
      </div>

      {!res.ok && (
        <Notice kind="error" title="Nothing to export yet">
          <ul className="plain-list">
            {res.errors.slice(0, 4).map((e) => <li key={e}>{u.text(plainError(e))}</li>)}
          </ul>
        </Notice>
      )}
      {hasFieldErrors && res.ok && (
        <Notice kind="warning" title="Fix the clearances below first">
          <ul className="plain-list">
            {Object.values(fieldErrors).slice(0, 4).map((e) => <li key={e}>{e}</li>)}
          </ul>
        </Notice>
      )}

      <ul className="dxf-parts" aria-label="Parts to export">
        {partIds.map((id) => {
          const p = byId(id);
          // the drawing keeps its full name, "Ring-pin housing plate"; everywhere in the app those are the outer pins
          const name = id === 'housing' && !integral ? 'Housing plate' : p?.title ?? id;
          return (
            <li key={id} className="dxf-part">
              <div className="dxf-part-text">
                <strong className="dxf-part-name">{name}</strong>
                <span className="dxf-part-sub">
                  {id === 'pins' ? `Cross-sections of ${pinSections(inputs)}`
                    : integral && id === 'housing' ? 'Internal teeth with tool fillets, outline and mounting holes'
                    : shoulder && id === 'housing' ? 'Shoulder plate (reamed holes) and far plate (tapped), side by side'
                    : standoffRing && id === 'housing' ? (pockets ? 'Two plates alike: standoff pockets with screw clearance holes' : 'Two plates alike: screw clearance holes for the standoffs')
                    : PART_BLURB[id]}
                  {p && id !== 'pins' && <>. Make {shoulder && id === 'housing' ? '1 + 1' : p.quantity}</>}.
                </span>
              </div>
              <Button
                variant="secondary"
                size="sm"
                icon="download"
                disabled={disabled}
                onClick={() => download(id)}
                aria-label={`Download ${name} as DXF`}
              >
                DXF
              </Button>
            </li>
          );
        })}
        <li className="dxf-part dxf-part-all">
          <div className="dxf-part-text">
            <strong className="dxf-part-name">All parts (one DXF)</strong>
            <span className="dxf-part-sub">Every part laid out without overlap, one layer each</span>
          </div>
          <Button variant="primary" size="sm" icon="download" disabled={disabled} onClick={() => download('all')}>
            All parts
          </Button>
        </li>
      </ul>

      {res.ok && info && second && (
        <p className="dxf-facts">
          {second.copy
            ? `Cut the disc twice. On assembly, turn the second one by ${parseFloat((second.turnDeg ?? 0).toFixed(3))}° (${second.turnPitches} hole pitch${second.turnPitches === 1 ? '' : 'es'}).`
            : `The second disc is not a copy of the first: with ${inputs.Zw} inner pins and ${inputs.Zp - 1} lobes, disc B has its holes turned by ${parseFloat(second.holeOffsetDeg.toFixed(3))}° (half a lobe).`}
        </p>
      )}

      {res.warnings.length > 0 && (
        <Notice kind="warning" title={res.warnings.length === 1 ? 'Check this before cutting' : 'Check these before cutting'}>
          <ul className="plain-list">
            {res.warnings.map((w) => <li key={w}>{u.text(w)}</li>)}
          </ul>
        </Notice>
      )}

      <Advanced label={`Clearances and outline detail${modified ? ' (changed)' : ''}`} remember="dxf.options">
        {res.ok && info && (
          <p className="section-note">
            The disc outline has {info.pointCount} points ({info.pointsPerLobe} per lobe), which keeps it within {u.fu('length', info.chordError, { dp: 3 })} of the true curve.
            It is offset {u.fu('length', info.profileOffset, { dp: u.prefs.length === 'in' ? 2 : 3 })} from the path of the pin centres. The files are ASCII DXF R12 with closed polylines and true circles, one layer per part.
          </p>
        )}
        <NumberField
          label="Profile clearance"
          symbol="c"
          quantity="length"
          value={tol.profileClearance}
          onChange={(v) => onTolerance?.({ profileClearance: v ?? 0 })}
          step={0.005}
          help={DXF_HELP.profileClearance}
          disabled={!onTolerance}
          error={tolErr.profileClearance}
          note={`Positive shrinks the disc (offset = rr + c). ${linked}`}
        />
        <NumberField
          label="Inner hole clearance"
          quantity="length"
          value={tol.innerHoleClearance}
          onChange={(v) => onTolerance?.({ innerHoleClearance: v ?? 0 })}
          step={0.005}
          help={DXF_HELP.innerHoleClearance}
          disabled={!onTolerance}
          error={tolErr.innerHoleClearance}
          note={`Diametral, on the ${inputs.Zw} inner pin holes. ${linked}`}
        />
        <FieldRow label="Outline resolution" help={DXF_HELP.resolution} stacked>
          <Segmented
            label="Outline resolution mode"
            size="sm"
            fullWidth
            value={opts.pointsPerLobe == null ? 'chord' : 'points'}
            onChange={(v) => patch({ pointsPerLobe: v === 'points' ? (info?.pointsPerLobe ?? 120) : null })}
            options={[{ value: 'points', label: 'Points per lobe' }, { value: 'chord', label: 'Max chord error' }]}
          />
        </FieldRow>
        {opts.pointsPerLobe != null ? (
          <NumberField
            label="Points per lobe"
            unit="pts"
            help={DXF_HELP.resolution}
            value={opts.pointsPerLobe}
            onChange={(v) => patch({ pointsPerLobe: v ?? 120 })}
            defaultValue={DEFAULT_EXPORT_OPTIONS.pointsPerLobe}
            step={10}
            error={fieldErrors.pointsPerLobe}
          />
        ) : (
          <NumberField
            label="Max chord error"
            quantity="length"
            help={DXF_HELP.resolution}
            value={opts.maxChordError}
            onChange={(v) => patch({ maxChordError: v ?? DEFAULT_EXPORT_OPTIONS.maxChordError })}
            defaultValue={DEFAULT_EXPORT_OPTIONS.maxChordError}
            step={0.001}
            error={fieldErrors.maxChordError}
          />
        )}
        <NumberField
          label="Disc bore clearance"
          quantity="length"
          value={opts.discHoleClearance}
          onChange={(v) => patch({ discHoleClearance: v ?? 0 })}
          defaultValue={DEFAULT_EXPORT_OPTIONS.discHoleClearance}
          step={0.01}
          help={DXF_HELP.discHoleClearance}
          error={fieldErrors.discHoleClearance}
        />
        <NumberField
          label="Pin hole clearance"
          quantity="length"
          value={2 * tol.holePlay}
          onChange={(v) => onTolerance?.({ holePlay: (v ?? 0) / 2 })}
          step={0.01}
          help={DXF_HELP.pinHoleClearance}
          disabled={!onTolerance}
          error={tolErr.holePlay}
          note={`Outer pin holes in the housing plates (and solid inner pins). Diametral = 2 × the bolt hole play (${tol.holePlay.toFixed(3)} mm radial). ${linked}`}
        />
        {bushing && (
          <NumberField
            label="Bushing bore clearance"
            quantity="length"
            value={2 * tol.bushingPlay}
            onChange={(v) => onTolerance?.({ bushingPlay: (v ?? 0) / 2 })}
            step={0.01}
            help={DXF_HELP.bushingBoreClearance}
            disabled={!onTolerance}
            error={tolErr.bushingPlay}
            note={`Bushing ID = bolt shank + this. Diametral = 2 × the bushing play (${tol.bushingPlay.toFixed(3)} mm radial). ${linked}`}
          />
        )}
        <NumberField
          label="Cam shaft diameter"
          quantity="length"
          value={opts.shaftDia}
          onChange={(v) => patch({ shaftDia: v ?? DEFAULT_EXPORT_OPTIONS.shaftDia })}
          defaultValue={DEFAULT_EXPORT_OPTIONS.shaftDia}
          step={0.5}
          help={DXF_HELP.shaftDia}
          error={fieldErrors.shaftDia}
        />
        <NumberField
          label="Bearing inner diameter"
          quantity="length"
          nullable
          value={opts.bearingBore}
          onChange={(v) => patch({ bearingBore: v })}
          defaultValue={null}
          step={0.5}
          placeholder="from catalog"
          help={DXF_HELP.bearingBore}
          error={fieldErrors.bearingBore}
        />
        <NumberField
          label="Output plate outline diameter"
          quantity="length"
          nullable
          value={opts.plateOutlineDia}
          onChange={(v) => patch({ plateOutlineDia: v })}
          defaultValue={null}
          step={1}
          placeholder="auto"
          help={DXF_HELP.plateOutline}
          error={fieldErrors.plateOutlineDia}
        />
        <div className="dxf-toggle">
          <label className="dxf-check">
            <input type="checkbox" checked={opts.housingCentreHole} onChange={(e) => patch({ housingCentreHole: e.target.checked })} />
            <span>Centre hole in housing plate</span>
          </label>
          <InfoTip help={DXF_HELP.housingCentre} label="housing centre hole" />
        </div>
        {opts.housingCentreHole && (
          <NumberField
            label="Housing centre hole diameter"
            quantity="length"
            help={DXF_HELP.housingCentre}
            value={opts.housingCentreDia}
            onChange={(v) => patch({ housingCentreDia: v ?? DEFAULT_EXPORT_OPTIONS.housingCentreDia })}
            defaultValue={DEFAULT_EXPORT_OPTIONS.housingCentreDia}
            step={1}
            error={fieldErrors.housingCentreDia}
          />
        )}
        <div className="dxf-toggle">
          <label className="dxf-check">
            <input type="checkbox" checked={opts.outputCentreHole} onChange={(e) => patch({ outputCentreHole: e.target.checked })} />
            <span>Centre hole in output / tie plate</span>
          </label>
          <InfoTip help={DXF_HELP.outputCentre} label="output plate centre hole" />
        </div>
        {opts.outputCentreHole && (
          <NumberField
            label="Output plate centre hole diameter"
            quantity="length"
            help={DXF_HELP.outputCentre}
            value={opts.outputCentreDia}
            onChange={(v) => patch({ outputCentreDia: v ?? DEFAULT_EXPORT_OPTIONS.outputCentreDia })}
            defaultValue={DEFAULT_EXPORT_OPTIONS.outputCentreDia}
            step={1}
            error={fieldErrors.outputCentreDia}
          />
        )}
        {integral && (
          <>
            <NumberField
              label="Ring housing mounting holes"
              help={DXF_HELP.housingHoles}
              value={opts.housingHoleCount}
              onChange={(v) => patch({ housingHoleCount: v ?? DEFAULT_EXPORT_OPTIONS.housingHoleCount })}
              defaultValue={DEFAULT_EXPORT_OPTIONS.housingHoleCount}
              step={1}
              error={fieldErrors.housingHoleCount}
            />
            <NumberField
              label="Mounting hole diameter"
              quantity="length"
              help={DXF_HELP.housingHoles}
              value={opts.housingHoleDia}
              onChange={(v) => patch({ housingHoleDia: v ?? DEFAULT_EXPORT_OPTIONS.housingHoleDia })}
              defaultValue={DEFAULT_EXPORT_OPTIONS.housingHoleDia}
              step={0.1}
              error={fieldErrors.housingHoleDia}
            />
          </>
        )}
        {pockets && (
          <NumberField
            label="Standoff pocket depth"
            quantity="length"
            help={DXF_HELP.standoffPocketDepth}
            value={opts.standoffPocketDepth ?? defaultPocketDepth(opts.units)}
            onChange={(v) => patch({ standoffPocketDepth: v ?? null })}
            defaultValue={defaultPocketDepth(opts.units)}
            step={0.1}
            error={fieldErrors.standoffPocketDepth}
          />
        )}
        {modified && (
          <div className="dxf-reset">
            <Button variant="ghost" size="sm" icon="reset" onClick={() => patch({ ...DEFAULT_EXPORT_OPTIONS, units: opts.units })}>
              Reset allowances
            </Button>
          </div>
        )}
      </Advanced>
    </Card>
  );
}
