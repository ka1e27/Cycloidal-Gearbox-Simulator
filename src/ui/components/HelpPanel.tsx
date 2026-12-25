// Help, as a dialog opened from the header: the four steps, how a cycloidal gearbox works (with a small model to turn by
// hand), the words the app uses in plain language, how to move the 3D arm, and the keys.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createGearboxModel, presetInputs } from '../../calc';
import { useStore } from '../store';
import { Icon } from './Icon';
import { OPEN_ASSUMPTIONS_EVENT, OPEN_HELP_EVENT } from './Header';
import { Button } from './primitives';
import { GUIDE_HINT, GUIDE_STEPS, guideKey } from './StartGuide';

const WORDS: { word: string; sym?: string; text: string }[] = [
  { word: 'Yaw, pitch, roll', text: 'How a joint moves. Yaw turns the arm left and right, pitch swings a link up and down, roll twists it about its own length.' },
  { word: 'Percent of its limit', text: 'How much of a part’s strength the load uses. Up to 85% is OK, up to 100% is near the limit, and over 100% the part is too weak.' },
  { word: 'Working torque', sym: 'T_req', text: 'The most the joint must deliver in normal use: arm straight out, while it speeds up.' },
  { word: 'Design torque', sym: 'T_des', text: 'The working torque times the service factor. The parts must survive it, so there is room for bumps and stalls.' },
  { word: 'Service factor', sym: 'SF', text: 'The safety margin on the torque. 1.5 means the parts must survive one and a half times the working torque.' },
  { word: 'Gear ratio', text: 'How many times the motor turns for one turn of the joint. A higher ratio gives more torque and less speed.' },
  { word: 'Pin circle', sym: 'D', text: 'The circle the outer pins stand on. It sets how big the gearbox is.' },
  { word: 'Eccentricity', sym: 'e', text: 'How far off-centre the motor’s cam is. More of it makes deeper lobes on the disc.' },
  { word: 'Outer pins and inner pins', text: 'The outer pins stand still in a ring in the housing, and the disc rolls inside them. The inner pins go through the holes of the disc and turn the output.' },
  { word: 'Contact fatigue', text: 'Pits that form in a surface after millions of turns under pressure. It decides how long a gearbox lasts.' },
  { word: 'Backlash', text: 'How far the joint can wiggle before the gearbox pushes back. It comes from clearances and machining errors.' },
  { word: 'DXF', text: 'A drawing file that laser cutters and CNC shops can use directly.' },
];
const MOVES: { do: string; get: string }[] = [
  { do: 'Drag a joint or its link', get: 'turns it; hold Shift for steps of 15°' },
  { do: 'Click a joint', get: 'opens its details' },
  { do: 'Drag the background', get: 'looks around; hold Shift to move the picture' },
  { do: 'Scroll or pinch', get: 'zooms' },
  { do: 'See inside the gearboxes', get: 'in the menu above the view: makes the covers clear, so you see the discs and pins turn' },
];
const KEYS: { keys: string; get: string }[] = [
  { keys: 'Ctrl + Z', get: 'undo the last change (Ctrl + Shift + Z: redo)' },
  { keys: '↑ ↓', get: 'next or previous joint in the list' },
  { keys: 'Alt + ↑ ↓', get: 'move the joint along the arm' },
  { keys: 'F2', get: 'rename the joint' },
  { keys: 'Delete', get: 'remove the joint' },
  { keys: '← →', get: 'switch between tabs' },
];

/** A gearbox to turn by hand: the motor's cam pushes the disc around the outer pins, and the disc creeps the other way. */
export function HowItWorks() {
  const model = useMemo(() => createGearboxModel(presetInputs('J2')), []);
  const [turns, setTurns] = useState(0.15);
  const id = useId();
  const theta = turns * 2 * Math.PI;
  const d = useMemo(() => model.drawingAt(theta, 360), [model, theta]);
  if (!d) return null;
  const Zc = model.inputs.Zp - 1;
  const Rp = model.inputs.D / 2;
  const R = Rp + model.inputs.rr * 2.2;
  const path = d.profile.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(2)} ${(-p.y).toFixed(2)}`).join('') + 'Z';
  // a mark on the disc, so its slow turn shows
  const a = -theta / Zc + Math.PI / 2;
  const mark = { x: d.center.x + Rp * 0.8 * Math.cos(a), y: d.center.y + Rp * 0.8 * Math.sin(a) };
  const num = (n: number, x: number, y: number) => (
    <g className="hw-num" key={n}>
      <circle cx={x} cy={-y} r={R * 0.066} /><text x={x} y={-y} fontSize={R * 0.09} textAnchor="middle" dominantBaseline="central">{n}</text>
    </g>
  );
  const pin = d.outerPins[2];
  const inner = d.innerPins[3];
  return (
    <div className="hw">
      <figure className="hw-fig">
        <svg viewBox={`${-R} ${-R} ${2 * R} ${2 * R}`} role="img" aria-label="Cycloidal gearbox: an off-centre cam in the middle, a lobed disc around it, a ring of fixed outer pins and inner pins through the holes of the disc">
          <circle className="disc-housing" cx={0} cy={0} r={Rp} />
          <path className="disc-profile" d={path} vectorEffect="non-scaling-stroke" />
          {d.innerHoles.map((h, i) => <circle key={`h${i}`} className="disc-hole" cx={h.x} cy={-h.y} r={h.r} vectorEffect="non-scaling-stroke" />)}
          {d.innerPins.map((q, i) => <circle key={`i${i}`} className="disc-inner-pin" cx={q.x} cy={-q.y} r={q.r} />)}
          {d.outerPins.map((q) => <circle key={q.index} className="disc-pin" cx={q.x} cy={-q.y} r={q.r} vectorEffect="non-scaling-stroke" />)}
          <circle className="hw-cam" cx={d.bore.x} cy={-d.bore.y} r={d.bore.r} vectorEffect="non-scaling-stroke" />
          <circle className="hw-shaft" cx={0} cy={0} r={d.bore.r * 0.3} vectorEffect="non-scaling-stroke" />
          <path className="hw-mark" d={`M${mark.x} ${-mark.y - R * 0.045} l${R * 0.04} ${R * 0.07} h${-R * 0.08} Z`} transform={`rotate(${(-(a - Math.PI / 2) * 180) / Math.PI} ${mark.x} ${-mark.y})`} />
          {num(1, d.bore.x + d.bore.r * 0.62 * Math.cos(theta), d.bore.y + d.bore.r * 0.62 * Math.sin(theta))}
          {num(2, d.center.x + Rp * 0.5 * Math.cos(-0.52), d.center.y + Rp * 0.5 * Math.sin(-0.52))}
          {num(3, pin.x * 1.09, pin.y * 1.09)}
          {num(4, inner.x * 0.8, inner.y * 0.8)}
        </svg>
        <label className="hw-turn" htmlFor={id}>
          <span>Turn the motor</span>
          <input id={id} type="range" min={0} max={4} step={0.01} value={turns} onChange={(e) => setTurns(Number(e.target.value))}
            aria-valuetext={`${turns.toFixed(1)} motor turns move the joint ${((turns / Zc) * 360).toFixed(0)} degrees`} />
          <span className="hw-read"><b className="mono">{turns.toFixed(1)}</b> motor turns move the joint <b className="mono">{((turns / Zc) * 360).toFixed(0)}°</b>. The triangle shows how slowly the disc turns.</span>
        </label>
      </figure>
      <ol className="hw-list">
        <li>The motor turns a <b>cam</b> that sits a little off-centre.</li>
        <li>The cam pushes a <b>disc</b> with rounded lobes around the inside of the ring.</li>
        <li>The <b>outer pins</b> stand still. There is one more pin than the disc has lobes, so each motor turn moves the disc on by just one lobe.</li>
        <li>The <b>inner pins</b> pass that slow, strong turn to the joint. Here {model.inputs.Zp} pins and {Zc} lobes make a ratio of {Zc}:1.</li>
      </ol>
    </div>
  );
}

export function HelpPanel() {
  const { dispatch } = useStore();
  const id = useId();
  const dlg = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => {
      const d = dlg.current;
      if (!d || d.open) return;
      opener.current = document.activeElement;
      setOpen(true);
      try { d.showModal(); } catch { d.setAttribute('open', ''); }
      d.scrollTop = 0;
    };
    window.addEventListener(OPEN_HELP_EVENT, on);
    return () => window.removeEventListener(OPEN_HELP_EVENT, on);
  }, []);
  const close = () => dlg.current?.close();
  return (
    <dialog ref={dlg} className="dialog assumptions-dlg help-dlg" id="help" aria-labelledby={`${id}-t`}
      onClose={() => { setOpen(false); (opener.current as HTMLElement | null)?.focus?.(); }}
      onClick={(e) => { if (e.target === dlg.current) close(); }}>
      <div className="assumptions-dlg-head">
        <h2 id={`${id}-t`} className="dialog-title">How this works</h2>
        <button type="button" className="icon-btn" aria-label="Close help" onClick={close}><Icon name="x" size={16} /></button>
      </div>
      {open && (
        <div className="help-body">
          <p className="help-intro">
            Describe a robot arm and the app works out the torque each joint must carry. It then checks whether the gearbox in
            each joint is strong enough, suggests a better one, and draws the parts to make it. Try anything you like: every
            change can be undone.
          </p>
          <section>
            <h3>The four steps</h3>
            <ol className="help-steps">
              {GUIDE_STEPS.map((s) => <li key={s.id}><b>{s.text}.</b> {s.title}</li>)}
            </ol>
            <Button size="sm" variant="secondary" onClick={() => {
              for (const s of GUIDE_STEPS) dispatch({ type: 'hint', key: guideKey(s.id), seen: false });
              dispatch({ type: 'hint', key: GUIDE_HINT, seen: false });
              dispatch({ type: 'hint', key: 'arm3d', seen: false });
              close();
            }}>Show the start guide again</Button>
          </section>
          <section>
            <h3>How a cycloidal gearbox works</h3>
            <HowItWorks />
          </section>
          <section>
            <h3>Words you will see</h3>
            <dl className="help-words">
              {WORDS.map((w) => (
                <div key={w.word}><dt>{w.word}{w.sym && <span className="row-sym">{w.sym}</span>}</dt><dd>{w.text}</dd></div>
              ))}
            </dl>
          </section>
          <div className="help-cols">
            <section>
              <h3>Moving the 3D arm</h3>
              <dl className="help-pairs">{MOVES.map((m) => <div key={m.do}><dt>{m.do}</dt><dd>{m.get}</dd></div>)}</dl>
            </section>
            <section>
              <h3>Keys</h3>
              <dl className="help-pairs">{KEYS.map((k) => <div key={k.keys}><dt><kbd>{k.keys}</kbd></dt><dd>{k.get}</dd></div>)}</dl>
            </section>
          </div>
          <p className="help-foot">
            The <span className="info-dot">i</span> next to an input or a check says what it is and what is typical.{' '}
            <button type="button" className="linkish" onClick={() => { close(); window.dispatchEvent(new Event(OPEN_ASSUMPTIONS_EVENT)); }}>
              What the calculation assumes and leaves out
            </button>
          </p>
        </div>
      )}
    </dialog>
  );
}
