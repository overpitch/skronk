import * as THREE from "three";

/**
 * Loads `<root>/<name>.png`. Surfaces carry UVs in texels, so each texture's
 * `repeat` is set to 1/size once its real size is known. Missing textures get a
 * generated checkerboard so a typo shows up clearly instead of breaking the map.
 */
/**
 * Puts a loaded image into a texture that's been showing a stand-in. The GPU's
 * copy is thrown away first: its storage is fixed at the stand-in's size, and a
 * bigger image wouldn't fit (the stand-in would stay on screen).
 */
function swapImage(tex: THREE.Texture, loaded: THREE.Texture) {
  const img = loaded.image as { width: number; height: number };
  tex.dispose();
  tex.image = loaded.image;
  tex.repeat.set(1 / img.width, 1 / img.height);
  tex.needsUpdate = true;
}

export class TextureLibrary {
  private cache = new Map<string, THREE.Texture>();
  private loader = new THREE.TextureLoader();

  constructor(
    private root: string,
    private maxAnisotropy: number,
    /** Where normal maps live (same names as the textures), or null for none. */
    private normalsRoot: string | null = null,
  ) {}

  /**
   * The normal map for a texture (surface detail), from `<normalsRoot>/<name>.png`, or
   * null if this library has no normals folder. Until it loads (or if there's none for
   * this texture) it's flat, so the surface just looks plain.
   */
  normal(name: string): THREE.Texture | null {
    if (!this.normalsRoot) return null;
    const key = `normal:${name}`;
    let tex = this.cache.get(key);
    if (tex) return tex;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "rgb(128,128,255)"; // pointing straight out: no detail
    ctx.fillRect(0, 0, 1, 1);
    tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.NoColorSpace; // directions, not colours
    tex.anisotropy = this.maxAnisotropy;
    this.cache.set(key, tex);
    const t = tex;
    this.loader.load(
      `${this.normalsRoot}/${name}.png`,
      (loaded) => {
        swapImage(t, loaded);
      },
      undefined,
      () => {}, // no normal map for this texture: it stays flat
    );
    return tex;
  }

  get(name: string): THREE.Texture {
    let tex = this.cache.get(name);
    if (tex) return tex;
    tex = this.placeholder(name);
    this.cache.set(name, tex);
    const url = `${this.root}/${name}.png`;
    this.loader.load(
      url,
      (loaded) => {
        swapImage(tex!, loaded);
        tex!.magFilter = THREE.LinearFilter; // the checkerboard's crisp squares were for the stand-in only
      },
      undefined,
      () => console.warn(`[textures] missing ${url}, using placeholder`),
    );
    return tex;
  }

  private placeholder(name: string): THREE.Texture {
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d")!;
    let h = 0;
    for (const c of name) h = (h * 31 + c.charCodeAt(0)) | 0;
    const hue = Math.abs(h) % 360;
    for (let y = 0; y < size; y += 16) {
      for (let x = 0; x < size; x += 16) {
        ctx.fillStyle = ((x + y) / 16) % 2 ? `hsl(${hue} 70% 55%)` : `hsl(${hue} 50% 25%)`;
        ctx.fillRect(x, y, 16, 16);
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.maxAnisotropy;
    tex.magFilter = THREE.NearestFilter;
    tex.repeat.set(1 / size, 1 / size);
    return tex;
  }
}
