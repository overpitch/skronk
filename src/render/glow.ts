/**
 * Glow: materials for bright things (effects, glow strips, portal rims) are drawn
 * brighter than white in Full quality, so the bloom pass picks them out and walls
 * stay crisp. Each material is brightened once however many models share it.
 */
import * as THREE from "three";

const boosted = new WeakSet<THREE.Material>();

/** Multiplies a material's colour by `factor`, once. */
export function brighten(mat: THREE.Material & { color: THREE.Color }, factor: number) {
  if (factor === 1 || boosted.has(mat)) return;
  boosted.add(mat);
  mat.color.multiplyScalar(factor);
}

/** Brightens every unlit (MeshBasic) material under `root`: the glow strips, visors, lenses. */
export function brightenGlowParts(root: THREE.Object3D, factor: number) {
  if (factor === 1) return;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if ((m as THREE.MeshBasicMaterial).isMeshBasicMaterial && !m.transparent) brighten(m as THREE.MeshBasicMaterial, factor);
    }
  });
}
