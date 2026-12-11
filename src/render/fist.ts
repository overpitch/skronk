/**
 * The bare fist in your own view when you carry no gun (`assets/models/fist.glb`, made by
 * `tools/blender/fists.py`): a right forearm and clenched hand, Z up, facing +X, the middle
 * of the fist at the origin, the thumb on +Y. `ViewModel.useFist` mirrors it for the left.
 */
import * as THREE from "three";
import { loadGltf } from "./gltf";

export async function loadFist(assetsRoot: string, rich: boolean): Promise<THREE.Object3D> {
  const gltf = await loadGltf(`${assetsRoot}/models/fist.glb`);
  // glTF is Y up; the game is Z up.
  const turned = new THREE.Group();
  turned.rotation.x = Math.PI / 2;
  turned.add(gltf.scene);
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const skin = mesh.material as THREE.MeshStandardMaterial;
    if (skin.map) skin.map.anisotropy = 4;
    // Full's lights on what you hold are set for dark guns: skin needs holding back, and its texture bringing out.
    if (rich) skin.color.setRGB(0.5, 0.45, 0.42);
    else skin.color.setRGB(1.25, 1.2, 1.15);
    skin.normalScale.setScalar(2.2);
    if (!rich) mesh.material = new THREE.MeshLambertMaterial({ map: skin.map, color: skin.color, vertexColors: skin.vertexColors });
  });
  const object = new THREE.Group();
  object.add(turned);
  return object;
}
