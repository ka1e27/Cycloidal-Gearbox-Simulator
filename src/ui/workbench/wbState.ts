// Workbench layout state (CLAUDE.md Addition 10): what is selected, which stage tab shows, which inspector sections are
// open, the inspector width and the drawers. Display only: it is saved with the session but never exported.
// Pure TypeScript (no React), so it is easy to test.

import type { HelpEntry } from '../help';

/** The stage tabs, left to right. */
export type StageTab = '3d' | 'schematic' | 'disc' | 'summary';
export const STAGE_TABS: { id: StageTab; label: string }[] = [
  { id: '3d', label: '3D arm' },
  { id: 'schematic', label: 'Schematic' },
  { id: 'disc', label: 'Disc' },
  { id: 'summary', label: 'Summary' },
];

/** Inspector sections. The first ten are a joint's (or Custom's); the last three are the Arm item's. */
export type SectionId =
  | 'joint' | 'motor' | 'loads' | 'design' | 'checks' | 'tolerance' | 'disc' | 'solver' | 'advisor' | 'dxf'
  | 'armSettings' | 'armTorques' | 'armSlop';
export const SECTION_IDS: readonly SectionId[] = [
  'joint', 'motor', 'loads', 'design', 'checks', 'tolerance', 'disc', 'solver', 'advisor', 'dxf', 'armSettings', 'armTorques', 'armSlop',
];

export interface SectionMeta {
  id: SectionId;
  title: string;
  /** Chip text in the jump bar */
  chip: string;
  /** What the section is for, in one short line (shown while it is closed) */
  desc: string;
  /** One sentence for the (i) */
  help: HelpEntry;
}

export const SECTION_META: Record<SectionId, SectionMeta> = {
  joint: { id: 'joint', title: 'Joint & link', chip: 'Joint', desc: 'Its mass, link length and type', help: { what: 'The joint’s own mass, the link to the next joint, its acceleration, the pose angle and limits, and manual torque overrides.' } },
  motor: { id: 'motor', title: 'Motor & ratio', chip: 'Motor', desc: 'The gear ratio your motor needs', help: { what: 'Enter the motor (or servo) ratings to get the gear ratio this joint needs and apply it to the gearbox in one click.' } },
  loads: { id: 'loads', title: 'Loads', chip: 'Loads', desc: 'The torque this gearbox must carry', help: { what: 'The torque this joint must carry (from the arm model or typed by you) and the loads on its output bearing.' } },
  design: { id: 'design', title: 'Gearbox design', chip: 'Design', desc: 'Size, pins, discs and materials', help: { what: 'Geometry, materials, bearing and load factors of this cycloidal gearbox; every check updates as you type.' } },
  checks: { id: 'checks', title: 'Checks', chip: 'Checks', desc: 'Is every part strong enough?', help: { what: 'Every check with its value, its limit and how much of that limit it uses, plus the key numbers of the current design.' } },
  tolerance: { id: 'tolerance', title: 'Tolerances & backlash', chip: 'Tolerances', desc: 'The play your machining leaves', help: { what: 'Enter your machining errors and clearances: the backlash (play) at the output, whether the disc can bind, how unevenly the pins share the load (Kc), the stiffness and the slop at the tool tip.' } },
  disc: { id: 'disc', title: 'Disc & charts', chip: 'Disc', desc: 'Watch the disc turn', help: { what: 'The disc as the motor turns, with the force on each pin. The large view adds two charts: the force on every pin, and the contact pressure over a full turn.' } },
  solver: { id: 'solver', title: 'Min-size solver', chip: 'Solver', desc: 'The smallest pin circle that holds', help: { what: 'Sweeps D and K1 for the smallest pin circle whose contact checks pass, keeping everything else as it is.' } },
  advisor: { id: 'advisor', title: 'Design Advisor', chip: 'Advisor', desc: 'Finds the smallest gearbox that passes', help: { what: 'Searches every free design variable for the smallest housing that keeps every check under the target, then lets you apply it.' } },
  dxf: { id: 'dxf', title: 'Export DXF', chip: 'DXF', desc: 'Files to cut the parts', help: { what: 'Download manufacturing DXFs of the disc, housing, output plate, cam and pins for the current design.' } },
  armSettings: { id: 'armSettings', title: 'Arm settings', chip: 'Settings', desc: 'Payload, safety factor and totals', help: { what: 'Payload, service factor and the minimum design torque, which apply to every joint, plus the arm totals.' } },
  armTorques: { id: 'armTorques', title: 'Torque table', chip: 'Torques', desc: 'Every joint side by side', help: { what: 'The worst-case torque and output-bearing loads of every joint side by side.' } },
  armSlop: { id: 'armSlop', title: 'Tip slop', chip: 'Tip slop', desc: 'How far the tool tip can move', help: { what: 'How far the tool tip can move because of each gearbox’s backlash and twist under load, joint by joint and for the whole arm.' } },
};

/**
 * Sections per kind of selection, top to bottom. The essentials come first; the specialist tools sit in a "More tools"
 * group under them (closed on a first visit, so a newcomer sees what matters first).
 */
export const CYCLOIDAL_SECTIONS: readonly SectionId[] = ['joint', 'loads', 'design', 'checks', 'advisor', 'motor', 'tolerance', 'disc', 'solver', 'dxf'];
export const SERVO_SECTIONS: readonly SectionId[] = ['joint', 'motor', 'loads'];
export const CUSTOM_SECTIONS: readonly SectionId[] = ['design', 'checks', 'advisor', 'tolerance', 'disc', 'solver', 'dxf'];
export const MORE_SECTIONS: readonly SectionId[] = ['motor', 'tolerance', 'disc', 'solver', 'dxf'];
/** A servo has no gear ratio and no gearbox, so its sections say what they are for a servo. */
const SERVO_META: Partial<Record<SectionId, Partial<SectionMeta>>> = {
  motor: { title: 'Servo ratings', chip: 'Servo', desc: 'Its torque, to check it is strong enough', help: { what: 'The servo’s own torque ratings, checked against the torque this joint needs. A direct-drive servo has no gear ratio to choose.' } },
  loads: { desc: 'The torque this servo must hold', help: { what: 'The torque this joint needs from its servo, from the arm model or typed by you.' } },
};
/** Title, chip, description and help of a section in the list it is shown in. */
export const sectionMeta = (id: SectionId, sections: readonly SectionId[]): SectionMeta => (
  sections === SERVO_SECTIONS && SERVO_META[id] ? { ...SECTION_META[id], ...SERVO_META[id] } : SECTION_META[id]
);
/** True when a section sits in the "More tools" group (a servo's motor section is one of its essentials). */
export const inMore = (id: SectionId, sections: readonly SectionId[]): boolean => sections !== SERVO_SECTIONS && MORE_SECTIONS.includes(id);
export const ARM_SECTIONS: readonly SectionId[] = ['armSettings', 'armTorques', 'armSlop'];

/** The section that holds the value a gearbox error is about. The Custom gearbox has its torques under Gearbox design. */
export const sectionOfError = (msg: string, slot: string): SectionId => (/^T_(req|des) /.test(msg) && slot !== 'custom' ? 'loads' : 'design');

export type MobileTab = 'view' | 'details' | 'summary';

export interface WorkbenchState {
  /** 'arm', 'custom' or a joint id (any joint, servo included) */
  sel: string;
  stage: StageTab;
  /**
   * The arm view to go back to: picking the Custom gearbox (which is not on the arm) shows its disc instead, until an arm
   * item is picked again or the user changes the view.
   */
  backTo: '3d' | 'schematic' | null;
  /** Open sections; missing = closed */
  open: Partial<Record<SectionId, boolean>>;
  /** The "More tools" group is unfolded */
  more: boolean;
  /** The checks also show how each limit is worked out */
  formulas: boolean;
  /** Inspector width, px */
  inspW: number;
  railCollapsed: boolean;
  /** Pose-loads drawer under the 3D view */
  drawer: boolean;
  /** Narrow screens: which bottom tab shows */
  mobile: MobileTab;
}

export const INSP_MIN = 340;
export const INSP_MAX = 720;
export const INSP_DEFAULT = 420;

export const defaultWorkbench = (): WorkbenchState => ({
  sel: 'J2',
  stage: '3d',
  backTo: null,
  // a joint starts as its status card and a short list of closed sections, each saying what it is for
  open: { armSettings: true },
  more: false,
  formulas: false,
  inspW: INSP_DEFAULT,
  railCollapsed: false,
  drawer: false,
  mobile: 'view',
});

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isStage = (x: unknown): x is StageTab => x === '3d' || x === 'schematic' || x === 'disc' || x === 'summary';
const isSection = (x: unknown): x is SectionId => typeof x === 'string' && (SECTION_IDS as readonly string[]).includes(x);

/** Safe workbench state from anything. The selection is checked against the arm later (reconcileSession). */
export function normalizeWorkbench(raw: unknown, base: WorkbenchState = defaultWorkbench()): WorkbenchState {
  if (!isObj(raw)) return base;
  const out: WorkbenchState = { ...base, open: { ...base.open } };
  if (typeof raw.sel === 'string' && raw.sel.length > 0 && raw.sel.length <= 32) out.sel = raw.sel;
  if (isStage(raw.stage)) out.stage = raw.stage;
  if (raw.backTo === '3d' || raw.backTo === 'schematic') out.backTo = raw.backTo;
  if (isObj(raw.open)) {
    const open: Partial<Record<SectionId, boolean>> = {};
    for (const [k, v] of Object.entries(raw.open)) if (isSection(k) && typeof v === 'boolean') open[k] = v;
    out.open = open;
    // sessions from before the group: unfolded when one of its sections is open
    out.more = MORE_SECTIONS.some((k) => open[k]);
  }
  if (typeof raw.more === 'boolean') out.more = raw.more;
  if (typeof raw.formulas === 'boolean') out.formulas = raw.formulas;
  if (typeof raw.inspW === 'number' && Number.isFinite(raw.inspW)) out.inspW = Math.round(Math.min(INSP_MAX, Math.max(INSP_MIN, raw.inspW)));
  if (typeof raw.railCollapsed === 'boolean') out.railCollapsed = raw.railCollapsed;
  if (typeof raw.drawer === 'boolean') out.drawer = raw.drawer;
  if (raw.mobile === 'view' || raw.mobile === 'details' || raw.mobile === 'summary') out.mobile = raw.mobile;
  return out;
}

/**
 * Sessions saved before the workbench had a `step` (1 Arm & Loads, 2 Gearbox, 3 Design Advisor, 4 All Joints) and a
 * selected gearbox slot. Map them onto the place that now holds the same content.
 */
export function workbenchFromStep(step: unknown, selected: string): WorkbenchState {
  const w = defaultWorkbench();
  if (step === 1) return { ...w, sel: 'arm', stage: '3d' };
  if (step === 2) return { ...w, sel: selected, open: { ...w.open, design: true, checks: true } };
  if (step === 3) return { ...w, sel: selected, open: { ...w.open, advisor: true } };
  if (step === 4) return { ...w, sel: selected, stage: 'summary', mobile: 'summary' };
  return { ...w, sel: selected };
}

// ---------------------------------------------------------------------------
// URL hash: #/arm, #/custom[/section], #/joint/<id>[/section], #/summary
// ---------------------------------------------------------------------------

export interface HashTarget { sel?: string; section?: SectionId; stage?: StageTab }

export function parseHash(hash: string): HashTarget | null {
  const h = hash.replace(/^#\/?/, '');
  if (!h) return null;
  const parts = h.split('/').map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  if (parts[0] === 'summary') return { stage: 'summary' };
  if (parts[0] === 'arm') return { sel: 'arm' };
  if (parts[0] === 'custom') return { sel: 'custom', section: isSection(parts[1]) ? parts[1] : undefined };
  if (parts[0] === 'joint' && parts[1] && parts[1].length <= 32) return { sel: parts[1], section: isSection(parts[2]) ? parts[2] : undefined };
  return null;
}

export function formatHash(sel: string, section?: SectionId | null): string {
  const base = sel === 'arm' ? '#/arm' : sel === 'custom' ? '#/custom' : `#/joint/${encodeURIComponent(sel)}`;
  return section && sel !== 'arm' ? `${base}/${section}` : base;
}
