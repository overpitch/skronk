/**
 * Moving parts of the gun models that aren't the sim's business: the chaingun's hanging
 * belt swinging as the gun moves (`BeltSway`), and spent cases and belt links thrown
 * out of its ejection port as it fires (`Ejecta`), and the shotgun's pump and hammers
 * (`poseAction`). Looks only.
 */
import * as THREE from "three";

/**
 * The shotgun's pump: when it's all the way back and all the way forward again, as shares of the
 * time loading takes. The sound clacks at the same moments.
 */
export const PUMP_BACK = 0.17;
export const PUMP_FORWARD = 0.72;
/** How far the pump slides, in the gun's own units, and how far a hammer falls (radians). */
const PUMP_TRAVEL = 3.8;
const HAMMER_FALL = 1.0;

/** How far back the pump is (0 forward, 1 back) at `t` (0..1) through loading. */
export function pumpSlide(t: number): number {
  const ease = (a: number, b: number) => {
    const k = Math.max(0, Math.min(1, (t - a) / (b - a)));
    return k * k * (3 - 2 * k);
  };
  return ease(0.03, PUMP_BACK) - ease(PUMP_FORWARD - 0.24, PUMP_FORWARD);
}

interface ActionParts {
  pump: THREE.Object3D | null;
  pumpX: number;
  hammers: THREE.Object3D[];
}
const actions = new WeakMap<THREE.Object3D, ActionParts>();

/**
 * Sets a placed gun's pump (0 forward, 1 back) and hammers: one is cocked for each round
 * ready (the right barrel fires first). Guns without them are left alone. Returns how far
 * the pump has moved back, in the gun's units.
 */
export function poseAction(gun: THREE.Object3D, slide: number, loaded: number): number {
  let a = actions.get(gun);
  if (!a) {
    a = { pump: null, pumpX: 0, hammers: [] };
    gun.traverse((o) => {
      if (o.name.endsWith("_pump")) a!.pump = o;
      const h = /_hammer(\d)$/.exec(o.name);
      if (h) a!.hammers[Number(h[1])] = o;
    });
    a.pumpX = a.pump?.position.x ?? 0;
    actions.set(gun, a);
  }
  if (!a.pump) return 0;
  a.pump.position.x = a.pumpX - slide * PUMP_TRAVEL;
  // Part frames are glTF's (Y up): falling forward is a turn about -Z.
  a.hammers.forEach((h, i) => (h.rotation.z = loaded > i ? 0 : -HAMMER_FALL));
  return slide * PUMP_TRAVEL;
}

/** Map units a second squared. */
const GRAVITY = 800;
/** How stiff each hinge of the belt is, and how quickly a swing dies away. */
const BELT_STIFFNESS = 70;
const BELT_DAMPING = 3.2;
/** How far the belt may swing from hanging straight (radians). */
const BELT_MAX_LEAN = 1.3;
/** A jump in the gun's position bigger than this is a teleport: the belt starts over. */
const TELEPORT = 80;

const sways = new WeakMap<THREE.Object3D, BeltSway | null>();

/** The belt swing for a placed gun (a `cloneGun` copy), or null if it has no belt. */
export function beltSwayFor(gun: THREE.Object3D): BeltSway | null {
  let s = sways.get(gun);
  if (s === undefined) {
    const segments: THREE.Object3D[] = [];
    gun.traverse((o) => {
      if (typeof o.userData.belt === "number") segments[o.userData.belt] = o;
    });
    s = segments.length ? new BeltSway(gun, segments) : null;
    sways.set(gun, s);
  }
  return s;
}

/**
 * The belt hangs in hinged segments, each a damped spring towards hanging along the
 * gravity the gun feels (gravity less the gun's own acceleration), so it lags behind the
 * gun's movement and swings back. Hinges about the gun's long axis (sideways, the way a
 * belt folds) and, a little, about its cross axis.
 */
export class BeltSway {
  private angle: Float32Array;
  private speed: Float32Array;
  /** How much of the whole lean each hinge takes, top to bottom. */
  private share: number[];
  private pivot = new THREE.Vector3();
  private last = new THREE.Vector3();
  private velocity = new THREE.Vector3();
  private accel = new THREE.Vector3();
  private started = false;
  private v = new THREE.Vector3();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();

  constructor(
    gun: THREE.Object3D,
    private segments: THREE.Object3D[],
  ) {
    this.angle = new Float32Array(segments.length * 2);
    this.speed = new Float32Array(segments.length * 2);
    const raw = segments.map((_, i) => 1 / (i + 1.5));
    const sum = raw.reduce((a, b) => a + b, 0);
    this.share = raw.map((r) => r / sum);
    // Where the belt hangs from, in the gun's own frame.
    gun.updateMatrixWorld(true);
    this.pivot.setFromMatrixPosition(segments[0].matrixWorld).applyMatrix4(new THREE.Matrix4().copy(gun.matrixWorld).invert());
  }

  /** A jolt (a shot): every hinge gets a small random kick. */
  shake(amount: number) {
    for (let i = 0; i < this.speed.length; i++) this.speed[i] += (Math.random() - 0.5) * amount * (i % 2 ? 0.4 : 1);
  }

  /** `world`: the gun's placement in the world (Z up) this frame. */
  update(dt: number, world: THREE.Matrix4) {
    if (dt <= 0) return;
    const at = this.v.copy(this.pivot).applyMatrix4(world);
    if (!this.started || at.distanceTo(this.last) > TELEPORT) {
      this.started = true;
      this.last.copy(at);
      this.velocity.set(0, 0, 0);
      this.accel.set(0, 0, 0);
    }
    const vx = (at.x - this.last.x) / dt;
    const vy = (at.y - this.last.y) / dt;
    const vz = (at.z - this.last.z) / dt;
    this.last.copy(at);
    // Smoothed: frame-to-frame differences are noisy.
    const k = 1 - Math.exp(-dt / 0.04);
    const ax = (vx - this.velocity.x) / dt;
    const ay = (vy - this.velocity.y) / dt;
    const az = (vz - this.velocity.z) / dt;
    this.velocity.set(vx, vy, vz);
    this.accel.x += (ax - this.accel.x) * k;
    this.accel.y += (ay - this.accel.y) * k;
    this.accel.z += (az - this.accel.z) * k;
    this.accel.clampLength(0, 4000);

    // The gravity the belt feels, in the gun's frame (+X forward, Z up).
    world.decompose(this.s, this.q, this.s);
    const g = this.v.set(-this.accel.x, -this.accel.y, -GRAVITY - this.accel.z).applyQuaternion(this.q.invert());
    const leanX = clamp(Math.atan2(g.y, -g.z), BELT_MAX_LEAN);
    const leanY = clamp(Math.atan2(-g.x, -g.z), BELT_MAX_LEAN * 0.5);

    const steps = Math.ceil(dt / (1 / 120));
    const h = dt / steps;
    for (let n = 0; n < steps; n++) {
      for (let i = 0; i < this.segments.length; i++) {
        for (let a = 0; a < 2; a++) {
          const j = i * 2 + a;
          const target = (a === 0 ? leanX : leanY) * this.share[i];
          this.speed[j] += (BELT_STIFFNESS * (target - this.angle[j]) - BELT_DAMPING * this.speed[j]) * h;
          this.angle[j] = clamp(this.angle[j] + this.speed[j] * h, BELT_MAX_LEAN);
        }
      }
    }
    // Segment frames are glTF's (Y up): the gun's X is their X, the gun's Y their -Z.
    for (let i = 0; i < this.segments.length; i++) this.segments[i].rotation.set(this.angle[i * 2], 0, -this.angle[i * 2 + 1]);
  }
}

function clamp(v: number, max: number) {
  return Math.max(-max, Math.min(max, v));
}

const MAX_EJECTA = 48;

/**
 * Spent cases and loose belt links thrown out of a gun, falling and tumbling, in whatever
 * frame they're added to (`scale` sizes them and their speeds for that frame: 1 in the
 * world, smaller for the gun in your hands). No collisions: they shrink away first.
 */
export class Ejecta {
  private cases: THREE.InstancedMesh;
  private links: THREE.InstancedMesh;
  private items: {
    pos: THREE.Vector3;
    vel: THREE.Vector3;
    rot: THREE.Quaternion;
    spin: THREE.Vector3;
    life: number;
    link: boolean;
  }[] = [];
  private cursor = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private sv = new THREE.Vector3();

  constructor(
    parent: THREE.Object3D,
    rich: boolean,
    private scale = 1,
    private lifetime = 0.9,
  ) {
    const brass = rich
      ? new THREE.MeshStandardMaterial({ color: 0xc8963c, metalness: 0.8, roughness: 0.35 })
      : new THREE.MeshLambertMaterial({ color: 0xc8963c });
    const steel = rich
      ? new THREE.MeshStandardMaterial({ color: 0x3a3d42, metalness: 0.7, roughness: 0.5 })
      : new THREE.MeshLambertMaterial({ color: 0x55585e });
    const caseGeo = new THREE.CylinderGeometry(0.3, 0.3, 2.3, 8);
    const linkGeo = new THREE.BoxGeometry(0.66, 0.45, 0.72);
    this.cases = new THREE.InstancedMesh(caseGeo, brass, MAX_EJECTA);
    this.links = new THREE.InstancedMesh(linkGeo, steel, MAX_EJECTA);
    for (const mesh of [this.cases, this.links]) {
      mesh.frustumCulled = false;
      mesh.count = 0;
      parent.add(mesh);
    }
    for (let i = 0; i < MAX_EJECTA * 2; i++)
      this.items.push({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), rot: new THREE.Quaternion(), spin: new THREE.Vector3(), life: 0, link: i % 2 === 1 });
  }

  /** One shot's worth: a case and a link out of `at`, flung along `out`, up `up`, `forward` along the gun. */
  emit(at: THREE.Vector3, out: THREE.Vector3, up: THREE.Vector3, forward: THREE.Vector3) {
    const s = this.scale;
    for (let n = 0; n < 2; n++) {
      // Cases on even slots, links on odd.
      const it = this.items[(this.cursor * 2 + n) % this.items.length];
      it.life = this.lifetime * (0.85 + Math.random() * 0.3);
      it.pos.copy(at);
      const fling = (n ? 70 : 110) + Math.random() * 50;
      it.vel
        .copy(out)
        .multiplyScalar(fling * s)
        .addScaledVector(up, (40 + Math.random() * 50) * s)
        .addScaledVector(forward, (Math.random() - 0.6) * 40 * s);
      it.rot.setFromEuler(this.e.set(Math.random() * 6, Math.random() * 6, Math.random() * 6));
      it.spin.set((Math.random() - 0.5) * 30, (Math.random() - 0.5) * 30, (Math.random() - 0.5) * 30);
    }
    this.cursor = (this.cursor + 1) % MAX_EJECTA;
  }

  /** `down`: which way is down in this frame (unit). */
  update(dt: number, down: THREE.Vector3) {
    let cases = 0;
    let links = 0;
    const g = GRAVITY * this.scale;
    for (const it of this.items) {
      if (it.life <= 0) continue;
      it.life -= dt;
      if (it.life <= 0) continue;
      it.vel.addScaledVector(down, g * dt);
      it.pos.addScaledVector(it.vel, dt);
      it.rot.multiply(this.q.setFromEuler(this.e.set(it.spin.x * dt, it.spin.y * dt, it.spin.z * dt)));
      const size = this.scale * Math.min(1, it.life / 0.15);
      this.m.compose(it.pos, it.rot, this.sv.setScalar(size));
      if (it.link) this.links.setMatrixAt(links++, this.m);
      else this.cases.setMatrixAt(cases++, this.m);
    }
    this.cases.count = cases;
    this.links.count = links;
    this.cases.instanceMatrix.needsUpdate = true;
    this.links.instanceMatrix.needsUpdate = true;
  }
}
