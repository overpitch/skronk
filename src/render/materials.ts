/**
 * How each texture's surface behaves under light: how rough or shiny, how
 * metallic, how strongly its surface detail (normal map) shows. Full quality
 * uses these with physically based materials; Light quality ignores them.
 * Textures not listed get the default: rough, not metallic.
 */
export interface SurfaceLook {
  /** 0 mirror-smooth .. 1 fully rough. */
  roughness: number;
  /** 0 not metal .. 1 bare metal. */
  metalness: number;
  /** How strongly the normal map shows. */
  bump: number;
}

const DEFAULT: SurfaceLook = { roughness: 0.85, metalness: 0, bump: 1 };

const LOOKS: Record<string, Partial<SurfaceLook>> = {
  "base/floor": { roughness: 0.8, bump: 1 },
  "base/wall": { roughness: 0.9, bump: 1.2 },
  "base/ceiling": { roughness: 0.6, metalness: 0.3, bump: 0.8 },
  "base/trim": { roughness: 0.45, metalness: 0.35, bump: 1 },
  "base/portal_panel": { roughness: 0.35, bump: 0.6 },
};

export const surfaceLook = (texture: string): SurfaceLook => ({ ...DEFAULT, ...LOOKS[texture] });
