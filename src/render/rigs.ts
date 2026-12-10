/**
 * Rigged models (glTF with a skeleton and animations) for bodies: what each model
 * is called inside (bones, clips), how it's loaded, and the bone helpers that bend
 * it to the game: the upper body turned to the aim, arms reaching for the gun
 * (two-bone IK).
 *
 * The characters are Mixamo models converted by `tools/blender/character.py`: one
 * skeleton for all (bones renamed without the "mixamorig:" prefix), the motions in
 * `tools/blender/mixamo-motions.glb` (rifle idle, walk, run, sprint, jump, death)
 * baked onto each. The zombie has Quaternius's motions (ual-motions.glb) and its own death.
 */
import * as THREE from "three";
import { loadGltf } from "./gltf";

export interface RigDef {
  /** File under assets/models/. */
  file: string;
  /** Height of the body in map units once scaled (the hit box is 56). */
  height: number;
  bones: {
    /** Turned with the aim (a share of the pitch, and back against the legs' turn). */
    spine: string;
    head: string;
    rightArm: [upper: string, lower: string, hand: string];
    leftArm: [upper: string, lower: string, hand: string];
  };
  clips: { idle: string; walk: string; run: string; sprint: string; jump: string; death: string };
  /**
   * Ground speeds (units/s) the walk, run and sprint clips play at normal speed. A bit
   * above the motions' own pace (game movement is quicker than life): the feet slide
   * a little rather than the legs whirring.
   */
  walkSpeed: number;
  runSpeed: number;
  sprintSpeed: number;
  /**
   * Skin and cloth: how much duller than its file says (1: as is). Mixamo's files call
   * everything half metal, which makes arms look chromed and white cloth glare, so the
   * metal comes off too. Left out for the robots, which keep theirs.
   */
  matte?: number;
}

/** A Mixamo character converted by tools/blender/character.py. */
const mixamo = (file: string, matte?: number, height = 54): RigDef => ({
  file,
  height,
  matte,
  bones: {
    spine: "Spine1",
    head: "Head",
    rightArm: ["RightArm", "RightForeArm", "RightHand"],
    leftArm: ["LeftArm", "LeftForeArm", "LeftHand"],
  },
  clips: { idle: "Idle", walk: "Walk", run: "Run", sprint: "Sprint", jump: "Jump", death: "Death" },
  walkSpeed: 80,
  runSpeed: 250,
  sprintSpeed: 380,
});

/** Every character by id (src/characters.ts lists who can pick which). */
export const RIGS: Record<string, RigDef> = {
  spectre: mixamo("spectre.glb", 1),
  trooper: mixamo("trooper.glb", 1.4),
  hazmat: mixamo("hazmat.glb", 1.4),
  sweater: mixamo("sweater.glb", 2),
  jacket: mixamo("jacket.glb", 1.4),
  tshirt: mixamo("tshirt.glb", 1.8),
  xbot: mixamo("xbot.glb"),
  ybot: mixamo("ybot.glb"),
  // Horde's shamblers.
  zombie: mixamo("zombie.glb", 1.4, 58),
};

/** A loaded model, ready to copy per player. */
export interface RigAsset {
  def: RigDef;
  /** The model, already turned Z-up and +X forward and scaled to `height`, feet at z = 0. */
  scene: THREE.Object3D;
  clips: THREE.AnimationClip[];
}

/** Loads a model; `light`: its lighter copy (fewer triangles, smaller textures; `name.light.glb`) for Light quality. */
export async function loadRig(def: RigDef, assetsRoot: string, light = false): Promise<RigAsset> {
  const file = light ? def.file.replace(/\.glb$/, ".light.glb") : def.file;
  const gltf = await loadGltf(`${assetsRoot}/models/${file}`);
  if (def.matte !== undefined) {
    const mats = new Set<THREE.MeshStandardMaterial>();
    gltf.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) mats.add(mesh.material as THREE.MeshStandardMaterial);
    });
    for (const m of mats) {
      m.metalness = 0;
      m.roughness *= def.matte; // past 1 is fine: it scales the roughness map, and the shader caps the result
    }
  }
  // glTF is Y-up facing +Z; the game is Z-up facing +X.
  const turned = new THREE.Group();
  // glTF x, y (up), z (forward) become the game's y (left), z (up), x (forward).
  gltf.scene.quaternion.setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0)),
  );
  turned.add(gltf.scene);
  turned.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(turned);
  const scale = def.height / Math.max(1e-6, box.max.z - box.min.z);
  turned.scale.setScalar(scale);
  turned.position.z = -box.min.z * scale;
  const scene = new THREE.Group();
  scene.add(turned);
  scene.updateMatrixWorld(true);
  return { def, scene, clips: gltf.animations };
}

const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();
const qc = new THREE.Quaternion();
const va = new THREE.Vector3();
const vb = new THREE.Vector3();

/** Turns a bone in world space so the world direction `from` becomes `to`. Children follow. */
export function turnBone(bone: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3) {
  if (!bone.parent) return;
  qa.setFromUnitVectors(va.copy(from).normalize(), vb.copy(to).normalize());
  bone.getWorldQuaternion(qb);
  qb.premultiply(qa); // new world rotation
  bone.parent.getWorldQuaternion(qc).invert();
  bone.quaternion.copy(qc.multiply(qb));
  bone.updateMatrixWorld(true);
}

/** Rotates a bone about a world-space axis. */
export function rotateBoneWorld(bone: THREE.Object3D, axis: THREE.Vector3, angle: number) {
  if (!bone.parent || angle === 0) return;
  qa.setFromAxisAngle(axis, angle);
  bone.getWorldQuaternion(qb);
  qb.premultiply(qa);
  bone.parent.getWorldQuaternion(qc).invert();
  bone.quaternion.copy(qc.multiply(qb));
  bone.updateMatrixWorld(true);
}

const s = new THREE.Vector3();
const e = new THREE.Vector3();
const h = new THREE.Vector3();
const n = new THREE.Vector3();
const p = new THREE.Vector3();
const want = new THREE.Vector3();

/**
 * Two-bone IK: bends upper and lower so the hand reaches `target`, the elbow
 * bending towards `pole` (a world direction, e.g. down and out). Matrices must be current.
 */
export function reach(upper: THREE.Object3D, lower: THREE.Object3D, hand: THREE.Object3D, target: THREE.Vector3, pole: THREE.Vector3) {
  upper.getWorldPosition(s);
  lower.getWorldPosition(e);
  hand.getWorldPosition(h);
  const a = s.distanceTo(e);
  const b = e.distanceTo(h);
  n.copy(target).sub(s);
  const d = Math.min(n.length(), (a + b) * 0.999);
  if (d < 1e-4 || a < 1e-4 || b < 1e-4) return;
  n.normalize();
  const cosA = Math.max(-1, Math.min(1, (a * a + d * d - b * b) / (2 * a * d)));
  p.copy(pole).addScaledVector(n, -pole.dot(n)).normalize();
  // Where the elbow should be.
  want.copy(s).addScaledVector(n, a * cosA).addScaledVector(p, a * Math.sqrt(1 - cosA * cosA));
  turnBone(upper, va.copy(e).sub(s), vb.copy(want).sub(s));
  lower.getWorldPosition(e);
  hand.getWorldPosition(h);
  turnBone(lower, va.copy(h).sub(e), vb.copy(target).sub(e));
}
