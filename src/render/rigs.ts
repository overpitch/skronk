/**
 * Rigged models (glTF with a skeleton and animations) for player bodies: what
 * each model is called inside (bones, clips, the material to tint), how it's
 * loaded, and the bone helpers that bend it to the game: the upper body turned
 * to the aim, arms reaching for the gun (two-bone IK).
 *
 * A trial for now (`?rig=robot`); the body code in players.ts uses it in place
 * of the built-from-shapes body when one is loaded.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

export interface RigDef {
  /** File under assets/models/. */
  file: string;
  /** Height of the body in map units once scaled (the hit box is 56). */
  height: number;
  /** Material whose colour becomes the player's colour. */
  tint: string;
  bones: {
    /** Turned with the aim (a share of the pitch, and back against the legs' turn). */
    spine: string;
    head: string;
    rightArm: [upper: string, lower: string, hand: string];
    leftArm: [upper: string, lower: string, hand: string];
  };
  clips: { idle: string; walk: string; run: string; jump: string; death: string };
  /** Ground speed (units/s) at which the walk and run clips look right at normal speed. */
  walkSpeed: number;
  runSpeed: number;
}

export const RIGS: Record<string, RigDef> = {
  robot: {
    file: "robot.glb",
    height: 54,
    tint: "Main",
    bones: {
      spine: "Torso",
      head: "Head",
      rightArm: ["UpperArm.R", "LowerArm.R", "Palm2.R"],
      leftArm: ["UpperArm.L", "LowerArm.L", "Palm2.L"],
    },
    clips: { idle: "Robot_Idle", walk: "Robot_Walking", run: "Robot_Running", jump: "Robot_Jump", death: "Robot_Death" },
    walkSpeed: 110,
    runSpeed: 300,
  },
};

/** A loaded model, ready to copy per player. */
export interface RigAsset {
  def: RigDef;
  /** The model, already turned Z-up and +X forward and scaled to `height`, feet at z = 0. */
  scene: THREE.Object3D;
  clips: THREE.AnimationClip[];
}

export async function loadRig(def: RigDef, assetsRoot: string): Promise<RigAsset> {
  const gltf = await new GLTFLoader().loadAsync(`${assetsRoot}/models/${def.file}`);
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
