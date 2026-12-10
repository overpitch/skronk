/**
 * Loads a .glb, unpacking Draco-compressed geometry if it has any (the guns, compressed by
 * `tools/blender/guns.py`, and characters put through `tools/compress-models.mjs`). The
 * decoder comes with three, is bundled with the game and is only fetched when needed.
 */
import * as THREE from "three";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import dracoWasm from "three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url";
import dracoWrapper from "three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url";

const BUNDLED: Record<string, string> = { "draco_decoder.wasm": dracoWasm, "draco_wasm_wrapper.js": dracoWrapper };

/** One decoder for all the loads under way; its workers are let go when the last one ends. */
let draco: DRACOLoader | null = null;
let busy = 0;

export async function loadGltf(url: string) {
  draco ??= new DRACOLoader(new THREE.LoadingManager().setURLModifier((name) => BUNDLED[name] ?? name));
  busy++;
  try {
    return await new GLTFLoader().setDRACOLoader(draco).loadAsync(url);
  } finally {
    if (--busy === 0) {
      draco.dispose();
      draco = null;
    }
  }
}
