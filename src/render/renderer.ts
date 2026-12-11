/**
 * Draws the level and players with Three.js. Reads LevelData and sim state;
 * never writes to them. Scene is Z-up in map units, same as the simulation.
 */
import * as THREE from "three";
import { loadFist } from "./fist";
import { cloneModel, loadGuns, type GunSet } from "./gunModels";
import type { Vec3 } from "../math/vec3";
import type { LevelData } from "../level/types";
import type { PlayerId, SimEvent } from "../sim/events";
import { MOVE } from "../sim/movement";
import type { PlayerState, World } from "../sim/world";
import { Effects } from "./effects";
import { PlayerModels } from "./players";
import { PORTAL_ONLY_LAYER, PortalViews } from "./portals";
import type { QualityProfile } from "./quality";
import { playerPortalOwner, type PortalOwner, type PortalSlot } from "../sim/portals";
import { FIZZLE_COLOR, portalColor } from "./portalColors";
import { TextureLibrary } from "./textures";
import { ViewModel } from "./viewmodel";
import { visibleSurfaces } from "../level/visibleSurfaces";
import { surfaceLook } from "./materials";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { MonsterModels } from "./monsters";
import { isMonsterId } from "../sim/monsters";
import { TICK_DT } from "../sim/tick";
import { weaponById, WEAPONS, type WeaponId } from "../sim/weapons";

/** Each pickup's colour: the ring under it, and the plain stand-in until its model loads. */
const PICKUP_COLORS: Record<string, number> = {
  health: 0x3be07a,
  armor: 0x50a0ff,
  ammo: 0xffc800,
  machinegun: 0xb0b8c8,
  shotgun: 0xd08a40,
  chaingun: 0xe0c040,
  laser: 0xff4040,
  ricochet: 0x60d0d0,
  grenadelauncher: 0x6fbf4a,
  rocketlauncher: 0xff5a3a,
  railgun: 0x5fe6ff,
};
/** View punch per shot, radians. */
const SHOT_PUNCH: Record<WeaponId, number> = {
  fists: 0.004,
  machinegun: 0.006,
  shotgun: 0.03,
  chaingun: 0.003,
  grenadelauncher: 0.012,
  rocketlauncher: 0.014,
  laser: 0,
  railgun: 0.024,
  ricochet: 0.01,
};
/** Health, armor and ammo are drawn a little over life size, to read from across a room (more would dip into the floor). */
const ITEM_SCALE = 1.2;
const RAIL_COLOR = 0x7ff0ff;

const HORIZONTAL_FOV_DEG = 100;
/** Extra horizontal FOV at full sprint speed and above (portal flings too), so speed reads on screen. */
const SPEED_FOV_KICK_DEG = 10;
/** How long a local shot's tracer takes to slide from the gun muzzle onto its true path. */
const TRACER_CONVERGE_SECONDS = 0.09;
const PUNCH_RECOVERY = 12; // per second
/** Light strengths: sky/ground fill everywhere, the shadowless sun for face contrast, each map light entity. */
const FILL_LIGHT = 1.6;
const SUN_LIGHT = 0.8;
const MAP_LIGHT = 4;
/** Filmic tone mapping's exposure: contrast without blowing out the bright panels. */
const EXPOSURE = 0.95;
/** Faint haze: far walls fade a little towards the dark, for depth. */
const FOG_NEAR = 1500;
const FOG_FAR = 7000;
/** How much the soft reflected surrounding (Full) shows on surfaces. */
const ENVIRONMENT = 0.25;
/** Glow (Full): only what's brighter than this glows (effects are drawn brighter than white; lit walls aren't). */
const GLOW_THRESHOLD = 1.5;
/** How far the glow spreads (0..1). */
const GLOW_RADIUS = 0.45;

export interface RenderFrame {
  world: World;
  localId: PlayerId;
  /** 0..1 between the previous tick and the current one. */
  alpha: number;
  eye: Vec3;
  yaw: number;
  pitch: number;
  timeSeconds: number;
  dt: number;
  /**
   * Network game: your gun's kick and flash already played when you pressed fire
   * (localShot), so the server's report of the shot only adds its tracer.
   */
  predictedFire?: boolean;
  /** Zoomed in this many times (1 or missing: not). */
  zoom?: number;
  /** How far into a scope (0..1): the gun is put away as it closes in. */
  scope?: number;
}

/** Showcase poses (`?showcase`), each held this long. */
const SHOWCASE_SECONDS = 3.5;
const SHOWCASE_POSES: { name: string; speed?: number; pitch?: number; air?: boolean; dead?: boolean }[] = [
  { name: "Standing" },
  { name: "Walking", speed: 130 },
  { name: "Running", speed: 320 },
  { name: "Sprinting", speed: 450 },
  { name: "Aiming up", pitch: 0.9 },
  { name: "Aiming down", pitch: -0.7 },
  { name: "In the air", air: true },
  { name: "Fragged", dead: true },
];

export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private textures: TextureLibrary;
  private lookTarget = new THREE.Vector3();
  private effects: Effects;
  private players: PlayerModels;
  private viewModel: ViewModel;
  private monsters: MonsterModels;
  private portals: PortalViews;
  private pickupMeshes: THREE.Object3D[] = [];
  private pickupKinds: string[] = [];
  /** Local shots: offset from true path to the gun muzzle at the moment of firing. */
  private tracerOffsets = new Map<number, { offset: THREE.Vector3; born: number }>();
  /** Visual-only camera kick in radians (pitch up), from firing and taking hits. */
  private punchPitch = 0;
  private punchYaw = 0;
  /** Current speed FOV kick in degrees, eased. */
  private fovKick = 0;
  /** Current zoom (1: none). */
  private zoom = 1;
  private debugLines: THREE.LineSegments | null = null;
  /** Full quality: scene and gun drawn into a bright-range buffer, glow added, then tone mapped to the screen. */
  private composer: EffectComposer | null = null;
  private forward = new THREE.Vector3();
  private right = new THREE.Vector3();
  private up = new THREE.Vector3();
  private v1 = new THREE.Vector3();
  private v2 = new THREE.Vector3();

  constructor(
    private canvas: HTMLCanvasElement,
    textureRoot: string,
    readonly quality: QualityProfile,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: quality.antialias, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality.maxPixelRatio));
    if (quality.shadows) {
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      // Shadows are worked out once a frame (in render), not again for every portal view.
      this.renderer.shadowMap.autoUpdate = false;
    }
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = EXPOSURE;
    this.renderer.autoClear = false;
    this.camera = new THREE.PerspectiveCamera(90, 1, 2, 16384);
    this.camera.up.set(0, 0, 1);
    this.scene.background = new THREE.Color(0x0b0d12);
    this.scene.fog = new THREE.Fog(0x0b0d12, FOG_NEAR, FOG_FAR);
    // Normal maps sit beside the textures folder (assets/normals), only needed for Full.
    const normalsRoot = quality.richMaterials ? textureRoot.replace(/textures$/, "normals") : null;
    this.textures = new TextureLibrary(textureRoot, Math.min(quality.anisotropy, this.renderer.capabilities.getMaxAnisotropy()), normalsRoot);
    if (quality.richMaterials) {
      // A soft, neutral surrounding for shiny and metal surfaces to reflect (no reflections looks flat and dark).
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      this.scene.environmentIntensity = ENVIRONMENT;
      pmrem.dispose();
    }
    this.effects = new Effects(this.scene, quality);
    this.players = new PlayerModels(this.scene, quality.detailedBodies, quality.shadows, quality.detailedWeapons, quality.glowBoost);
    this.viewModel = new ViewModel(quality.detailedWeapons, quality.glowBoost);
    // The gun in your hands reflects the same surroundings.
    this.viewModel.scene.environment = this.scene.environment;
    this.monsters = new MonsterModels(this.scene, quality.detailedBodies, quality.shadows, quality.glowBoost);
    this.portals = new PortalViews(this.scene, {
      maxViews: quality.maxPortalViews,
      scale: quality.portalViewScale,
      samples: quality.portalSamples,
      glowBoost: quality.glowBoost,
    });
    if (quality.glow > 0) {
      // Half-float so brighter-than-white survives until the glow pass; smoothed edges here, as the screen's own don't apply.
      const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: quality.antialias ? 4 : 0 });
      const composer = new EffectComposer(this.renderer, target);
      composer.addPass(new RenderPass(this.scene, this.camera));
      const gun = new RenderPass(this.viewModel.scene, this.viewModel.camera);
      gun.clear = false;
      gun.clearDepth = true;
      composer.addPass(gun);
      composer.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), quality.glow, GLOW_RADIUS, GLOW_THRESHOLD));
      composer.addPass(new OutputPass());
      this.composer = composer;
    }
    this.resize();
  }

  loadLevel(level: LevelData) {
    // One mesh per texture keeps draw calls low (a handful per map).
    const byTexture = new Map<string, { pos: number[]; nrm: number[]; uv: number[]; idx: number[] }>();
    // Hidden and doubled faces left out (they'd flicker where brushes overlap).
    for (const s of visibleSurfaces(level)) {
      let g = byTexture.get(s.texture);
      if (!g) byTexture.set(s.texture, (g = { pos: [], nrm: [], uv: [], idx: [] }));
      const base = g.pos.length / 3;
      s.vertices.forEach((v, i) => {
        g!.pos.push(v.x, v.y, v.z);
        g!.nrm.push(s.plane.normal.x, s.plane.normal.y, s.plane.normal.z);
        // Map V runs down the image; three's V runs up.
        g!.uv.push(s.uvs[i][0], -s.uvs[i][1]);
      });
      for (let i = 1; i < s.vertices.length - 1; i++) g.idx.push(base, base + i, base + i + 1);
    }

    for (const [texture, g] of byTexture) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(g.pos, 3));
      geo.setAttribute("normal", new THREE.Float32BufferAttribute(g.nrm, 3));
      geo.setAttribute("uv", new THREE.Float32BufferAttribute(g.uv, 2));
      geo.setIndex(g.idx);
      const mat = this.surfaceMaterial(texture);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = texture;
      mesh.castShadow = mesh.receiveShadow = this.quality.shadows;
      this.scene.add(mesh);
    }

    // Simple lighting until there's a lightmap pass: sky/ground fill, one sun
    // for face contrast, and a few map lights. Point lights are capped (by the
    // quality mode) because each one costs every pixel.
    // The map's lights carry real weight against the fill, so their shadows (Full) read clearly;
    // the same balance in both modes, so a map lit in one looks lit the same in the other.
    this.scene.add(new THREE.HemisphereLight(0xd8e0ff, 0x6a5e50, FILL_LIGHT));
    const sun = new THREE.DirectionalLight(0xfff4e0, SUN_LIGHT);
    this.placeSun(sun, level);
    this.scene.add(sun, sun.target);
    level.lights.slice(0, this.quality.maxLights).forEach((l, i) => {
      // Quake-style light radius: full strength near, fading to zero at the cutoff.
      const light = new THREE.PointLight(new THREE.Color(l.color[0], l.color[1], l.color[2]), MAP_LIGHT, l.intensity * 1.5, 0);
      light.position.set(l.origin.x, l.origin.y, l.origin.z);
      // Full quality: the first few lights cast shadows (indoors, the map's own lights are the ones that should).
      if (i < this.quality.shadowLights) {
        light.castShadow = true;
        light.shadow.mapSize.set(this.quality.shadowMapSize, this.quality.shadowMapSize);
        light.shadow.camera.near = 4;
        light.shadow.camera.far = l.intensity * 1.5;
        light.shadow.bias = -0.002;
        light.shadow.normalBias = 1;
      }
      this.scene.add(light);
    });

    // Pickups: plain stand-ins in their colour until the models load (`usePickupModels`).
    for (const p of level.pickups) {
      const color = PICKUP_COLORS[p.kind] ?? 0xffffff;
      const mat = new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.4 });
      const isWeapon = WEAPONS.some((w) => w.id === p.kind);
      const mesh = isWeapon ? weaponPickupShape(mat) : new THREE.Mesh(new THREE.BoxGeometry(16, 8, 12), mat);
      mesh.position.set(p.origin.x, p.origin.y, p.origin.z);
      mesh.userData.baseZ = p.origin.z;
      this.scene.add(mesh);
      this.pickupMeshes.push(mesh);
      this.pickupKinds.push(p.kind);
    }
  }

  /** A level surface's material: physically based with surface detail in Full, plain lit colour in Light. */
  private surfaceMaterial(texture: string): THREE.Material {
    const map = this.textures.get(texture);
    if (!this.quality.richMaterials) return new THREE.MeshLambertMaterial({ map });
    const look = surfaceLook(texture);
    const normalMap = this.textures.normal(texture);
    return new THREE.MeshStandardMaterial({
      map,
      normalMap,
      // The generated maps are OpenGL-style (green = up the image) and the level's UVs keep the image upright.
      normalScale: new THREE.Vector2(look.bump, look.bump),
      roughness: look.roughness,
      metalness: look.metalness,
    });
  }

  /** The sun: shadowless fill from up and to one side, for contrast between faces. */
  private placeSun(sun: THREE.DirectionalLight, level: LevelData) {
    const centre = new THREE.Vector3(
      (level.mins.x + level.maxs.x) / 2,
      (level.mins.y + level.maxs.y) / 2,
      (level.mins.z + level.maxs.z) / 2,
    );
    sun.position.copy(centre).add(new THREE.Vector3(0.4, 0.7, 1));
    sun.target.position.copy(centre);
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    if (this.composer) {
      this.composer.setPixelRatio(this.renderer.getPixelRatio());
      this.composer.setSize(w, h);
    }
    this.camera.aspect = w / h;
    this.applyFov();
    this.viewModel.setAspect(this.camera.aspect);
  }

  private applyFov() {
    // Keep horizontal FOV fixed so widescreen TVs don't zoom in.
    // Zoom narrows the view: the same picture, magnified.
    const hfov = ((HORIZONTAL_FOV_DEG + this.fovKick) * Math.PI) / 180;
    this.camera.fov = (2 * Math.atan(Math.tan(hfov / 2) / (this.camera.aspect * this.zoom)) * 180) / Math.PI;
    this.camera.updateProjectionMatrix();
  }

  render(frame: RenderFrame, events: readonly SimEvent[]) {
    const { world, localId, alpha, eye, timeSeconds, dt } = frame;
    const me = world.players.get(localId);

    this.punchPitch *= Math.exp(-PUNCH_RECOVERY * dt);
    this.punchYaw *= Math.exp(-PUNCH_RECOVERY * dt);
    const yaw = frame.yaw + this.punchYaw;
    const pitch = frame.pitch + this.punchPitch;
    this.camera.position.set(eye.x, eye.y, eye.z);
    const cp = Math.cos(pitch);
    this.forward.set(Math.cos(yaw) * cp, Math.sin(yaw) * cp, Math.sin(pitch));
    this.lookTarget.copy(this.camera.position).add(this.forward);
    this.camera.lookAt(this.lookTarget);
    this.right.set(Math.sin(frame.yaw), -Math.cos(frame.yaw), 0);
    this.up.crossVectors(this.right, this.forward);

    const myOwner = playerPortalOwner(localId);
    const colorOf = (owner: PortalOwner, slot: PortalSlot) => portalColor(owner === myOwner, slot);
    this.handleEvents(events, localId, timeSeconds, colorOf, !!frame.predictedFire);
    this.portals.update(world.portals, (p) => world.linkedPortal(p) !== null, (p) => colorOf(p.owner, p.slot), timeSeconds);

    // Players, interpolated between ticks. Your own body is only seen through portals.
    const everyone = [...world.players.values()];
    this.players.sync(everyone.map((p) => p.id), (id) => world.players.get(id)?.team ?? 0);
    this.players.setLayer(localId, PORTAL_ONLY_LAYER);
    for (const p of everyone) {
      this.v1.set(p.prevOrigin.x, p.prevOrigin.y, p.prevOrigin.z);
      this.v2.set(p.origin.x, p.origin.y, p.origin.z);
      this.v1.lerp(this.v2, alpha);
      if (p.id === this.showcaseId) {
        this.placeShowcase(p, timeSeconds);
        continue;
      }
      this.players.place(p.id, {
        x: this.v1.x,
        y: this.v1.y,
        z: this.v1.z,
        yaw: p.yaw,
        pitch: p.pitch,
        vx: p.velocity.x,
        vy: p.velocity.y,
        onGround: p.onGround,
        alive: p.alive,
        shielded: world.tick < p.protectedUntil,
        weapon: WEAPONS[p.weapon]?.id ?? "machinegun",
        vest: p.armor > 0,
      });
    }
    this.players.update(dt);
    this.monsters.update(world.monsters, alpha, world.tick, dt);

    // Tracers and rockets: interpolated, with local shots easing in from the gun muzzle.
    const tracers: { head: THREE.Vector3; dir: THREE.Vector3; travelled: number }[] = [];
    const rockets: { id: number; head: THREE.Vector3; dir: THREE.Vector3; travelled: number }[] = [];
    const grenades: { pos: THREE.Vector3; fuseLeft: number }[] = [];
    const spits: THREE.Vector3[] = [];
    const discs: THREE.Vector3[] = [];
    const live = new Set<number>();
    for (const pr of world.projectiles) {
      live.add(pr.id);
      const head = new THREE.Vector3(pr.prevOrigin.x, pr.prevOrigin.y, pr.prevOrigin.z).lerp(
        this.v2.set(pr.origin.x, pr.origin.y, pr.origin.z),
        alpha,
      );
      const dir = new THREE.Vector3(pr.velocity.x, pr.velocity.y, pr.velocity.z).normalize();
      const conv = this.tracerOffsets.get(pr.id);
      let travelled = Infinity;
      if (conv) {
        const age = timeSeconds - conv.born;
        head.addScaledVector(conv.offset, Math.max(0, 1 - age / TRACER_CONVERGE_SECONDS));
        travelled = age * Math.hypot(pr.velocity.x, pr.velocity.y, pr.velocity.z);
      }
      if (pr.weapon === "rocketlauncher") rockets.push({ id: pr.id, head, dir, travelled });
      else if (pr.weapon === "spit") spits.push(head);
      else if (pr.weapon === "ricochet") discs.push(head);
      else if (pr.weapon === "grenadelauncher") grenades.push({ pos: head, fuseLeft: Math.max(0, ((pr.fuse ?? world.tick) - world.tick) / 60) });
      else tracers.push({ head, dir, travelled });
    }
    for (const id of this.tracerOffsets.keys()) if (!live.has(id)) this.tracerOffsets.delete(id);
    this.effects.update(dt, tracers, rockets, grenades, spits, discs);

    // Pickups: hidden while waiting to respawn.
    world.pickups.forEach((pk, i) => {
      const mesh = this.pickupMeshes[i];
      if (mesh) mesh.visible = world.tick >= pk.availableAtTick;
    });
    for (const obj of this.pickupMeshes) {
      obj.rotation.z = timeSeconds * 2;
      obj.position.z = obj.userData.baseZ + Math.sin(timeSeconds * 3) * 4;
    }

    const speed = me ? Math.hypot(me.velocity.x, me.velocity.y) / MOVE.maxSpeed : 0;
    // Widen the view as you go faster than a normal run: full kick at sprint speed.
    const kick = Math.max(0, Math.min(1, (speed - 1.02) / (MOVE.sprintFactor - 1.02))) * SPEED_FOV_KICK_DEG;
    const eased = this.fovKick + (kick - this.fovKick) * (1 - Math.exp(-6 * dt));
    const zoom = frame.zoom ?? 1;
    if (Math.abs(eased - this.fovKick) > 0.01 || zoom !== this.zoom) {
      this.fovKick = eased;
      this.zoom = zoom;
      this.applyFov();
    }
    // Looking through a scope: the gun is put away.
    this.viewModel.scene.visible = (frame.scope ?? 0) < 0.5;
    this.viewModel.update(dt, speed, !!me?.onGround, !!me?.alive, WEAPONS[me?.weapon ?? 1]?.id ?? "machinegun", me?.spin ?? 0, this.camera, me?.loaded ?? 0);

    if (this.quality.shadows) this.renderer.shadowMap.needsUpdate = true;
    this.portals.renderViews(this.renderer, this.camera, world.portals, (p) => world.linkedPortal(p));
    if (this.composer) {
      this.composer.render(dt);
      return;
    }
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.renderer.clearDepth();
    this.renderer.render(this.viewModel.scene, this.viewModel.camera);
  }

  /** Showcase: this player is drawn going through its poses in place (render only; the sim has it standing still). */
  private showcaseId: PlayerId | null = null;
  /** The pose the showcase model is in, for a caption. */
  showcasePose = "";
  showcase(id: PlayerId) {
    this.showcaseId = id;
  }

  /** The showcase model, in the pose of the moment: each held a few seconds, moving in place. */
  private placeShowcase(p: PlayerState, time: number) {
    const i = Math.floor(time / SHOWCASE_SECONDS) % SHOWCASE_POSES.length;
    const pose = SHOWCASE_POSES[i];
    this.showcasePose = pose.name;
    this.players.place(p.id, {
      x: this.v1.x,
      y: this.v1.y,
      z: this.v1.z,
      yaw: p.yaw,
      pitch: pose.pitch ?? 0,
      vx: Math.cos(p.yaw) * (pose.speed ?? 0),
      vy: Math.sin(p.yaw) * (pose.speed ?? 0),
      onGround: !pose.air,
      alive: !pose.dead,
      shielded: false,
      weapon: WEAPONS[p.weapon]?.id ?? "machinegun",
      // Every other round of poses in a vest.
      vest: Math.floor(time / (SHOWCASE_SECONDS * SHOWCASE_POSES.length)) % 2 === 1,
    });
  }

  /** Bodies are characters (src/characters.ts): `characterOf` says whose is which, null for the built body. */
  useCharacters(characterOf: (id: PlayerId) => string | null, assetsRoot: string) {
    this.players.useCharacters(characterOf, assetsRoot);
    this.monsters.useModels(assetsRoot);
    loadFist(assetsRoot, this.quality.richMaterials)
      .then((fist) => this.viewModel.useFist(fist))
      .catch((e) => console.warn("The fists didn't load; keeping the stand-ins.", e));
    // The gun models replace the built stand-ins in your hands, on bodies and on the floor once they're in.
    loadGuns(assetsRoot, this.quality.richMaterials, this.quality.glowBoost)
      .then(({ guns, items }) => {
        this.viewModel.useGuns(guns);
        this.players.useGuns(guns);
        this.usePickupModels(guns, items);
      })
      .catch((e) => console.warn("Gun models didn't load; keeping the stand-ins.", e));
  }

  /** Pickups become the thing itself (the gun, a trauma case, a vest, an ammo can) over a ring in the pickup's colour. */
  private usePickupModels(guns: GunSet, items: ReadonlyMap<string, THREE.Object3D>) {
    this.pickupKinds.forEach((kind, i) => {
      const model = guns.get(kind as WeaponId)?.object ?? items.get(kind);
      const old = this.pickupMeshes[i];
      if (!model || !old) return;
      const copy = cloneModel(model, this.quality.shadows);
      if (items.has(kind)) copy.scale.setScalar(ITEM_SCALE);
      // Centred on the pickup point, so it turns about its middle.
      const box = new THREE.Box3().setFromObject(copy);
      copy.position.sub(box.getCenter(new THREE.Vector3()));
      const ringMat = new THREE.MeshBasicMaterial({ color: PICKUP_COLORS[kind] ?? 0xffffff, transparent: true, opacity: 0.7, side: THREE.DoubleSide });
      const ring = new THREE.Mesh(new THREE.RingGeometry(14, 15.5, 48), ringMat);
      ring.position.z = -9;
      const holder = new THREE.Group();
      holder.add(copy, ring);
      holder.position.copy(old.position);
      holder.userData.baseZ = old.userData.baseZ;
      holder.visible = old.visible;
      this.scene.remove(old);
      this.scene.add(holder);
      this.pickupMeshes[i] = holder;
    });
  }

  /** Debug overlay: coloured line segments (pairs of points), drawn through walls. Replaces any earlier set. */
  setDebugLines(positions: number[], colors: number[]) {
    this.debugLines?.geometry.dispose();
    if (this.debugLines) this.scene.remove(this.debugLines);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.7, depthTest: false });
    this.debugLines = new THREE.LineSegments(geo, mat);
    this.debugLines.renderOrder = 10;
    this.scene.add(this.debugLines);
  }

  /** Your weapon going off: kick, view punch and muzzle flash (a punch has no flash). */
  /** You began loading the gun in hand. */
  localLoad(weapon: WeaponId) {
    this.viewModel.startLoad(weaponById(weapon).loadTicks * TICK_DT);
  }

  localShot(weapon: WeaponId) {
    this.viewModel.fire(weapon);
    const punch = SHOT_PUNCH[weapon];
    this.punchPitch += punch;
    this.punchYaw += (Math.random() - 0.5) * punch * 0.7;
    if (weapon !== "fists") this.effects.muzzleFlash(this.muzzle(this.v2));
  }

  /** World position of the gun muzzle for the current view. */
  private muzzle(out: THREE.Vector3): THREE.Vector3 {
    return out
      .copy(this.camera.position)
      .addScaledVector(this.forward, 24)
      .addScaledVector(this.right, 7)
      .addScaledVector(this.up, -6);
  }

  private handleEvents(
    events: readonly SimEvent[],
    localId: PlayerId,
    now: number,
    colorOf: (owner: PortalOwner, slot: PortalSlot) => THREE.ColorRepresentation,
    predictedFire: boolean,
  ) {
    for (const e of events) {
      switch (e.type) {
        case "portalShot": {
          const from = e.player === localId ? this.muzzle(this.v1) : this.v1.set(e.origin.x, e.origin.y, e.origin.z);
          const to = this.v2.set(e.end.x, e.end.y, e.end.z);
          // The beam shows which end you fired, even when it fizzles; grey sparks say it didn't stick.
          const color = colorOf(e.owner, e.slot);
          this.effects.beam(from, to, color);
          const normal = new THREE.Vector3(e.normal.x, e.normal.y, e.normal.z);
          if (normal.lengthSq() > 0) this.effects.splash(to, normal, e.portal === null ? FIZZLE_COLOR : color, e.portal === null ? 10 : 28);
          if (e.player === localId) this.punchPitch += 0.003;
          break;
        }
        case "shotThroughPortal":
          // The tracer starts fresh out of the exit: no offset, tail grows from the exit.
          this.tracerOffsets.set(e.projectile, { offset: new THREE.Vector3(), born: now });
          break;
        case "load":
          this.players.startLoad(e.player, weaponById(e.weapon).loadTicks * TICK_DT);
          break;
        case "fire":
          this.players.fired(e.player);
          if (e.player !== localId) break;
          if (!predictedFire) this.localShot(e.weapon);
          if (e.projectile < 0) break;
          this.muzzle(this.v1);
          // The shot really leaves the eye; draw it leaving the gun and drift onto the true path.
          this.tracerOffsets.set(e.projectile, {
            offset: this.v1.clone().sub(new THREE.Vector3(e.origin.x, e.origin.y, e.origin.z)),
            born: now,
          });
          break;
        case "impact": {
          const pos = new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z);
          const normal = new THREE.Vector3(e.normal.x, e.normal.y, e.normal.z);
          if (e.weapon === "fists") this.effects.dust(pos, normal);
          else if (e.weapon === "spit") this.effects.splash(pos, normal, 0x9cff3a, 18);
          else this.effects.wallImpact(pos, normal);
          break;
        }
        case "explosion":
          this.effects.explosion(new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z), e.radius);
          if (e.owner === localId) this.punchPitch += 0.004;
          break;
        case "trail": {
          // Your own trail starts at your gun's muzzle, not your eye.
          const segments = e.segments.map(([a, b]) => [new THREE.Vector3(a.x, a.y, a.z), new THREE.Vector3(b.x, b.y, b.z)] as [THREE.Vector3, THREE.Vector3]);
          if (e.player === localId && segments.length) segments[0][0] = this.muzzle(new THREE.Vector3());
          // The railgun leaves a lingering trail; the laser a thin red beam while held; the chaingun a flicker.
          if (e.weapon === "laser") this.effects.trail(segments, 0xff3030, 0.06, 0.6, false);
          else if (e.weapon === "chaingun") this.effects.trail(segments, 0xffe08a, 0.04, 0.5, false);
          else this.effects.trail(segments, RAIL_COLOR);
          break;
        }
        case "shielded":
          // Spawn protection soaked it up: sparks, no flinch.
          if (e.victim !== localId) this.effects.playerImpact(new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z), this.v2.copy(this.forward));
          break;
        case "hit":
          if (isMonsterId(e.victim)) this.monsters.hit(e.victim);
          else this.players.hit(e.victim);
          if (e.victim === localId) {
            this.punchPitch += 0.02;
            this.punchYaw += (Math.random() - 0.5) * 0.04;
          } else {
            this.v2.copy(this.forward);
            this.effects.playerImpact(new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z), this.v2);
          }
          break;
      }
    }
  }
}

/** A pickup that's a weapon: a little gun shape, about the size of the editor's box. */
function weaponPickupShape(mat: THREE.Material): THREE.Object3D {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(22, 5, 6), mat);
  const barrel = new THREE.Mesh(new THREE.BoxGeometry(10, 3, 3), mat);
  barrel.position.set(14, 0, 1);
  const grip = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 8), mat);
  grip.position.set(-6, 0, -6);
  g.add(body, barrel, grip);
  return g;
}
