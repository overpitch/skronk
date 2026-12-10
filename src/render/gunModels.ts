/**
 * The guns' models (`assets/models/guns.glb`, built by `tools/blender/guns.py`): one per
 * weapon, shared by the gun in your hands, the guns other players hold and the weapon
 * pickups. Each comes in the game's frame (Z up, +X forward, map units), with its
 * origin at the right hand's grip and the support hand and muzzle measured from there.
 * The same file holds the pickups that aren't guns (`ITEM_MODELS`: trauma case, vest, ammo can).
 *
 * Materials named `glow*` become unlit and are brightened for the glow pass. In Light
 * quality the rest become plain lit colour (Lambert) instead of metal and polymer.
 */
import * as THREE from "three";
import { brighten } from "./glow";
import { loadGltf } from "./gltf";
import type { WeaponId } from "../sim/weapons";

export interface GunModel {
  /** The gun, Z up, facing +X, the grip at the origin. Clone it (`cloneGun`) before use. */
  readonly object: THREE.Object3D;
  /** Where the left hand holds it, from the grip. */
  readonly support: THREE.Vector3;
  /** The end of the barrel, from the grip. */
  readonly muzzle: THREE.Vector3;
  /** How far back the gun goes (the butt of its stock), from the grip: negative is behind it. */
  readonly rear: number;
  /** Where spent cases fly out, from the grip (the chaingun). Also on `object.userData.eject`. */
  readonly eject: THREE.Vector3 | null;
}

export type GunSet = ReadonlyMap<WeaponId, GunModel>;

/** Pickups that aren't guns, by pickup kind. */
export const ITEM_MODELS: readonly string[] = ["health", "armor", "ammo"];

/** Everything in the file: the guns, and the other pickups' models (clone before use). */
interface Models {
  guns: GunSet;
  items: ReadonlyMap<string, THREE.Object3D>;
}

let loading: Promise<Models> | null = null;

/** Loads the models once; every caller gets the same set. */
export function loadGuns(assetsRoot: string, rich: boolean, glowBoost: number): Promise<Models> {
  loading ??= load(assetsRoot, rich, glowBoost);
  return loading;
}

async function load(assetsRoot: string, rich: boolean, glowBoost: number): Promise<Models> {
  const gltf = await loadGltf(`${assetsRoot}/models/guns.glb`);
  const swapped = new Map<THREE.Material, THREE.Material>();
  const material = (m: THREE.Material): THREE.Material => {
    let out = swapped.get(m);
    if (out) return out;
    const std = m as THREE.MeshStandardMaterial;
    if (m.name.startsWith("glow")) {
      const basic = new THREE.MeshBasicMaterial({ color: std.emissive.clone(), name: m.name });
      brighten(basic, 1 + (glowBoost - 1) * 0.7);
      out = basic;
    } else if (!rich) {
      // Without reflections dark metal reads as black, so lift it a little (bright metals as they are).
      const lift = Math.max(std.color.r, std.color.g, std.color.b) < 0.1 ? 1 + std.metalness * 1.5 : 1;
      out = new THREE.MeshLambertMaterial({ color: std.color.clone().multiplyScalar(lift), name: m.name });
    } else {
      out = m;
    }
    swapped.set(m, out);
    return out;
  };

  const set = new Map<WeaponId, GunModel>();
  const items = new Map<string, THREE.Object3D>();
  for (const root of [...gltf.scene.children]) {
    const id = root.name as WeaponId;
    // glTF is Y up; the game (and the Blender file) is Z up.
    const turned = new THREE.Group();
    turned.rotation.x = Math.PI / 2;
    turned.add(root);
    turned.updateMatrixWorld(true);
    const mark = (name: string) => root.getObjectByName(`${id}_${name}`)?.getWorldPosition(new THREE.Vector3()) ?? null;
    const at = (name: string) => mark(name) ?? new THREE.Vector3();
    const grip = at("grip");
    const support = at("support").sub(grip);
    const muzzle = at("muzzle").sub(grip);
    const eject = mark("eject")?.sub(grip) ?? null;
    const rear = new THREE.Box3().setFromObject(turned).min.x - grip.x;
    turned.position.copy(grip).negate();
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) mesh.material = Array.isArray(mesh.material) ? mesh.material.map(material) : material(mesh.material);
      if (o.name.endsWith("_spinner")) o.userData.spinner = "x"; // turns about the barrel axis
      const belt = /_belt(\d+)$/.exec(o.name);
      if (belt) o.userData.belt = Number(belt[1]); // a hinged belt segment (gunMotion.ts)
    });
    const object = new THREE.Group();
    object.add(turned);
    object.name = id;
    if (ITEM_MODELS.includes(root.name)) {
      items.set(root.name, object);
      continue;
    }
    if (eject) object.userData.eject = { x: eject.x, y: eject.y, z: eject.z };
    set.set(id, { object, support, muzzle, rear, eject });
  }
  return { guns: set, items };
}

/** A copy of a gun to place in a scene (shares geometry and materials). */
export function cloneGun(gun: GunModel, castShadow = false): THREE.Object3D {
  return cloneModel(gun.object, castShadow);
}

export function cloneModel(model: THREE.Object3D, castShadow = false): THREE.Object3D {
  const copy = model.clone(true);
  if (castShadow) copy.traverse((o) => (o.castShadow = true));
  return copy;
}

/** Turns the chaingun's barrels (anything marked as a spinner, about the axis it names) by `angle`. */
export function spinGun(root: THREE.Object3D, angle: number) {
  root.traverse((o) => {
    const axis = o.userData.spinner as "x" | "y" | "z" | undefined;
    if (axis) o.rotation[axis] += angle;
  });
}
