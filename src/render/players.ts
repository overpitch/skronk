/**
 * Player bodies: a humanoid built from simple shapes, in the player's colour,
 * holding the gun. Two levels of detail, from the quality profile: rounded
 * limbs, helmet and armour in Full; plain blocks and fewer parts in Light.
 *
 * Purely for show: the hit box is still the box the sim uses (32 wide, 56 tall),
 * which the body fills. Animated here from what the sim says each player is
 * doing: legs stride the way they're moving, the upper body and gun follow
 * their aim, the gun kicks when they fire, legs tuck in the air, and they fall
 * over when fragged and lie there until they respawn.
 *
 * Model space: +X forward (yaw 0), +Y left, +Z up, origin at the player's origin
 * (24 above the feet), like the sim.
 */
import * as THREE from "three";
import { cloneGun, type GunSet } from "./gunModels";
import { beltSwayFor, Ejecta, poseAction, pumpSlide } from "./gunMotion";
import { brighten } from "./glow";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { RIGS, loadRig, reach, rotateBoneWorld, type RigAsset, type RigDef } from "./rigs";
import { wearLook, type CharacterLook } from "./characterLook";
import type { PlayerId } from "../sim/events";
import { MOVE, PLAYER_MINS } from "../sim/movement";
import type { WeaponId } from "../sim/weapons";

/** Team colours (1, 2); free-for-all players (team 0) each get one from PLAYER_COLORS by id. */
const TEAM_COLORS: Record<number, number> = { 1: 0xc84848, 2: 0x4878c8 };
const PLAYER_COLORS = [0xd2643c, 0x3cb4d2, 0x8ad23c, 0xd23c8a, 0xd2c83c, 0x9a6cff, 0x3cd28a, 0xe0e0e0];
const ARMOUR_COLOR = 0x30343c;
/** The armor vest: dark olive, matte. */
const VEST_COLOR = 0x3b4034;
const GUN_COLOR = 0x23262c;
const VISOR_COLOR = 0x7fe8ff;
const HIT_FLASH_SECONDS = 0.12;

/** Feet, relative to the origin. */
const FEET = PLAYER_MINS.z;
/** Joint heights relative to the origin. */
const HIP_Z = FEET + 26;
const SHOULDER_Z = FEET + 43;
const NECK_Z = FEET + 45;
const HIP_Y = 5;
const THIGH = 13;
const SHIN = 13;
const LIMB_R = 3.2;
/** Units of travel per stride (one leg forward and back). */
const STRIDE = 96;
/** Seconds to topple when fragged. */
const FALL_SECONDS = 0.35;
const RECOIL_RECOVERY = 14; // per second

/** What the renderer tells a body each frame. */
export interface BodyState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Radians, positive looks up. */
  pitch: number;
  vx: number;
  vy: number;
  onGround: boolean;
  alive: boolean;
  /** Spawn protection: the body shimmers. */
  shielded: boolean;
  /** The weapon in their hands. */
  weapon: WeaponId;
  /** Wearing a vest (armor left). */
  vest: boolean;
}

interface Body {
  root: THREE.Group;
  /** Pivot at the feet, for falling over. */
  fall: THREE.Group;
  /** Turned towards the way the legs are walking. */
  legs: THREE.Group;
  hips: [THREE.Group, THREE.Group];
  knees: [THREE.Group, THREE.Group];
  /** Leans a little with the aim; holds head and arms. */
  chest: THREE.Group;
  head: THREE.Group;
  /** Shoulders, arms and gun: pitch with the aim. */
  aim: THREE.Group;
  gun: THREE.Group;
  /** One model per weapon inside `gun`; the one in hand is shown. */
  guns: Map<WeaponId, THREE.Group>;
  bodyMat: THREE.MeshLambertMaterial;
  state: BodyState;
  flash: number;
  phase: number;
  swing: number;
  legAngle: number;
  /** How far the upper body is turned to shoulder a gun, right now. */
  stance: number;
  air: number;
  recoil: number;
  /** Loading the gun (the shotgun's pump): seconds in and how long it takes, or null. */
  load: { t: number; seconds: number } | null;
  /** Seconds since fragged, or -1 while alive. */
  deadFor: number;
  /** Clock for the spawn protection shimmer. */
  shimmer: number;
  /** The rigged model, when one is in use (else the body is built from shapes). */
  rig: RiggedBody | null;
  /** Which character `rig` is (null: the built body). */
  character: string | null;
}

/** A player's copy of the rigged model: its animations and the bones the game bends. */
interface RiggedBody {
  def: RigDef;
  model: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  idle: THREE.AnimationAction;
  walk: THREE.AnimationAction;
  run: THREE.AnimationAction;
  sprint: THREE.AnimationAction;
  jump: THREE.AnimationAction;
  death: THREE.AnimationAction;
  spine: THREE.Object3D;
  head: THREE.Object3D;
  rightArm: THREE.Object3D[];
  leftArm: THREE.Object3D[];
  /** This player's copies of the materials (their rim colour, their hit flash). */
  mats: THREE.Material[];
  look: CharacterLook;
  /** The armor vest, shown while they wear one. */
  vest: THREE.Object3D;
  dead: boolean;
}

/** Where the hands hold the gun, in the gun's space (as the built body's arms do). */
const RIGHT_GRIP = new THREE.Vector3(10, -3.5, -6);
const LEFT_GRIP = new THREE.Vector3(20, -2, -6.5);
/** A gun model in a body's hands: where its grip sits (in the aim's space) and its size. */
const BODY_GRIP = new THREE.Vector3(10, -3, -8.5);
const BODY_GUN_SCALE = 0.68;
/** The left wrist (what the arm reaches for) from where that hand holds the gun. */
const SUPPORT_WRIST = new THREE.Vector3(-0.5, 1, -1.5);
/** Characters with a gun stand turned this far (radians, right shoulder back), as you would to shoulder a rifle. */
const STANCE_TURN = 0.6;
/** Where that leaves the front of the right shoulder (in the aim's space): longer guns are held further forward, to butt against it. */
const SHOULDER_FRONT = -0.8;
/** Characters hold guns this much further out to the right, so the stock tucks under the arm, clear of the ribs. */
const HOLD_OUT = 2;

const Z = new THREE.Vector3(0, 0, 1);

const DOWN = new THREE.Vector3(0, 0, -1);

export class PlayerModels {
  private bodies = new Map<PlayerId, Body>();
  /** The gun models, once loaded (the built stand-ins until then). */
  private gunSet: GunSet | null = null;
  private geos = new Map<string, THREE.BufferGeometry>();
  private armourMat = new THREE.MeshLambertMaterial({ color: ARMOUR_COLOR });
  private gunMat = new THREE.MeshLambertMaterial({ color: GUN_COLOR });
  private visorMat = new THREE.MeshBasicMaterial({ color: VISOR_COLOR });
  private woodMat = new THREE.MeshLambertMaterial({ color: 0x6b4a2f });
  private redMat = new THREE.MeshLambertMaterial({ color: 0x8c2a22 });
  private railMat = new THREE.MeshBasicMaterial({ color: 0x7ff0ff });
  private greenMat = new THREE.MeshLambertMaterial({ color: 0x3d5a2a });
  private goldMat = new THREE.MeshBasicMaterial({ color: 0xe0c040 });
  private whiteMat = new THREE.MeshLambertMaterial({ color: 0xd8dce4 });
  private redGlowMat = new THREE.MeshBasicMaterial({ color: 0xff4040 });
  private cyanMat = new THREE.MeshLambertMaterial({ color: 0x9fe8e8 });
  private limeMat = new THREE.MeshBasicMaterial({ color: 0x9cff5a });

  /** Spent cases and links from chainguns, in the world. */
  private ejecta: Ejecta;
  private ev = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

  constructor(
    private scene: THREE.Scene,
    /** Full detail: rounded shapes and extra armour pieces. */
    private detailed = false,
    /** Bodies cast shadows (Full quality). */
    private castShadows = false,
    /** Weapons with glow strips and trim. */
    private detailedWeapons = false,
    /** Glow strips and visors drawn brighter than white, for the glow pass. */
    glowBoost = 1,
  ) {
    this.glowBoost = 1 + (glowBoost - 1) * 0.5;
    this.ejecta = new Ejecta(scene, detailedWeapons);
    const k = 1 + (glowBoost - 1) * 0.7;
    for (const m of [this.visorMat, this.railMat, this.goldMat, this.redGlowMat, this.limeMat]) brighten(m, k);
  }

  /** How much brighter than white glowing parts of a model are drawn. */
  private glowBoost = 1;
  private assets = new Map<string, RigAsset>();
  private loading = new Set<string>();
  private assetsRoot = "";
  private characterOf: (id: PlayerId) => string | null = () => null;

  /**
   * Bodies from now on are characters: `characterOf` says whose is which (null or
   * unknown: the built body). Each character loads the first time someone needs
   * it; until then that player has the built body.
   */
  /** Swaps every body's stand-in guns for the gun models, now and for bodies built later. */
  useGuns(guns: GunSet) {
    this.gunSet = guns;
    for (const b of this.bodies.values()) this.fitGuns(b);
  }

  private fitGuns(b: Body) {
    if (!this.gunSet) return;
    const layer = b.root.userData.layer as number | undefined;
    for (const [id, g] of b.guns) {
      const gun = this.gunSet.get(id);
      if (!gun) continue;
      const copy = cloneGun(gun, this.castShadows);
      copy.scale.setScalar(BODY_GUN_SCALE);
      copy.position.copy(BODY_GRIP);
      // The models can arrive after the body was put on its layer (your own is only seen through portals).
      if (layer !== undefined) copy.traverse((o) => o.layers.set(layer));
      g.clear();
      g.add(copy);
      g.userData.support = gun.support.clone().multiplyScalar(BODY_GUN_SCALE).add(BODY_GRIP).add(SUPPORT_WRIST);
      g.userData.forward = Math.max(0, SHOULDER_FRONT - (BODY_GRIP.x + gun.rear * BODY_GUN_SCALE));
    }
  }

  useCharacters(characterOf: (id: PlayerId) => string | null, assetsRoot: string) {
    this.characterOf = characterOf;
    this.assetsRoot = assetsRoot;
  }

  /** The character to draw for `id` now: theirs if it's loaded (starting the load if not). */
  private characterFor(id: PlayerId): string | null {
    const want = this.characterOf(id);
    if (!want || !RIGS[want]) return null;
    if (this.assets.has(want)) return want;
    if (!this.loading.has(want)) {
      this.loading.add(want);
      loadRig(RIGS[want], this.assetsRoot, !this.detailed)
        .then((asset) => this.assets.set(want, asset))
        .catch((err) => console.error(`character ${want} failed to load`, err));
    }
    return null;
  }

  private drop(id: PlayerId, b: Body) {
    this.scene.remove(b.root);
    b.bodyMat.dispose();
    for (const m of b.rig?.mats ?? []) m.dispose();
    this.bodies.delete(id);
  }

  /** Make sure a body exists for each id in `ids`, and remove the rest. */
  sync(ids: Iterable<PlayerId>, teamOf: (id: PlayerId) => number) {
    const keep = new Set(ids);
    for (const [id, b] of this.bodies) if (!keep.has(id)) this.drop(id, b);
    for (const id of keep) {
      const character = this.characterFor(id);
      const b = this.bodies.get(id);
      if (b && b.character === character) continue;
      // New, or their character changed (or just finished loading): build afresh.
      const layer = b?.root.userData.layer as number | undefined;
      if (b) this.drop(id, b);
      const fresh = this.build(id, teamOf(id));
      this.fitGuns(fresh);
      if (character) this.withRig(fresh, character);
      this.bodies.set(id, fresh);
      if (layer !== undefined) this.setLayer(id, layer);
    }
  }

  place(id: PlayerId, state: BodyState) {
    const b = this.bodies.get(id);
    if (b) b.state = state;
  }

  /** Puts a body on one render layer only (the local player's lives on the portal-only layer). */
  setLayer(id: PlayerId, layer: number) {
    const b = this.bodies.get(id);
    if (!b || b.root.userData.layer === layer) return;
    b.root.userData.layer = layer;
    b.root.traverse((o) => o.layers.set(layer));
  }

  hit(id: PlayerId) {
    const b = this.bodies.get(id);
    if (b) b.flash = HIT_FLASH_SECONDS;
  }

  /** Their gun went off: a kick back (and spent cases out of a chaingun). */
  fired(id: PlayerId) {
    const b = this.bodies.get(id);
    if (!b) return;
    b.recoil = 1;
    const gun = this.heldGun(b);
    const eject = gun?.userData.eject as { x: number; y: number; z: number } | undefined;
    if (!gun || !eject || !b.root.visible) return;
    const w = gun.matrixWorld;
    this.ejecta.emit(
      this.ev[0].set(eject.x, eject.y, eject.z).applyMatrix4(w),
      this.ev[1].set(0, -1, 0).transformDirection(w),
      this.ev[2].set(0, 0, 1).transformDirection(w),
      this.ev[3].set(1, 0, 0).transformDirection(w),
    );
    beltSwayFor(gun)?.shake(2);
  }

  /** They began loading their gun, over `seconds`: the pump slides, and the left hand with it. */
  startLoad(id: PlayerId, seconds: number) {
    const b = this.bodies.get(id);
    if (b) b.load = { t: 0, seconds };
  }

  update(dt: number) {
    for (const b of this.bodies.values()) {
      if (b.load && ((b.load.t += dt) >= b.load.seconds || !b.state.alive)) b.load = null;
      this.animate(b, dt);
      // A hanging belt swings with the body's movement (placed as of the last frame drawn).
      const gun = b.root.visible ? this.heldGun(b) : null;
      if (gun) beltSwayFor(gun)?.update(dt, gun.matrixWorld);
    }
    this.ejecta.update(dt, DOWN);
  }

  /** The gun model in their hands, if it's loaded and has moving parts worth the trouble (the chaingun). */
  private heldGun(b: Body): THREE.Object3D | null {
    if (b.state.weapon !== "chaingun") return null;
    return b.guns.get("chaingun")?.children[0] ?? null;
  }

  private animate(b: Body, dt: number) {
    const s = b.state;
    b.root.position.set(s.x, s.y, s.z);
    b.root.rotation.z = s.yaw;
    b.flash = Math.max(0, b.flash - dt);
    b.shimmer += dt;
    const glow = s.shielded && s.alive ? 0.3 + 0.2 * Math.sin(b.shimmer * 14) : 0;
    b.bodyMat.emissiveIntensity = Math.max(glow, (b.flash / HIT_FLASH_SECONDS) * 0.8);
    if (b.rig) {
      b.rig.look.flash.value = b.bodyMat.emissiveIntensity * 0.6;
      this.animateRig(b, b.rig, dt);
      return;
    }

    // Fragged: topple backwards and lie there until the respawn.
    if (!s.alive) {
      b.deadFor = b.deadFor < 0 ? 0 : b.deadFor + dt;
      const t = Math.min(1, b.deadFor / FALL_SECONDS);
      b.fall.rotation.y = -(t * t) * (Math.PI / 2);
      return;
    }
    if (b.deadFor >= 0) {
      b.deadFor = -1;
      b.fall.rotation.y = 0;
    }

    // Legs: stride the way they're moving (sideways and backwards too), harder the faster they go.
    const c = Math.cos(s.yaw);
    const sn = Math.sin(s.yaw);
    const forward = s.vx * c + s.vy * sn;
    const left = -s.vx * sn + s.vy * c;
    const speed = Math.hypot(forward, left);
    let angle = Math.atan2(left, forward);
    let dir = 1;
    if (Math.abs(angle) > Math.PI / 2) {
      angle -= Math.sign(angle) * Math.PI; // walking backwards: legs face forward, stride reversed
      dir = -1;
    }
    const ease = 1 - Math.exp(-12 * dt);
    if (speed > 20) b.legAngle += (angle - b.legAngle) * ease;
    b.legs.rotation.z = b.legAngle;
    const targetSwing = s.onGround ? Math.min(1, speed / MOVE.maxSpeed) * 0.7 : 0;
    b.swing += (targetSwing - b.swing) * ease;
    b.phase += ((speed * dt) / STRIDE) * Math.PI * 2 * dir;
    b.air += ((s.onGround ? 0 : 1) - b.air) * ease;
    for (let i = 0; i < 2; i++) {
      const p = b.phase + i * Math.PI;
      const hip = -Math.sin(p) * b.swing; // rotation about y: negative swings the leg forward
      const knee = Math.max(0, Math.sin(p + Math.PI / 2)) * b.swing * 1.3;
      b.hips[i].rotation.y = hip * (1 - b.air) - 0.6 * b.air;
      b.knees[i].rotation.y = knee * (1 - b.air) + 1.1 * b.air;
    }
    // A little bob as they run.
    b.fall.position.z = FEET - Math.abs(Math.sin(b.phase)) * 1.5 * b.swing;

    // Aim: the chest leans a quarter of the way, head and gun the rest.
    const pitch = Math.max(-1.2, Math.min(1.2, s.pitch));
    b.chest.rotation.y = -pitch * 0.25;
    b.head.rotation.y = -pitch * 0.75;
    b.aim.rotation.y = -pitch * 0.75;

    for (const [id, g] of b.guns) g.visible = id === s.weapon;
    // Recoil: the gun jumps back and settles.
    b.recoil = Math.max(0, b.recoil - RECOIL_RECOVERY * dt);
    b.gun.position.x = -2.5 * b.recoil;
  }

  private build(id: PlayerId, team: number): Body {
    const d = this.detailed;
    const color = TEAM_COLORS[team] ?? PLAYER_COLORS[(id - 1 + PLAYER_COLORS.length) % PLAYER_COLORS.length];
    const bodyMat = new THREE.MeshLambertMaterial({ color, emissive: 0xffffff, emissiveIntensity: 0 });
    const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      return m;
    };
    /** A box `across` wide (y), `deep` front to back (x), `tall` high (z), centred at x, y, z. */
    const block = (across: number, deep: number, tall: number, mat: THREE.Material, x = 0, y = 0, z = 0) =>
      mesh(this.geo(`box:${across}:${deep}:${tall}`, () => new THREE.BoxGeometry(deep, across, tall)), mat, x, y, z);
    const limb = (from: THREE.Vector3, to: THREE.Vector3, radius: number, mat: THREE.Material) => {
      const m = mesh(this.limbGeo(from.distanceTo(to), radius), mat, from.x, from.y, from.z);
      m.quaternion.setFromUnitVectors(Z, to.clone().sub(from).normalize());
      return m;
    };
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

    const root = new THREE.Group();
    const fall = new THREE.Group();
    fall.position.z = FEET;
    root.add(fall);
    // Everything else is built relative to the origin; `inner` undoes the fall pivot's offset.
    const inner = new THREE.Group();
    inner.position.z = -FEET;
    fall.add(inner);

    // Legs, pivoting at the hips; knees bend the shins back.
    const legs = new THREE.Group();
    legs.position.z = HIP_Z;
    inner.add(legs);
    const hips: THREE.Group[] = [];
    const knees: THREE.Group[] = [];
    for (const side of [1, -1]) {
      const hip = new THREE.Group();
      hip.position.y = HIP_Y * side;
      legs.add(hip);
      hip.add(limb(v(0, 0, 0), v(0, 0, -THIGH), LIMB_R + 0.4, bodyMat));
      const knee = new THREE.Group();
      knee.position.z = -THIGH;
      hip.add(knee);
      knee.add(limb(v(0, 0, 0), v(0, 0, -SHIN + 2), LIMB_R, d ? this.armourMat : bodyMat));
      knee.add(block(5, 9, 3, this.armourMat, 2, 0, -SHIN + 1.5)); // foot
      hips.push(hip);
      knees.push(knee);
    }

    // Body: hips to shoulders. The chest pivots at the waist.
    inner.add(block(14, 9, 5, this.armourMat, 0, 0, HIP_Z + 1)); // pelvis
    const chest = new THREE.Group();
    chest.position.z = HIP_Z + 3;
    inner.add(chest);
    const torsoH = SHOULDER_Z - HIP_Z - 1;
    chest.add(block(18, 10, torsoH, bodyMat, 0, 0, torsoH / 2));
    if (d) {
      chest.add(block(4, 10.6, torsoH - 4, this.armourMat, 0, 0, torsoH / 2)); // stripe down the front and back
      chest.add(block(15, 10.4, 2.5, this.armourMat, 0, 0, 1)); // belt
    }

    // Head on the neck, with the visor where the eyes are.
    const head = new THREE.Group();
    head.position.z = NECK_Z - chest.position.z;
    chest.add(head);
    if (d) {
      const helmet = mesh(this.geo("helmet", () => new THREE.SphereGeometry(5.5, 12, 8)), this.armourMat, 0, 0, 5);
      helmet.scale.set(1, 0.95, 1.05);
      head.add(helmet);
      head.add(block(8, 3, 2.6, this.visorMat, 4.6, 0, 6));
    } else {
      head.add(block(10, 10, 10, this.armourMat, 0, 0, 5));
      head.add(block(8, 1, 3, this.visorMat, 5.2, 0, 6));
    }

    // Shoulders, arms and gun pitch together with the aim.
    const aim = new THREE.Group();
    aim.position.z = SHOULDER_Z - chest.position.z;
    chest.add(aim);
    const gun = new THREE.Group();
    aim.add(gun);
    const guns = new Map<WeaponId, THREE.Group>();
    const model = (id: WeaponId, ...parts: (THREE.Object3D | false)[]) => {
      const g = new THREE.Group();
      for (const p of parts) if (p) g.add(p);
      g.visible = id === "machinegun";
      gun.add(g);
      guns.set(id, g);
    };
    const dw = this.detailedWeapons;
    model("fists"); // just the hands
    model(
      "machinegun",
      block(4, 20, 5, this.gunMat, 15, -3, -4), // body
      block(2.5, 10, 2.5, this.gunMat, 28, -3, -3.2), // barrel
      block(2.5, 3, 6, this.gunMat, 10, -3, -8.5), // grip
      dw && block(4.2, 4, 1.2, this.visorMat, 18, -3, -1.3), // glowing strip on top
    );
    model(
      "shotgun",
      block(4.5, 16, 4.5, this.gunMat, 14, -3, -4),
      block(4, 16, 2.4, this.gunMat, 29, -3, -3), // double barrel
      block(4.6, 6, 3, this.woodMat, 22, -3, -6), // pump
      block(3, 8, 5, this.woodMat, 4, -3, -6), // stock
    );
    model(
      "grenadelauncher",
      block(4.5, 18, 5, this.gunMat, 14, -3, -4),
      block(4.6, 10, 4.6, this.gunMat, 28, -3, -3), // short wide barrel
      block(6, 6, 6, this.greenMat, 16, -3, -7), // drum
      dw && block(1, 10, 1, this.limeMat, 16, -5.8, -1.3),
    );
    model(
      "rocketlauncher",
      block(7, 30, 7, this.gunMat, 15, -3, -1.5), // tube
      block(7.6, 2.5, 7.6, this.redMat, 30, -3, -1.5), // front ring
      block(2.5, 3, 6, this.gunMat, 10, -3, -8), // grip
      dw && block(1, 18, 1, this.visorMat, 15, -6.8, 1.5),
    );
    model(
      "chaingun",
      block(5, 14, 6, this.gunMat, 12, -3, -4),
      block(4.6, 16, 4.6, this.gunMat, 27, -3, -3.5), // barrel cluster
      dw && block(5.2, 2, 5.2, this.goldMat, 20, -3, -3.5),
    );
    model(
      "laser",
      block(3.4, 20, 4, this.whiteMat, 14, -3, -4),
      block(2, 8, 2, this.gunMat, 28, -3, -3.4),
      block(3.6, 14, 1, this.redGlowMat, 16, -3, -1.8),
    );
    model(
      "ricochet",
      block(4.5, 18, 5, this.gunMat, 14, -3, -4),
      block(7, 7, 1, this.cyanMat, 22, -3, -0.5), // disc in its slot
    );
    model(
      "railgun",
      block(3.5, 22, 4.5, this.gunMat, 14, -3, -4),
      block(2, 18, 2, this.gunMat, 33, -3, -3.2), // long barrel
      block(2.5, 3, 6, this.gunMat, 10, -3, -8.5),
      block(3.8, 16, 1, this.railMat, 18, -3, -1.6), // lit coil strip
      dw && block(3.2, 1.2, 3.2, this.railMat, 30, -3, -3.2),
      dw && block(3.2, 1.2, 3.2, this.railMat, 36, -3, -3.2),
    );
    // Right arm to the grip, left arm to under the barrel.
    const rShoulder = v(0, -10, 0);
    const rElbow = v(4, -10, -9);
    const rHand = v(10, -3.5, -6);
    const lShoulder = v(0, 10, 0);
    const lElbow = v(9, 7, -8);
    const lHand = v(20, -2, -6.5);
    aim.add(limb(rShoulder, rElbow, LIMB_R - 0.4, bodyMat), limb(rElbow, rHand, LIMB_R - 0.6, bodyMat));
    aim.add(limb(lShoulder, lElbow, LIMB_R - 0.4, bodyMat), limb(lElbow, lHand, LIMB_R - 0.6, bodyMat));
    if (d) {
      // Shoulder pads and hands.
      aim.add(block(7, 8, 4, this.armourMat, 0, -10.5, 1.5), block(7, 8, 4, this.armourMat, 0, 10.5, 1.5));
      aim.add(block(3, 3, 3, this.armourMat, rHand.x, rHand.y, rHand.z), block(3, 3, 3, this.armourMat, lHand.x, lHand.y, lHand.z));
    }

    if (this.castShadows) root.traverse((o) => (o.castShadow = true));
    this.scene.add(root);
    return {
      root,
      fall,
      legs,
      hips: [hips[0], hips[1]],
      knees: [knees[0], knees[1]],
      chest,
      head,
      aim,
      gun,
      guns,
      bodyMat,
      state: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vy: 0, onGround: true, alive: true, shielded: false, weapon: "machinegun", vest: false },
      flash: 0,
      phase: 0,
      swing: 0,
      legAngle: 0,
      stance: 0,
      air: 0,
      recoil: 0,
      load: null,
      deadFor: -1,
      shimmer: 0,
      rig: null,
      character: null,
    };
  }

  /**
   * Dresses a body as a character: the built body is hidden (all but the gun) and
   * the model stands in its place, with the gun at the model's shoulder height.
   */
  private withRig(b: Body, character: string) {
    const asset = this.assets.get(character)!;
    const def = asset.def;
    b.root.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh) return;
      let inGun = false;
      for (let q: THREE.Object3D | null = o; q; q = q.parent) if (q === b.gun) inGun = true;
      if (!inGun) o.visible = false;
    });
    const model = cloneSkinned(asset.scene);
    const look: CharacterLook = { rim: { value: b.bodyMat.color }, flash: { value: 0 } };
    const rimStrength = this.detailed ? 1 : 0.8;
    const mats: THREE.Material[] = [];
    const swapped = new Map<THREE.Material, THREE.MeshStandardMaterial | THREE.MeshLambertMaterial>();
    model.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      // Skinned parts move away from their bounds, so always draw them; rigid parts cull as usual.
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) mesh.frustumCulled = false;
      if (this.castShadows) mesh.castShadow = true;
      const old = mesh.material as THREE.MeshStandardMaterial;
      let m = swapped.get(old);
      if (!m) {
        // Each player gets their own copy (their rim colour, their hit flash); Light draws them plain lit.
        m = this.detailed
          ? old.clone()
          : new THREE.MeshLambertMaterial({ color: old.color, map: old.map, emissive: old.emissive, emissiveMap: old.emissiveMap });
        if (old.emissiveMap) m.emissiveIntensity = old.emissiveIntensity * this.glowBoost;
        // Mixamo marks some skins see-through; draw them solid, hair edges cut out.
        if (old.transparent) {
          m.transparent = false;
          m.alphaTest = 0.5;
          m.depthWrite = true;
        }
        wearLook(m, look, rimStrength);
        swapped.set(old, m);
        mats.push(m);
      }
      mesh.material = m;
    });
    b.fall.add(model);
    const bone = (name: string) => {
      const found = model.getObjectByName(name);
      if (!found) throw new Error(`rig ${def.file}: no bone ${name}`);
      return found;
    };
    const mixer = new THREE.AnimationMixer(model);
    const action = (name: string) => {
      const clip = THREE.AnimationClip.findByName(asset.clips, name);
      if (!clip) throw new Error(`rig ${def.file}: no clip ${name}`);
      const a = mixer.clipAction(clip);
      a.setEffectiveWeight(0);
      a.play();
      return a;
    };
    const rig: RiggedBody = {
      def,
      model,
      mixer,
      idle: action(def.clips.idle),
      walk: action(def.clips.walk),
      run: action(def.clips.run),
      sprint: action(def.clips.sprint),
      jump: action(def.clips.jump),
      death: action(def.clips.death),
      spine: bone(def.bones.spine),
      head: bone(def.bones.head),
      rightArm: def.bones.rightArm.map(bone),
      leftArm: def.bones.leftArm.map(bone),
      mats,
      look,
      vest: this.vestFor(b, model, look, rimStrength, mats),
      dead: false,
    };
    rig.jump.paused = true;
    rig.death.setLoop(THREE.LoopOnce, 1);
    rig.death.clampWhenFinished = true;
    // The gun sits at the model's shoulders.
    b.root.updateMatrixWorld(true);
    const shoulder = rig.rightArm[0].getWorldPosition(new THREE.Vector3());
    b.aim.parent!.worldToLocal(shoulder);
    b.aim.position.z = shoulder.z;
    b.rig = rig;
    b.character = character;
  }

  /**
   * A plate carrier fitted to this model in its rest pose (shoulders for width,
   * spine to neck for height) and hung on the upper spine so it bends with the body.
   */
  private vestFor(b: Body, model: THREE.Object3D, look: CharacterLook, rimStrength: number, mats: THREE.Material[]) {
    b.root.updateMatrixWorld(true);
    const at = (name: string) => {
      const bone = model.getObjectByName(name);
      return bone ? b.root.worldToLocal(bone.getWorldPosition(new THREE.Vector3())) : null;
    };
    const low = at("Spine") ?? at("Spine1")!;
    const neck = at("Neck") ?? at("Head")!;
    const left = at("LeftArm");
    const right = at("RightArm");
    const bottom = low.z - (neck.z - low.z) * 0.05;
    const height = (neck.z - bottom) * 0.86;
    // The torso's real girth: the skin's vertices (as the bones hold them) at chest height, arms left out.
    const half = left && right ? left.distanceTo(right) / 2 : 7;
    const midY = (low.y + neck.y) / 2;
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    const toRoot = new THREE.Matrix4();
    model.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (!mesh.isSkinnedMesh) return;
      toRoot.copy(b.root.matrixWorld).invert().multiply(mesh.matrixWorld);
      const pos = mesh.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        mesh.applyBoneTransform(i, v.fromBufferAttribute(pos, i)).applyMatrix4(toRoot);
        if (v.z > bottom + height * 0.15 && v.z < bottom + height * 0.85 && Math.abs(v.y - midY) < half * 0.8) box.expandByPoint(v);
      }
    });
    const width = box.isEmpty() ? half * 1.3 : (box.max.y - box.min.y) * 1.08 + 1;
    const depth = box.isEmpty() ? width * 0.65 : (box.max.x - box.min.x) * 1.1 + 1;
    const middleX = box.isEmpty() ? (low.x + neck.x) / 2 : (box.min.x + box.max.x) / 2;
    const mat = this.detailed
      ? new THREE.MeshStandardMaterial({ color: VEST_COLOR, roughness: 0.75, metalness: 0.1 })
      : new THREE.MeshLambertMaterial({ color: VEST_COLOR });
    mat.side = THREE.DoubleSide;
    wearLook(mat, look, rimStrength);
    mats.push(mat);
    const vest = new THREE.Group();
    // An open shell round the chest (oval, a little deeper at the front), with a plate on the front and back.
    const shell = new THREE.Mesh(this.geo("vest", () => new THREE.CylinderGeometry(1, 1.06, 1, 18, 1, true)), mat);
    shell.rotation.x = Math.PI / 2;
    shell.scale.set(depth / 2, height, width / 2);
    shell.position.set(middleX, midY, bottom + height / 2);
    vest.add(shell);
    const plate = this.geo("vest-plate", () => new THREE.BoxGeometry(1, 1, 1));
    for (const side of [1, -1]) {
      const p = new THREE.Mesh(plate, mat);
      p.scale.set(1.2, width * 0.62, height * 0.7);
      p.position.set(shell.position.x + side * (depth / 2 + 0.3), shell.position.y, bottom + height * 0.55);
      vest.add(p);
    }
    vest.traverse((o) => {
      if (this.castShadows) o.castShadow = true;
    });
    b.root.add(vest);
    const chest = model.getObjectByName("Spine2") ?? model.getObjectByName("Spine1")!;
    chest.attach(vest);
    vest.visible = false;
    return vest;
  }

  private animateRig(b: Body, r: RiggedBody, dt: number) {
    const s = b.state;
    r.vest.visible = s.vest;
    const def = r.def;
    const set = (a: THREE.AnimationAction, w: number) => a.setEffectiveWeight(w);
    if (!s.alive) {
      if (!r.dead) {
        r.dead = true;
        for (const a of [r.idle, r.walk, r.run, r.sprint, r.jump]) set(a, 0);
        r.death.reset();
        set(r.death, 1);
        r.death.play();
      }
      b.gun.visible = false;
      r.model.rotation.z = 0;
      r.mixer.update(dt);
      return;
    }
    if (r.dead) {
      r.dead = false;
      set(r.death, 0);
    }
    b.gun.visible = true;

    // Which way and how fast they're going, relative to where they face.
    const c = Math.cos(s.yaw);
    const sn = Math.sin(s.yaw);
    const forward = s.vx * c + s.vy * sn;
    const left = -s.vx * sn + s.vy * c;
    const speed = Math.hypot(forward, left);
    let angle = Math.atan2(left, forward);
    let dir = 1;
    if (Math.abs(angle) > Math.PI / 2) {
      angle -= Math.sign(angle) * Math.PI; // backwards: face forward, play the steps in reverse
      dir = -1;
    }
    const ease = 1 - Math.exp(-12 * dt);
    b.legAngle += ((speed > 20 ? angle : 0) - b.legAngle) * ease;
    b.air += ((s.onGround ? 0 : 1) - b.air) * ease;

    // Blend idle, walk, run and sprint by speed; the jump pose while in the air.
    const between = (v: number, a: number, b: number) => Math.max(0, Math.min(1, (v - a) / (b - a)));
    const moving = Math.min(1, speed / (def.walkSpeed * 0.6));
    const t = between(speed, def.walkSpeed, def.runSpeed);
    const t2 = between(speed, def.runSpeed, def.sprintSpeed);
    const ground = 1 - b.air;
    set(r.idle, (1 - moving) * ground);
    set(r.walk, moving * (1 - t) * ground);
    set(r.run, moving * t * (1 - t2) * ground);
    set(r.sprint, moving * t * t2 * ground);
    set(r.jump, b.air);
    r.walk.timeScale = dir * Math.max(0.3, speed / def.walkSpeed);
    r.run.timeScale = dir * Math.max(0.5, speed / def.runSpeed);
    r.sprint.timeScale = dir * Math.max(0.5, speed / def.sprintSpeed);
    r.jump.time = r.jump.getClip().duration * 0.45;
    r.mixer.update(dt);

    // Legs turn the way they're going; the upper body turns back to the aim and leans with it.
    r.model.rotation.z = b.legAngle;
    b.root.updateMatrixWorld(true);
    b.stance += ((s.weapon === "fists" ? 0 : STANCE_TURN) - b.stance) * ease;
    rotateBoneWorld(r.spine, Z, -b.legAngle - b.stance);
    rotateBoneWorld(r.head, Z, b.stance); // eyes stay on the aim
    const pitch = Math.max(-1.2, Math.min(1.2, s.pitch));
    const right = this.tmpRight.set(Math.sin(s.yaw), -Math.cos(s.yaw), 0);
    rotateBoneWorld(r.spine, right, -pitch * 0.25);
    rotateBoneWorld(r.head, right, -pitch * 0.5);

    // The gun follows the aim; recoil kicks it back.
    b.chest.rotation.y = -pitch * 0.25;
    b.aim.rotation.y = -pitch * 0.75;
    for (const [id, g] of b.guns) g.visible = id === s.weapon;
    b.recoil = Math.max(0, b.recoil - RECOIL_RECOVERY * dt);
    const held = b.guns.get(s.weapon);
    b.gun.position.x = ((held?.userData.forward as number | undefined) ?? 0) - 2.5 * b.recoil;
    b.gun.position.y = -HOLD_OUT;
    if (s.weapon === "fists") return; // arms swing free
    b.root.updateMatrixWorld(true);
    // Hands on the gun, elbows bent down and out.
    const pole = this.tmpPole;
    pole.set(0, 0, -1).addScaledVector(right, 0.7);
    reach(r.rightArm[0], r.rightArm[1], r.rightArm[2], b.gun.localToWorld(this.tmpTarget.copy(RIGHT_GRIP)), pole);
    pole.set(0, 0, -1).addScaledVector(right, -0.7);
    const support = (held?.userData.support as THREE.Vector3 | undefined) ?? LEFT_GRIP;
    const [upper, lower, hand] = r.leftArm;
    const shoulder = upper.getWorldPosition(this.tmpShoulder);
    const elbow = lower.getWorldPosition(this.tmpElbow);
    const arm = shoulder.distanceTo(elbow) + elbow.distanceTo(hand.getWorldPosition(this.tmpTarget));
    // Too far to reach: hold the gun nearer, rather than stretch out beside it.
    b.gun.worldToLocal(shoulder);
    const across = arm * arm * 0.94 - (support.y - shoulder.y) ** 2 - (support.z - shoulder.z) ** 2;
    this.tmpTarget.copy(support);
    this.tmpTarget.x = Math.min(support.x, shoulder.x + Math.sqrt(Math.max(0, across)));
    const gun = held?.children[0];
    if (gun) this.tmpTarget.x -= poseAction(gun, b.load ? pumpSlide(b.load.t / b.load.seconds) : 0, 2) * BODY_GUN_SCALE;
    reach(upper, lower, hand, b.gun.localToWorld(this.tmpTarget), pole);
  }

  private tmpRight = new THREE.Vector3();
  private tmpPole = new THREE.Vector3();
  private tmpTarget = new THREE.Vector3();
  private tmpShoulder = new THREE.Vector3();
  private tmpElbow = new THREE.Vector3();


  /** A limb along +Z from 0 to `length`: a capsule in Full detail, a block in Light. Shared between bodies. */
  private limbGeo(length: number, radius: number): THREE.BufferGeometry {
    return this.geo(`limb:${length.toFixed(2)}:${radius}`, () => {
      const g = this.detailed
        ? new THREE.CapsuleGeometry(radius, Math.max(0.1, length - 2 * radius), 3, 8)
        : new THREE.BoxGeometry(radius * 2, length, radius * 2);
      g.rotateX(Math.PI / 2); // along +Z
      g.translate(0, 0, length / 2);
      return g;
    });
  }

  private geo(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
    let g = this.geos.get(key);
    if (!g) this.geos.set(key, (g = make()));
    return g;
  }
}
