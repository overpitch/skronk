/**
 * Monster bodies (Horde mode). The shambler: a hunched, grey-green figure in
 * torn clothes, arms reaching forward. The runner: lean and red-grey, bent low
 * and sprinting, arms pumping. The spitter: bloated and yellow-green with a
 * swollen throat, upright; it rears its head back before it spits. The brute:
 * hulking and purple-grey with bone plates on its shoulders and back, a small
 * head sunk between them; it lowers its head before a charge, leans in with its
 * arms back while charging, and reels when a wall stuns it. It shuffles towards you, rears back and
 * swipes (the wind-up shows, so you can step away), falls forward when killed
 * and sinks into the floor before the corpse goes.
 *
 * Shamblers are a rigged zombie model (Mixamo, converted like the players' characters)
 * once it has loaded: the walk slowed to a shuffle, arms raised to reach for you by
 * bone, the swipe's wind-up lifting them overhead, its own death before it sinks.
 *
 * Model space as for players: +X forward, +Z up, origin at the monster's origin
 * (24 above its feet). Two levels of detail from the quality profile: rounded
 * limbs and a ragged shirt in Full, plain blocks in Light.
 */
import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { brighten } from "./glow";
import { RIGS, loadRig, turnBone, rotateBoneWorld, type RigAsset } from "./rigs";
import { MOVE, PLAYER_MINS } from "../sim/movement";
import { CORPSE_TICKS, MONSTERS, type MonsterKind, type MonsterState } from "../sim/monsters";
import { TICK_RATE } from "../sim/tick";

const FEET = PLAYER_MINS.z;
const SKIN: Record<MonsterKind, number> = { shambler: 0x7d8a63, runner: 0x8e5c52, spitter: 0xa9b04c, brute: 0x5f526e };
const BONE = 0xd9cfb6;
/** Brutes are drawn this much bigger (their hit box is a player's, like every monster's). */
const BRUTE_SCALE = 1.35;
const SAC = 0xd4e05a;
const CLOTH = 0x5a4a3a;
const DARK = 0x2a2620;
const EYES = 0xffd24a;
const HIT_FLASH_SECONDS = 0.12;
/** Ground covered per stride: a shambler shuffles, a runner bounds. */
const STRIDE: Record<MonsterKind, number> = { shambler: 60, runner: 110, spitter: 55, brute: 120 };

interface Body {
  kind: MonsterKind;
  root: THREE.Group;
  fall: THREE.Group;
  hips: [THREE.Group, THREE.Group];
  chest: THREE.Group;
  arms: [THREE.Group, THREE.Group];
  head: THREE.Group;
  /** The chest's lean when standing, for the spit's rear-back to work from. */
  lean: number;
  skin: THREE.MeshLambertMaterial;
  phase: number;
  flash: number;
  /** For drawing between ticks. */
  x: number;
  y: number;
  z: number;
  seen: boolean;
  /** The zombie model, for a shambler once it's loaded (else the built body above). */
  rig: Zombie | null;
}

interface Zombie {
  mixer: THREE.AnimationMixer;
  idle: THREE.AnimationAction;
  walk: THREE.AnimationAction;
  death: THREE.AnimationAction;
  spine: THREE.Object3D;
  /** Upper arm, forearm, hand; left then right. */
  arms: THREE.Object3D[][];
  mats: THREE.Material[];
  dead: boolean;
}

/** The zombie's walk at this ground speed looks right at normal speed (it's a shuffle). */
const ZOMBIE_WALK_SPEED = 55;
const Z = new THREE.Vector3(0, 0, 1);

export class MonsterModels {
  private bodies = new Map<number, Body>();
  private cloth = new THREE.MeshLambertMaterial({ color: CLOTH });
  private dark = new THREE.MeshLambertMaterial({ color: DARK });
  private eyes = new THREE.MeshBasicMaterial({ color: EYES });
  private zombie: RigAsset | null = null;
  private zombieLoading = false;
  private assetsRoot: string | null = null;

  /** Shamblers become the zombie model (loaded the first time one shows up). */
  useModels(assetsRoot: string) {
    this.assetsRoot = assetsRoot;
  }

  constructor(
    private scene: THREE.Scene,
    private detailed: boolean,
    private castShadows: boolean,
    /** Eyes drawn brighter than white, for the glow pass. */
    glowBoost = 1,
  ) {
    brighten(this.eyes, 1 + (glowBoost - 1) * 0.5);
  }

  /** Places every monster for this frame (interpolated between ticks) and animates it. */
  update(monsters: readonly MonsterState[], alpha: number, tick: number, dt: number) {
    for (const b of this.bodies.values()) b.seen = false;
    for (const m of monsters) {
      let b = this.bodies.get(m.id);
      const zombie = m.kind === "shambler" && this.zombieAsset() !== null;
      if (b && zombie && !b.rig) {
        // The zombie model arrived after this one came in: swap the built body for it.
        this.scene.remove(b.root);
        b.skin.dispose();
        b = undefined;
      }
      if (!b) this.bodies.set(m.id, (b = zombie ? this.buildZombie() : this.build(m.kind)));
      b.seen = true;
      b.x = m.prevOrigin.x + (m.origin.x - m.prevOrigin.x) * alpha;
      b.y = m.prevOrigin.y + (m.origin.y - m.prevOrigin.y) * alpha;
      b.z = m.prevOrigin.z + (m.origin.z - m.prevOrigin.z) * alpha;
      this.animate(b, m, tick, dt);
    }
    for (const [id, b] of this.bodies) {
      if (b.seen) continue;
      this.scene.remove(b.root);
      b.skin.dispose();
      for (const m of b.rig?.mats ?? []) m.dispose();
      this.bodies.delete(id);
    }
  }

  /** It was hit: a flash. */
  hit(id: number) {
    const b = this.bodies.get(id);
    if (b) b.flash = HIT_FLASH_SECONDS;
  }

  private animate(b: Body, m: MonsterState, tick: number, dt: number) {
    b.root.position.set(b.x, b.y, b.z);
    b.root.rotation.z = m.yaw;
    b.flash = Math.max(0, b.flash - dt);
    b.skin.emissiveIntensity = (b.flash / HIT_FLASH_SECONDS) * 0.9;
    if (b.rig) {
      this.animateZombie(b, b.rig, m, tick, dt);
      return;
    }
    if (!m.alive) {
      // Down on its face, then sinking out of sight.
      const since = (tick - m.diedTick) / TICK_RATE;
      const t = Math.min(1, since / 0.4);
      b.fall.rotation.y = t * t * (Math.PI / 2);
      const sinkFrom = CORPSE_TICKS / TICK_RATE - 1.2;
      b.fall.position.z = FEET - Math.max(0, since - sinkFrom) * 30;
      return;
    }
    b.fall.rotation.y = 0;
    b.fall.position.z = FEET;
    const speed = Math.hypot(m.velocity.x, m.velocity.y);
    const runner = b.kind === "runner";
    b.phase += (speed * dt * Math.PI * 2) / STRIDE[b.kind];
    const swing = Math.min(1, speed / (MOVE.maxSpeed * (runner ? 0.9 : 0.3))) * (runner ? 0.9 : 0.45);
    for (let i = 0; i < 2; i++) b.hips[i].rotation.y = -Math.sin(b.phase + i * Math.PI) * swing;
    // A lurch from side to side as it shuffles.
    b.chest.rotation.x = Math.sin(b.phase) * 0.08;
    // Arms: reaching forward, bobbing; winding up a swipe they rear back, then come down.
    const spec = MONSTERS[m.kind];
    const wind = m.windup > 0 ? 1 - m.windup / spec.windupTicks : 0;
    if (b.kind === "brute") {
      const c = spec.charge!;
      const lower = m.chargeWindup > 0 ? 1 - m.chargeWindup / c.windupTicks : 0;
      if (m.stun > 0) {
        // Reeling: swaying, head lolling.
        const t = m.stun * 0.25;
        b.chest.rotation.y = b.lean - 0.25;
        b.chest.rotation.x = Math.sin(t) * 0.3;
        b.head.rotation.y = 0.5 + Math.sin(t * 1.3) * 0.3;
        for (let i = 0; i < 2; i++) b.arms[i].rotation.y = 0.2;
        return;
      }
      const charging = m.charge > 0;
      // Head down for the charge, leaning in, arms swept back; otherwise arms low and forward.
      b.chest.rotation.y = b.lean + (charging ? 0.6 : lower * 0.7);
      b.head.rotation.y = 0.2 + (charging || lower > 0 ? 0.4 : 0);
      for (let i = 0; i < 2; i++) {
        const walk = -0.7 + Math.sin(b.phase + i * Math.PI) * 0.35 * swing;
        b.arms[i].rotation.y = charging ? 0.7 : m.windup > 0 ? -1.2 - Math.sin(wind * Math.PI) * 1.4 : walk;
      }
      return;
    }
    if (b.kind === "spitter") {
      // Rears back, swelling, then lurches forward to spit.
      const rear = m.windup > 0 ? Math.sin(wind * Math.PI) : 0;
      b.chest.rotation.y = b.lean - rear * 0.55;
      b.head.rotation.y = 0.1 - rear * 0.5;
      b.head.scale.setScalar(1 + rear * 0.25);
      for (let i = 0; i < 2; i++) b.arms[i].rotation.y = -0.5 + Math.sin(b.phase + i * Math.PI) * 0.3 * swing;
      return;
    }
    for (let i = 0; i < 2; i++) {
      // Shamblers reach out in front; runners pump their arms, opposite to their legs.
      const reach = runner ? -0.3 + Math.sin(b.phase + i * Math.PI) * 0.9 * swing : -1.35 + Math.sin(b.phase * 0.5 + i) * 0.08;
      b.arms[i].rotation.y = m.windup > 0 ? -1.35 - Math.sin(wind * Math.PI) * 1.6 : reach;
    }
  }

  private zombieAsset(): RigAsset | null {
    if (!this.zombie && !this.zombieLoading && this.assetsRoot !== null) {
      this.zombieLoading = true;
      loadRig(RIGS.zombie, this.assetsRoot, !this.detailed)
        .then((asset) => (this.zombie = asset))
        .catch((err) => console.error("zombie failed to load", err));
    }
    return this.zombie;
  }

  private buildZombie(): Body {
    const asset = this.zombie!;
    const root = new THREE.Group();
    const fall = new THREE.Group();
    fall.position.z = FEET;
    root.add(fall);
    const model = cloneSkinned(asset.scene);
    // One shared hit-flash material per body: Light draws them plain lit.
    const skin = new THREE.MeshLambertMaterial({ emissive: 0xffffff, emissiveIntensity: 0 });
    const mats: THREE.Material[] = [];
    model.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.frustumCulled = false;
      if (this.castShadows) mesh.castShadow = true;
      const old = mesh.material as THREE.MeshStandardMaterial;
      const m = this.detailed ? old.clone() : new THREE.MeshLambertMaterial({ map: old.map });
      m.emissive = new THREE.Color(0xffffff);
      mats.push(m);
      mesh.material = m;
    });
    fall.add(model);
    const mixer = new THREE.AnimationMixer(model);
    const action = (name: string) => {
      const clip = THREE.AnimationClip.findByName(asset.clips, name);
      if (!clip) throw new Error(`zombie: no clip ${name}`);
      const a = mixer.clipAction(clip);
      a.setEffectiveWeight(0);
      a.play();
      return a;
    };
    const def = asset.def;
    const bone = (name: string) => model.getObjectByName(name)!;
    const rig: Zombie = {
      mixer,
      idle: action(def.clips.idle),
      walk: action(def.clips.walk),
      death: action(def.clips.death),
      spine: bone(def.bones.spine),
      arms: [def.bones.leftArm.map(bone), def.bones.rightArm.map(bone)],
      mats,
      dead: false,
    };
    rig.death.setLoop(THREE.LoopOnce, 1);
    rig.death.clampWhenFinished = true;
    // Out of step with each other.
    rig.walk.time = Math.random() * rig.walk.getClip().duration;
    this.scene.add(root);
    const g = new THREE.Group();
    return { kind: "shambler", head: g, lean: 0, root, fall, hips: [g, g], chest: g, arms: [g, g], skin, phase: 0, flash: 0, x: 0, y: 0, z: 0, seen: true, rig };
  }

  private animateZombie(b: Body, r: Zombie, m: MonsterState, tick: number, dt: number) {
    for (const mat of r.mats) (mat as THREE.MeshLambertMaterial).emissiveIntensity = b.skin.emissiveIntensity * 0.6;
    if (!m.alive) {
      if (!r.dead) {
        r.dead = true;
        r.idle.setEffectiveWeight(0);
        r.walk.setEffectiveWeight(0);
        r.death.reset().setEffectiveWeight(1).play();
      }
      r.mixer.update(dt);
      const since = (tick - m.diedTick) / TICK_RATE;
      const sinkFrom = CORPSE_TICKS / TICK_RATE - 1.2;
      b.fall.position.z = FEET - Math.max(0, since - sinkFrom) * 30;
      return;
    }
    b.fall.position.z = FEET;
    const speed = Math.hypot(m.velocity.x, m.velocity.y);
    const moving = Math.min(1, speed / 25);
    r.idle.setEffectiveWeight(1 - moving);
    r.walk.setEffectiveWeight(moving);
    r.walk.timeScale = Math.max(0.3, speed / ZOMBIE_WALK_SPEED) * 0.6;
    r.mixer.update(dt);
    b.root.updateMatrixWorld(true);

    // Hunched forward, lurching from side to side.
    const fwd = this.tmpFwd.set(Math.cos(m.yaw), Math.sin(m.yaw), 0);
    const right = this.tmpRight.set(Math.sin(m.yaw), -Math.cos(m.yaw), 0);
    rotateBoneWorld(r.spine, right, 0.35);
    rotateBoneWorld(r.spine, fwd, Math.sin(r.walk.time * 2 * Math.PI) * 0.06 * moving);
    // Arms reaching for you; a swipe's wind-up lifts them overhead, then they come down.
    const spec = MONSTERS[m.kind];
    const wind = m.windup > 0 ? 1 - m.windup / spec.windupTicks : 0;
    const lift = -0.15 + (m.windup > 0 ? Math.sin(wind * Math.PI) * 1.5 : Math.sin(tick * 0.07 + b.x) * 0.06);
    for (let i = 0; i < 2; i++) {
      const [upper, lower, hand] = r.arms[i];
      const side = i === 0 ? -1 : 1; // left arm is on the -right side
      const want = this.tmpWant.copy(fwd).multiplyScalar(Math.cos(lift)).addScaledVector(Z, Math.sin(lift)).addScaledVector(right, side * 0.18);
      upper.getWorldPosition(this.tmpA);
      lower.getWorldPosition(this.tmpB);
      turnBone(upper, this.tmpB.sub(this.tmpA), want);
      lower.getWorldPosition(this.tmpA);
      hand.getWorldPosition(this.tmpB);
      turnBone(lower, this.tmpB.sub(this.tmpA), want.addScaledVector(Z, -0.15));
    }
  }

  private tmpFwd = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();
  private tmpWant = new THREE.Vector3();
  private tmpA = new THREE.Vector3();
  private tmpB = new THREE.Vector3();

  private build(kind: MonsterKind): Body {
    const d = this.detailed;
    const runner = kind === "runner";
    const spitter = kind === "spitter";
    const brute = kind === "brute";
    const skin = new THREE.MeshLambertMaterial({ color: SKIN[kind], emissive: 0xffffff, emissiveIntensity: 0 });
    // Runners are leaner, brutes far bulkier.
    const thin = runner ? 0.75 : brute ? 1.4 : 1;
    const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      return m;
    };
    /** across (y), deep (x), tall (z) */
    const block = (across: number, deep: number, tall: number, mat: THREE.Material, x = 0, y = 0, z = 0) => mesh(new THREE.BoxGeometry(deep, across, tall), mat, x, y, z);
    const limb = (len: number, r: number, mat: THREE.Material) => {
      const geo = d ? new THREE.CapsuleGeometry(r, Math.max(0.1, len - 2 * r), 4, 8) : new THREE.BoxGeometry(r * 2, r * 2, len);
      if (d) geo.rotateX(Math.PI / 2);
      const m = new THREE.Mesh(geo, mat);
      m.position.z = -len / 2;
      return m;
    };

    const root = new THREE.Group();
    const fall = new THREE.Group();
    fall.position.z = FEET;
    root.add(fall);
    const inner = new THREE.Group();
    inner.position.z = -FEET;
    fall.add(inner);

    // Legs: knock-kneed, a little bent.
    const hips: THREE.Group[] = [];
    for (const side of [1, -1]) {
      const hip = new THREE.Group();
      hip.position.set(0, side * 5, FEET + 25);
      inner.add(hip);
      hip.add(limb(25, 3 * thin, side > 0 && !runner ? this.cloth : skin));
      hip.add(block(5, 8, 3, this.dark, 2, 0, -24)); // foot
      hips.push(hip);
    }
    inner.add(block(14, 9, 7, this.cloth, 0, 0, FEET + 27)); // hips and rags

    // Torso, hunched well forward (a runner further still, bent low to sprint).
    const chest = new THREE.Group();
    chest.position.z = FEET + 30;
    const lean = runner ? 0.85 : spitter ? 0.15 : brute ? 0.3 : 0.45;
    chest.rotation.y = lean;
    inner.add(chest);
    // A spitter is bloated: a wider, rounder body.
    if (spitter) chest.add(d ? mesh(new THREE.SphereGeometry(11, 12, 10), skin, 1, 0, 9) : block(22, 16, 18, skin, 1, 0, 9));
    else chest.add(block(16 * thin, 10 * thin, 18, d && !runner ? this.cloth : skin, 0, 0, 9));
    if (spitter) {
      // The swollen throat sac it spits from.
      const sac = new THREE.MeshLambertMaterial({ color: SAC, emissive: SAC, emissiveIntensity: 0.25 });
      chest.add(d ? mesh(new THREE.SphereGeometry(5, 10, 8), sac, 6, 0, 15) : block(9, 7, 7, sac, 6, 0, 15));
    } else if (brute) {
      // Bone plates on the shoulders and down the back.
      const bone = new THREE.MeshLambertMaterial({ color: BONE });
      chest.add(block(9, 9, 5, bone, 0, 13, 17), block(9, 9, 5, bone, 0, -13, 17));
      if (d) for (let i = 0; i < 3; i++) chest.add(block(6, 3, 4, bone, -7.5, 0, 6 + i * 5));
    } else if (d) {
      chest.add(block(15, 10.4, 6, skin, 0, 0, 16)); // bare shoulders above the torn shirt
      chest.add(block(4, 10.6, 9, skin, 1, 3, 6)); // a rip in the shirt
    }
    // Head lolling forward.
    const head = new THREE.Group();
    // A brute's head sits low between its shoulders.
    head.position.set(3, 0, brute ? 16 : 19);
    head.rotation.y = 0.35;
    chest.add(head);
    head.add(d ? mesh(new THREE.SphereGeometry(5, 10, 8), skin, 0, 0, 4) : block(9, 9, 9, skin, 0, 0, 4));
    head.add(block(1.5, 1, 1.5, this.eyes, 4.6, 2, 5), block(1.5, 1, 1.5, this.eyes, 4.6, -2, 5));
    head.add(block(spitter ? 5 : 4, 1, spitter ? 2.6 : 1.4, this.dark, 4.6, 0, 1.5)); // mouth (a spitter's gapes)

    // Arms out in front, from the shoulders.
    const arms: THREE.Group[] = [];
    for (const side of [1, -1]) {
      const arm = new THREE.Group();
      arm.position.set(0, side * (brute ? 13 : 9.5), 16);
      chest.add(arm);
      arm.add(limb(24, 2.4 * thin, skin));
      arm.add(block(3.5, 3.5, 4, skin, 0, 0, -25)); // hand
      arms.push(arm);
    }

    if (this.castShadows) root.traverse((o) => (o.castShadow = true));
    this.scene.add(root);
    if (brute) fall.scale.setScalar(BRUTE_SCALE);
    return { kind, head, lean, root, fall, hips: [hips[0], hips[1]], chest, arms: [arms[0], arms[1]], skin, phase: Math.random() * 6, flash: 0, x: 0, y: 0, z: 0, seen: true, rig: null };
  }
}
