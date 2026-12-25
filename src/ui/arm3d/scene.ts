// Renderer of the 3D arm model (three.js, loaded on demand). It draws with the same orthographic camera as the overlay on top
// of it, so labels, marks and drag areas sit exactly on the model. It draws only when asked: no animation loop of its own.
import {
  BackSide, BufferAttribute, BufferGeometry, Color, ConeGeometry, DirectionalLight, DynamicDrawUsage, Group, Matrix4, Mesh, MeshBasicMaterial,
  MeshPhysicalMaterial, MeshStandardMaterial, NeutralToneMapping, OrthographicCamera, PCFShadowMap, PlaneGeometry, PMREMGenerator, Scene, ShaderMaterial,
  ShadowMaterial, SphereGeometry, TorusGeometry, Vector3, WebGLRenderer, type Material, type WebGLRenderTarget,
} from 'three';
import { cross, type Frame, type V3 } from '../viz/view3d';
import { buildArm, type DiscPart } from './build';
import type { Buf, Place } from './mesher';
import { discPose, type ArmPlan, type BodyFrame } from './plan';

/** Everything about the picture that is not the camera or the pose. */
export interface Look {
  theme: 'light' | 'dark';
  /** Colour of each joint's housing rim (its load in this pose), CSS colours */
  joints: string[];
  /** Colour of link i at a fraction t of its length */
  link: (i: number, t: number) => string;
  /** Index of the joint under the pointer or being turned, or -1 */
  hot: number;
  /** Covers in front of the discs are see-through */
  inside: boolean;
  grid: { step: number; half: number; line: string };
}
/** A ring with two arrowheads that shows how a joint turns: centre, axis, the direction of its middle, radius and line width (mm). */
export interface TurnRing { c: V3; a: V3; mid: V3; r: number; w: number; color: string }

/** Colour in the light and in the dark theme, metalness, roughness. The discs are blue so they stand out from the housing. */
export const PAINT: Record<string, readonly [string, string, number, number]> = {
  plate: ['#d3d7dc', '#c3c8cf', 0.95, 0.36],
  steel: ['#b4bac2', '#aab1ba', 1, 0.24],
  bushing: ['#c2c7ce', '#b9bfc8', 1, 0.22],
  plastic: ['#e4e1d8', '#d2cfc6', 0, 0.6],
  bolt: ['#2b2d32', '#3a3d44', 0.7, 0.42],
  bracket: ['#4b525d', '#59616d', 0.25, 0.5],
  motor: ['#1f2126', '#2b2e35', 0.4, 0.5],
  bell: ['#a9afb8', '#9aa1ab', 0.9, 0.42],
  servo: ['#25272c', '#33363d', 0.1, 0.5],
  rubber: ['#1a1b1e', '#26282c', 0, 0.9],
  payload: ['#98a0ab', '#8f98a4', 0.9, 0.38],
  'disc-aluminium': ['#5a93d6', '#5a93d6', 0.75, 0.34],
  'disc-steel': ['#5f7da6', '#5f7da6', 0.95, 0.3],
  'disc-plastic': ['#6ea3e0', '#6ea3e0', 0, 0.55],
};

const matrixOf = (p: Place): Matrix4 => new Matrix4().set(
  p.x[0], p.y[0], p.z[0], p.o[0], p.x[1], p.y[1], p.z[1], p.o[1], p.x[2], p.y[2], p.z[2], p.o[2], 0, 0, 0, 1,
);
const vec = (v: V3) => new Vector3(v[0], v[1], v[2]);

function geometryOf(b: Buf, name: string): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(b.pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(b.nor), 3));
  const n = b.pos.length / 3;
  g.setIndex(new BufferAttribute(n > 65535 ? new Uint32Array(b.idx) : new Uint16Array(b.idx), 1));
  if (name === 'tube') g.setAttribute('color', new BufferAttribute(new Float32Array(n * 3).fill(1), 3).setUsage(DynamicDrawUsage)); // see setLook
  else if (name.endsWith('*')) {
    // how a cover looks when it is see-through: clear faces with visible edges, like glass
    const c = new Float32Array(n * 4).fill(1);
    for (let i = 0; i < n; i++) c[4 * i + 3] = 0.1 + 0.45 * b.t[i];
    g.setAttribute('color', new BufferAttribute(c, 4));
  }
  return g;
}

export class ArmScene {
  readonly canvas = document.createElement('canvas');
  /** The browser took the graphics context away: this scene cannot draw any more */
  onLost: (() => void) | null = null;
  private readonly gl: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly cam = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
  private readonly env: WebGLRenderTarget;
  private readonly sun = new DirectionalLight('#ffffff');
  private readonly root = new Group();
  private readonly mats = new Map<string, MeshStandardMaterial>();
  private readonly status: MeshStandardMaterial[] = [];
  private readonly ground = new Mesh(new PlaneGeometry(2, 2), gridMaterial());
  private readonly shade = new Mesh(new PlaneGeometry(2, 2), new ShadowMaterial({ depthWrite: false }));
  private readonly ring = new Group();
  private readonly ringPaint = new MeshBasicMaterial({ toneMapped: false });
  private readonly glass = new MeshStandardMaterial({ vertexColors: true, transparent: true, depthWrite: false }); // see warmUp
  private bodies: Group[] = [];
  private discs: { part: DiscPart; mesh: Group; at: Matrix4 }[] = [];
  private tubes: { link: number; mesh: Mesh; t: number[] }[] = [];
  private plan: ArmPlan | null = null;
  private view = { W: 0, H: 0, ratio: 0 };

  /** Throws when the browser cannot give a WebGL context. */
  constructor() {
    this.canvas.addEventListener('webglcontextlost', () => this.onLost?.());
    this.gl = new WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.gl.toneMapping = NeutralToneMapping;
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = PCFShadowMap;
    this.gl.shadowMap.autoUpdate = false; // only a new pose or look changes the shadows, not the camera
    this.gl.setClearColor(0x000000, 0);
    const pm = new PMREMGenerator(this.gl);
    const light = studio();
    this.env = pm.fromScene(light, 0.02);
    pm.dispose();
    discard(light);
    this.scene.environment = this.env.texture;
    this.sun.castShadow = true;
    // a phone redraws a smaller shadow map in time while a joint is turned, and its screen shows no difference
    const px = window.matchMedia('(pointer: coarse)').matches ? 2048 : 4096;
    this.sun.shadow.mapSize.set(px, px);
    this.sun.shadow.radius = 2;
    this.cam.matrixAutoUpdate = false;
    this.ground.renderOrder = -2;
    this.shade.renderOrder = -1;
    this.shade.receiveShadow = true;
    this.ring.matrixAutoUpdate = false;
    this.ring.visible = false;
    this.scene.add(this.root, this.sun, this.sun.target, this.ground, this.shade, this.ring);
  }

  private mat(name: string): MeshStandardMaterial {
    let m = this.mats.get(name);
    if (!m) {
      // the tubes are painted: a clear coat gives them a sharp highlight without changing their colour
      m = name.startsWith('tube') ? new MeshPhysicalMaterial({ vertexColors: true, metalness: 0, roughness: 0.5, clearcoat: 0.7, clearcoatRoughness: 0.18 }) : new MeshStandardMaterial();
      this.mats.set(name, m);
    }
    return m;
  }

  /**
   * Get the graphics card ready in the background. The first picture needs every kind of material at once, which would hold
   * up the page for a moment (longer on a slow computer). Materials of one kind share what is prepared here.
   */
  async warmUp(): Promise<void> {
    const speck: Buf = { pos: [0, 0, 0, 1, 0, 0, 0, 1, 0], nor: [0, 0, 1, 0, 0, 1, 0, 0, 1], idx: [0, 1, 2], t: [0, 0, 0] };
    for (const [name, m] of [['plate', this.mat('plate')], ['tube', this.mat('tube0')], ['plate*', this.glass]] as const) this.root.add(new Mesh(geometryOf(speck, name), m));
    this.ring.add(new Mesh(geometryOf(speck, 'plate'), this.ringPaint));
    // (a browser that cannot do this in the background prepares it at once)
    if (this.gl.extensions.has('KHR_parallel_shader_compile')) await Promise.race([this.gl.compileAsync(this.scene, this.cam), new Promise((go) => { window.setTimeout(go, 6000); })]);
    else this.gl.compile(this.scene, this.cam);
    this.clear();
  }

  /** Replace the arm. Needs a new pose and look before it is drawn. */
  setArm(plan: ArmPlan): void {
    this.clear();
    this.plan = plan;
    const parts = buildArm(plan);
    const add = (to: Group, bufs: Map<string, Buf>, body: number) => {
      for (const [name, buf] of bufs) {
        if (!buf.idx.length) continue;
        let material: Material;
        if (name === 'status') material = this.status[body] ??= new MeshStandardMaterial({ metalness: 0.45, roughness: 0.36 });
        else if (name === 'tube') material = this.mat(`tube${body - 1}`);
        else material = this.mat(name);
        const mesh = new Mesh(geometryOf(buf, name), material);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        if (name === 'tube') this.tubes.push({ link: body - 1, mesh, t: buf.t });
        to.add(mesh);
      }
    };
    this.bodies = parts.bodies.map((bufs, i) => {
      const g = new Group();
      g.matrixAutoUpdate = false;
      add(g, bufs, i);
      this.root.add(g);
      return g;
    });
    this.discs = parts.discs.map((part) => {
      const g = new Group();
      g.matrixAutoUpdate = false;
      add(g, part.bufs, part.joint);
      this.bodies[part.joint].add(g);
      return { part, mesh: g, at: matrixOf(part.place) };
    });
  }

  private clear(): void {
    discard(this.root, false);
    this.root.clear();
    this.bodies = [];
    this.discs = [];
    this.tubes = [];
    this.plan = null;
  }

  setPose(frames: BodyFrame[], anglesDeg: readonly number[]): void {
    const plan = this.plan;
    if (!plan) return;
    this.bodies.forEach((g, i) => {
      const { R, o } = frames[i];
      g.matrix.set(R[0], R[1], R[2], o[0], R[3], R[4], R[5], o[1], R[6], R[7], R[8], o[2], 0, 0, 0, 1);
      g.matrixWorldNeedsUpdate = true;
    });
    const spin = new Matrix4();
    for (const { part, mesh, at } of this.discs) {
      const p = discPose(plan.joints[part.joint].gear!, ((anglesDeg[part.joint] || 0) * Math.PI) / 180, part.k);
      spin.makeRotationZ(p.turn).setPosition(p.x, p.y, 0);
      mesh.matrix.multiplyMatrices(at, spin);
      mesh.matrixWorldNeedsUpdate = true;
    }
    this.gl.shadowMap.needsUpdate = true;
  }

  setLook(look: Look): void {
    const plan = this.plan;
    if (!plan) return;
    const dark = look.theme === 'dark';
    this.scene.environmentIntensity = dark ? 0.62 : 0.78;
    this.sun.intensity = dark ? 1.7 : 2.1;
    this.shade.material.opacity = dark ? 0.42 : 0.2;
    for (const [name, m] of this.mats) {
      if (name.startsWith('tube')) {
        m.emissive.set(look.hot === Number(name.slice(4)) ? '#ffffff' : '#000000');
        m.emissiveIntensity = 0.14;
        continue;
      }
      const cover = name.endsWith('*');
      const p = PAINT[cover ? name.slice(0, -1) : name];
      m.color.set(p[dark ? 1 : 0]);
      m.metalness = p[2];
      m.roughness = p[3];
      const ghost = cover && look.inside;
      if (m.transparent !== ghost) {
        m.transparent = m.vertexColors = ghost;
        m.depthWrite = !ghost;
        m.needsUpdate = true;
      }
    }
    this.root.traverse((o) => { if (o instanceof Mesh) o.castShadow = !(o.material as Material).transparent; });
    // the joint in use lights up in its own colour: another hue would read as another load
    this.status.forEach((m, i) => {
      m.color.set(look.joints[i] ?? '#888888');
      m.emissive.set(look.joints[i] ?? '#000000');
      m.emissiveIntensity = look.hot === i ? 0.4 : dark ? 0.12 : 0.06;
    });
    const c = new Color();
    for (const { link, mesh, t } of this.tubes) {
      const a = mesh.geometry.getAttribute('color') as BufferAttribute;
      let last = NaN;
      for (let k = 0; k < t.length; k++) {
        if (t[k] !== last) { c.set(look.link(link, t[k])); last = t[k]; }
        a.setXYZ(k, c.r, c.g, c.b);
      }
      a.needsUpdate = true;
    }
    const { step, half, line } = look.grid;
    const u = this.ground.material.uniforms;
    u.uStep.value = step;
    u.uHalf.value = half;
    (u.uColor.value as Color).set(line);
    this.ground.scale.set(half, half, 1);
    this.ground.position.set(0, 0, plan.base.z);
    this.shade.scale.set(half * 1.6, half * 1.6, 1);
    this.shade.position.set(0, 0, plan.base.z - 0.05);
    this.gl.shadowMap.needsUpdate = true;
  }

  /** Show how a joint turns, or nothing. */
  setRing(q: TurnRing | null): void {
    this.ring.visible = !!q;
    if (!q) return;
    this.ringPaint.color.set(q.color);
    discard(this.ring, false);
    this.ring.clear();
    const end = (145 * Math.PI) / 180; // 290 degrees, open at the bottom of the screen
    const arc = new Mesh(new TorusGeometry(q.r, q.w / 2, 8, 72, 2 * end), this.ringPaint);
    arc.rotation.z = -end;
    this.ring.add(arc);
    for (const s of [1, -1]) {
      const head = new Mesh(new ConeGeometry(q.w * 1.6, q.w * 3.4, 16), this.ringPaint);
      const a = s * end;
      head.position.set(q.r * Math.cos(a) - s * Math.sin(a) * q.w, q.r * Math.sin(a) + s * Math.cos(a) * q.w, 0);
      head.rotation.z = s > 0 ? a : a + Math.PI; // a cone points along +y: along the ring here, away from its middle
      this.ring.add(head);
    }
    this.ring.matrix.copy(matrixOf({ o: q.c, x: q.mid, y: cross(q.a, q.mid), z: q.a }));
    this.ring.matrixWorldNeedsUpdate = true;
  }

  render(f: Frame, W: number, H: number, ratio: number): void {
    const plan = this.plan;
    if (!plan || !(W > 0) || !(H > 0)) return;
    if (this.view.W !== W || this.view.H !== H || this.view.ratio !== ratio) {
      this.view = { W, H, ratio };
      this.gl.setPixelRatio(ratio);
      this.gl.setSize(W, H);
    }
    // the overlay's camera (see `project` in view3d.ts): f.ox, f.oy is where the world origin lies on the screen
    const far = plan.size * 6 + 2000;
    const { right, up, toward } = f.b;
    this.cam.matrix.makeBasis(vec(right), vec(up), vec(toward)).setPosition(vec(toward).multiplyScalar(far / 2));
    this.cam.matrixWorldNeedsUpdate = true;
    this.cam.left = -f.ox / f.scale;
    this.cam.right = (W - f.ox) / f.scale;
    this.cam.top = f.oy / f.scale;
    this.cam.bottom = (f.oy - H) / f.scale;
    this.cam.far = far;
    this.cam.updateProjectionMatrix();
    // the sun stands still in the world; its shadow map covers the arm wherever it reaches
    const r = plan.size * 1.12 + 160;
    this.sun.position.set(-0.62 * r, -0.74 * r, 2.75 * r);
    const sc = this.sun.shadow.camera;
    sc.left = -r; sc.right = r; sc.top = r; sc.bottom = -r; sc.near = 1; sc.far = r * 6;
    sc.updateProjectionMatrix();
    this.sun.shadow.normalBias = r / 700;
    this.sun.shadow.bias = -0.0004;
    this.gl.render(this.scene, this.cam);
  }

  dispose(): void {
    this.onLost = null;
    this.clear();
    discard(this.scene);
    for (const m of this.mats.values()) m.dispose();
    for (const m of this.status) m?.dispose();
    this.glass.dispose();
    this.env.dispose();
    this.gl.dispose();
  }
}

/** Free the geometry of everything in an object, and its materials too when nothing else uses them. */
function discard(of: Scene | Group, materials = true): void {
  of.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    o.geometry.dispose();
    if (materials) (o.material as Material).dispose();
  });
}

/**
 * The light around the model: a soft photo studio, seen only as reflections. Bright above, dim below, with a wide soft
 * box at the upper left, a tall one at the right and a narrow strip behind, so metal shows long highlights instead of a flat
 * grey. World axes (z up), like everything here.
 */
function studio(): Scene {
  const s = new Scene();
  const sky = new ShaderMaterial({
    side: BackSide,
    vertexShader: 'varying vec3 vD; void main() { vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      varying vec3 vD;
      void main() {
        float h = normalize(vD).z;
        vec3 c = mix(vec3(0.62, 0.63, 0.66), vec3(1.5, 1.52, 1.55), smoothstep(-0.05, 0.9, h));
        c = mix(c, vec3(0.36, 0.355, 0.35), smoothstep(0.02, -0.5, h));
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  s.add(new Mesh(new SphereGeometry(50, 48, 32), sky));
  const box = (x: number, y: number, z: number, w: number, h: number, power: number) => {
    const m = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(power, power, power) }));
    m.position.set(x, y, z);
    m.up.set(0, 0, 1);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  box(-16, -14, 17, 13, 9, 7);
  box(20, -9, 8, 6, 15, 4.5);
  box(5, 22, 9, 18, 3.5, 5);
  box(-24, 8, 4, 4, 12, 3);
  return s;
}

/** Ground grid: thin lines that fade out toward the edge, one screen pixel wide at any zoom. */
function gridMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uStep: { value: 100 }, uHalf: { value: 500 }, uColor: { value: new Color('#cccccc') } },
    vertexShader: 'varying vec2 vP; uniform float uHalf; void main() { vP = position.xy * uHalf; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      varying vec2 vP; uniform float uStep, uHalf; uniform vec3 uColor;
      void main() {
        vec2 g = abs(fract(vP / uStep - 0.5) - 0.5) / fwidth(vP / uStep);
        float line = 1.0 - min(min(g.x, g.y), 1.0);
        float fade = 1.0 - smoothstep(0.55, 1.0, length(vP) / uHalf);
        gl_FragColor = vec4(uColor, line * fade);
        #include <colorspace_fragment>
      }`,
  });
}
