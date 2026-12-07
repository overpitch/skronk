/**
 * Armour for rigged soldiers: hard, faceted plates pinned to the skeleton's
 * bones, so they ride the animation rigidly the way real armour does. Dark
 * gunmetal plates, shoulders painted in the player's colour, a helmet with a
 * glowing visor slit and glowing accent lines (the glow pass picks those out).
 *
 * Built from the skeleton's rest pose: `joint(name)` gives a bone's position in
 * model space (map units, Z up, +X forward, +Y left, feet at z = 0), so pieces
 * are placed and sized from the body itself and fit any rig with these bone names.
 */
import * as THREE from "three";

export interface ArmourMaterials {
  /** Dark gunmetal plates. */
  plate: THREE.Material;
  /** Painted in the player's colour (shoulders, chest flash). */
  paint: THREE.Material;
  /** Glowing accents and visor, in the player's colour. */
  glow: THREE.Material;
}

/** A piece and the bone it rides on; the mesh is placed in model space (rest pose). */
export interface ArmourPiece {
  bone: string;
  mesh: THREE.Mesh;
}

const Z = new THREE.Vector3(0, 0, 1);

/** A faceted tube along +Z from 0 to `length` (n sides), wider at the bottom or top. */
function tube(length: number, r0: number, r1: number, sides = 6): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r0, length, sides, 1);
  g.rotateX(Math.PI / 2);
  g.translate(0, 0, length / 2);
  return g;
}

export function buildArmour(joint: (name: string) => THREE.Vector3, mats: ArmourMaterials): ArmourPiece[] {
  const pieces: ArmourPiece[] = [];
  const put = (bone: string, geo: THREE.BufferGeometry, mat: THREE.Material, pos: THREE.Vector3, quat?: THREE.Quaternion, scale?: THREE.Vector3) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.copy(pos);
    if (quat) m.quaternion.copy(quat);
    if (scale) m.scale.copy(scale);
    pieces.push({ bone, mesh: m });
    return m;
  };
  /** A piece running along a limb from joint `a` towards `b`, starting `from` and ending `to` of the way. */
  const along = (bone: string, a: string, b: string, make: (len: number) => THREE.BufferGeometry, mat: THREE.Material, from = 0, to = 1, offset?: THREE.Vector3) => {
    const pa = joint(a);
    const pb = joint(b);
    const dir = pb.clone().sub(pa);
    const len = dir.length();
    dir.normalize();
    const start = pa.clone().addScaledVector(dir, len * from);
    if (offset) start.add(offset);
    return put(bone, make(len * (to - from)), mat, start, new THREE.Quaternion().setFromUnitVectors(Z, dir));
  };
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const box = (x: number, y: number, z: number) => new THREE.BoxGeometry(x, y, z);

  // Head: a faceted helmet over the head, a ridge, a jaw guard and the visor slit.
  const head = joint("Head");
  const neck = joint("neck_01");
  const crown = head.clone().add(v(0.4, 0, 3.2));
  const helmet = put("Head", new THREE.SphereGeometry(4.3, 7, 5), mats.plate, crown, undefined, v(1.15, 0.95, 1.05));
  helmet.rotation.z = Math.PI / 7; // a facet faces forward
  put("Head", box(8.5, 0.9, 1.4), mats.paint, crown.clone().add(v(-0.5, 0, 4.4))); // ridge front to back
  put("Head", box(1.6, 6.4, 0.7), mats.glow, crown.clone().add(v(4.7, 0, 0.6))); // visor slit
  const jaw = put("Head", box(3.2, 6.6, 2.6), mats.plate, crown.clone().add(v(3.6, 0, -2.4)));
  jaw.rotation.y = 0.35;
  put("neck_01", tube(neck.distanceTo(head) + 1.5, 2.6, 2.3, 6), mats.plate, neck.clone().add(v(0, 0, -0.5)));

  // Torso: a heavy chest plate, a back unit with glowing vents, banded belly and a belt.
  const chest = joint("spine_03");
  const ribs = joint("spine_02");
  const belly = joint("spine_01");
  const pelvis = joint("pelvis");
  const chestPlate = put("spine_03", tube(7.5, 6.2, 7.0, 6), mats.plate, chest.clone().add(v(0.4, 0, -2.2)), undefined, v(0.72, 1, 1));
  chestPlate.rotation.z = Math.PI / 6;
  put("spine_03", box(1.0, 3.6, 4.4), mats.paint, chest.clone().add(v(4.7, 0, 1.4))); // chest flash
  for (const side of [1, -1]) {
    const line = put("spine_03", box(0.4, 0.4, 4.2), mats.glow, chest.clone().add(v(4.6, 2.6 * side, 0.8)));
    line.rotation.x = 0.45 * side;
  }
  put("spine_03", box(4.2, 8.6, 7.4), mats.plate, chest.clone().add(v(-5.6, 0, 1.0))); // back unit
  for (const side of [1, -1]) put("spine_03", box(0.6, 1.2, 4.6), mats.glow, chest.clone().add(v(-7.8, 2.4 * side, 1.2)));
  put("spine_02", tube(3.2, 5.0, 5.4, 6), mats.plate, ribs.clone().add(v(0.3, 0, -0.6)), undefined, v(0.72, 1, 1));
  put("spine_01", tube(3.0, 4.8, 5.0, 6), mats.plate, belly.clone().add(v(0.2, 0, -0.8)), undefined, v(0.72, 1, 1));
  put("pelvis", tube(3.6, 5.6, 5.2, 8), mats.plate, pelvis.clone().add(v(0, 0, -1.6)), undefined, v(0.72, 1, 1));
  put("pelvis", box(1.0, 3.0, 4.2), mats.plate, pelvis.clone().add(v(4.2, 0, -3.0))); // groin plate

  // Arms (both sides): a big angular shoulder plate in the player's colour, plated upper arm, a gauntlet with a glowing line.
  for (const s of ["l", "r"]) {
    const side = s === "l" ? 1 : -1;
    const pad = along(`upperarm_${s}`, `upperarm_${s}`, `lowerarm_${s}`, (len) => tube(len, 3.8, 2.6, 5), mats.paint, -0.12, 0.32, v(0, 0, 0.8));
    pad.scale.set(1.05, 1, 1);
    along(`upperarm_${s}`, `upperarm_${s}`, `lowerarm_${s}`, (len) => tube(len, 2.1, 1.8, 6), mats.plate, 0.3, 0.95);
    along(`lowerarm_${s}`, `lowerarm_${s}`, `hand_${s}`, (len) => tube(len, 1.9, 2.3, 6), mats.plate, 0.05, 1.0);
    along(`lowerarm_${s}`, `lowerarm_${s}`, `hand_${s}`, (len) => box(0.5, 0.5, len), mats.glow, 0.25, 0.85, v(0, 0, 2.3));
    put(`hand_${s}`, box(3.0, 2.6, 2.2), mats.plate, joint(`hand_${s}`).clone().add(v(0, 1.6 * side, 0)));

    // Legs: plated thigh, an angular knee guard, a shin plate with a glowing line, a heavy boot.
    along(`thigh_${s}`, `thigh_${s}`, `calf_${s}`, (len) => tube(len, 3.0, 2.4, 6), mats.plate, 0.08, 0.9);
    along(`thigh_${s}`, `thigh_${s}`, `calf_${s}`, (len) => box(0.7, 2.2, len), mats.paint, 0.2, 0.7, v(2.9, 0, 0)); // stripe down the front
    const knee = joint(`calf_${s}`);
    put(`calf_${s}`, new THREE.OctahedronGeometry(2.3), mats.plate, knee.clone().add(v(2.2, 0, 0.4)), undefined, v(0.8, 1, 1.2));
    along(`calf_${s}`, `calf_${s}`, `foot_${s}`, (len) => tube(len, 2.4, 1.9, 6), mats.plate, 0.12, 0.92);
    along(`calf_${s}`, `calf_${s}`, `foot_${s}`, (len) => box(0.5, 0.5, len), mats.glow, 0.25, 0.75, v(2.3, 0, 0));
    const ankle = joint(`foot_${s}`);
    const toe = joint(`ball_leaf_${s}`);
    const bootLen = toe.x - ankle.x + 2.5;
    put(`foot_${s}`, box(bootLen, 4.0, 3.2), mats.plate, v((toe.x + ankle.x) / 2, ankle.y, 1.6));
  }
  return pieces;
}
