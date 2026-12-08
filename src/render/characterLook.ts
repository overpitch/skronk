/**
 * A character's materials as a player wears them: the model's own textures, plus
 * a rim of light in the player's colour round the silhouette (so any skin, even a
 * black suit in a dark corner, reads as that player) and the white flash of a hit
 * or spawn protection. Added into three's own shaders, so the lighting is unchanged.
 */
import * as THREE from "three";

export interface CharacterLook {
  /** The player's colour; the rim is drawn in it. */
  rim: { value: THREE.Color };
  /** 0..1 white flash (hits, spawn protection). */
  flash: { value: number };
}

/** How sharply the rim falls off towards the middle of the body (higher: thinner). */
const RIM_POWER = 3;

/**
 * Adds the rim and flash to a lit material (Standard or Lambert). `rimStrength`:
 * how bright the rim is at the very edge (more than 1 glows when there's glow).
 */
export function wearLook(mat: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial, look: CharacterLook, rimStrength: number) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.rimColor = look.rim;
    shader.uniforms.flash = look.flash;
    shader.fragmentShader = shader.fragmentShader
      .replace("void main() {", `uniform vec3 rimColor;\nuniform float flash;\nvoid main() {`)
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        float rimFacing = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
        totalEmissiveRadiance += rimColor * (${rimStrength.toFixed(3)} * pow(1.0 - rimFacing, ${RIM_POWER.toFixed(2)}));
        totalEmissiveRadiance += vec3(flash);`,
      );
  };
  // Every player's copy is the same shader; only the uniforms differ.
  mat.customProgramCacheKey = () => `character-look:${rimStrength.toFixed(3)}`;
  mat.needsUpdate = true;
}
