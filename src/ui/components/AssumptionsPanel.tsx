import { useEffect, useId, useRef } from 'react';
import { BEARING_NOTE, SUPPLIER_DATA_NOTE } from '../../calc';
import { Icon } from './Icon';
import { OPEN_ASSUMPTIONS_EVENT } from './Header';
import { INNER_PIN_SUPPORT_OPTIONS } from '../screens/GearboxInputsPanel';
import { useU } from '../store';

const GROUPS: { title: string; items: string[] }[] = [
  {
    title: 'Gearbox model',
    items: [
      'The force on each pin assumes rigid parts without play, multiplied by the load concentration Kc. Real load sharing depends on manufacturing tolerance and run-in.',
      'Kc = 2 and the aluminum contact-fatigue limit are engineering judgment. Contact-fatigue data for 6061 is sparse, so treat results near the life limit as marginal.',
      'The two-disc share of 0.55 is a standard approximation.',
      'Hard anodizing improves wear, not subsurface fatigue. It is not modeled.',
      'Bushing-on-bolt friction, pin rotation, disc tilt, thermal effects and dynamic impact are not modeled. The TMC2209 current limit should cap motor torque near T_des.',
      'Contact length assumes the full disc thickness bears on each pin.',
      `Inner pin bending: the pins are beams fixed at the output face (recessed and bolted). With the default support their far ends are bolted to one free-floating rigid tie ring, so the tips cannot tilt and move only as the ring moves (two translations and a rotation). Each disc loads the pins that carry its torque, at its mid-thickness, with the rigid-body sine-law force; a second disc is 180° out of phase, so it loads the other half of the pins, in the opposite direction (both discs drive the output the same way). The peak moment over the input revolution, all pins and all sections is the check, scaled by Kc. “${INNER_PIN_SUPPORT_OPTIONS.ringPinned.label}” lets the tips tilt; “${INNER_PIN_SUPPORT_OPTIONS.cantilever.label}” bends each pin on its own (force × arm). The older rule of thumb, half the cantilever stress with a tie ring, is not used. Ring and pin compliance, bolt-joint slip and the bore of a recessed pin are not modeled.`,
      'The default yaw and roll torques are estimates until link masses come from CAD.',
    ],
  },
  {
    title: 'Materials and parts',
    items: [
      SUPPLIER_DATA_NOTE,
      'PETG and PLA are printed polymers: they creep under sustained load, soften with friction heat (PLA near 60 °C) and are weaker across layers. The Hertz limits are only a rough screen for them.',
      'For solid pins the bending limits are min(0.4 · Sy, σf) for outer pins and min(0.5 · Sy, σf) for inner pins. Steel bolts and standoffs use 0.4 · and 0.5 · their yield strength.',
      'Machined (integral) ring: the teeth are half-round bumps of radius rr on the pin circle, cut into the housing; the wall (root circle) sits at the disc\u2019s farthest reach D/2 + 2e − rr plus the root clearance. Ring contact uses the same Hertz model with the disc/housing pair. The tooth root check treats the stretch of tooth in front of one disc (as long as the disc is thick) as a short cantilever, loaded by the peak ring force of that disc at the tooth height (conservative), bending plus shear at the base chord against min(0.4 · Sy, σf) of the housing; the fillets that widen the base are ignored. The tool-fillet check sweeps the disc profile through the reference input angles and measures the gap to the end-mill fillets. Sliding friction, wear and galling are not modeled: grease the teeth and expect an efficiency of about 0.75 to 0.8.',
      BEARING_NOTE,
      'Disc mass is the profile area minus the centre bore and inner holes, times thickness and density, times the number of discs.',
    ],
  },
  {
    title: 'Arm load model',
    items: [
      'The default masses and lengths are placeholders until CAD masses exist. They were chosen to give working torques close to 5.85 N·m at J2 and 2.25 N·m at J3.',
      'The arm is an ordered list of 1 to 8 joints, each a base yaw, a pitch or a roll, driven by a cycloidal gearbox or a direct-drive servo. Joint masses are lumped at the joint centres; links are uniform rods with their centre of mass at the midpoint.',
      'Every torque uses the worst gravity pose, whichever pose the drawing shows: links before the first pitch joint are a vertical column on the base axis, and from the first pitch joint on every link is straight out horizontally.',
      'Dynamic torque is α · I about the joint axis with the same α for everything outboard. Friction, payload swing, shocks and cable forces are ignored.',
      'A roll joint treats everything up to the next joint that is not a roll as lying on the roll axis. Everything beyond that joint is bent 90°, perpendicular to the axis, so its lever is its distance from that joint. A roll with nothing off its axis downstream (a roll at the tip) has no gravity or inertia torque; use a manual torque if your tool is off-axis. A roll that comes before the first pitch joint uses the same rule, which is conservative because its axis is vertical.',
      'A base yaw with no pitch joint upstream keeps a vertical axis: no gravity torque, only α · I_z with the arm straight out. A yaw that comes after a pitch joint could be tilted horizontal, so its gravity torque is counted like a pitch joint (worst case), and its bearing loads include the radial worst case.',
      'A servo joint is a direct drive: the app reports the torque it must deliver, with no T_des floor and no bearing loads, and does not check a gearbox for it.',
      'Output-bearing loads are information for sizing the joint bearing or housing, not pass/fail checks. The gravity torque about the axis goes through the gearbox; it is not the tilting moment on the bearing.',
      'Yaw (vertical axis): the outboard weight is an axial thrust, and its horizontal reach gives an overturning moment. Pitch (horizontal axis): radial load = outboard weight, tilting moment = radial load × the link offset from the output bearing along the axis (an input, default 15 mm). Roll: radial load = outboard weight, tilting moment = Σ m·g × axial distance along the roll axis with everything straight out, the worse pose for the bearing. A servo has none.',
    ],
  },
];

/** Assumptions and limitations, as a modal dialog opened from the header (or the session menu). */
export function AssumptionsPanel() {
  const u = useU();
  const id = useId();
  const dlg = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    const on = () => {
      const d = dlg.current;
      if (!d || d.open) return;
      opener.current = document.activeElement;
      try { d.showModal(); } catch { d.setAttribute('open', ''); }
    };
    window.addEventListener(OPEN_ASSUMPTIONS_EVENT, on);
    return () => window.removeEventListener(OPEN_ASSUMPTIONS_EVENT, on);
  }, []);

  const close = () => dlg.current?.close();

  return (
    <dialog ref={dlg} className="dialog assumptions-dlg" id="assumptions" aria-labelledby={`${id}-t`}
      onClose={() => { (opener.current as HTMLElement | null)?.focus?.(); }}
      onClick={(e) => { if (e.target === dlg.current) close(); }}>
      <div className="assumptions-dlg-head">
        <h2 id={`${id}-t`} className="dialog-title">Assumptions and limitations</h2>
        <button type="button" className="icon-btn" aria-label="Close assumptions" onClick={close}><Icon name="x" size={16} /></button>
      </div>
      <div className="assumptions-grid">
        {GROUPS.map((g) => (
          <div key={g.title}>
            <h3 className="assumptions-group">{g.title}</h3>
            <ul>
              {g.items.map((t) => (
                <li key={t}>{u.text(t)}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="app-foot">
        Static calculator: everything runs in your browser and nothing is sent anywhere. Results are engineering estimates, not a substitute for testing.
      </p>
    </dialog>
  );
}
