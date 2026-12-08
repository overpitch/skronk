import { describe, expect, it } from "vitest";
import { DEFAULT_ZOOM, Zoom, zoomOf } from "../src/client/zoom";

const steady = { wanted: true, weapon: "railgun" as const, alive: true, sprinting: false, hit: false };
/** Runs a second of frames with the same input. */
const hold = (z: Zoom, input: typeof steady | Parameters<Zoom["update"]>[1]) => {
  let dropped = false;
  for (let i = 0; i < 60; i++) dropped = z.update(1 / 60, input) || dropped;
  return dropped;
};

describe("zoom", () => {
  it("magnifies by the weapon: a scope on the railgun and laser, a little on other guns, none on fists", () => {
    expect(zoomOf("railgun")).toBe(4);
    expect(zoomOf("laser")).toBe(4);
    expect(zoomOf("shotgun")).toBe(DEFAULT_ZOOM);
    expect(zoomOf("fists")).toBe(1);
    const z = new Zoom();
    hold(z, steady);
    expect(z.level).toBe(4);
    expect(z.scope).toBe(1);
    expect(z.lookScale).toBeCloseTo(0.25);
    const g = new Zoom();
    hold(g, { ...steady, weapon: "shotgun" });
    expect(g.level).toBe(DEFAULT_ZOOM);
    expect(g.scope).toBe(0); // no scope ring on an ordinary gun
  });

  it("eases in and back out", () => {
    const z = new Zoom();
    z.update(1 / 60, steady);
    expect(z.level).toBeGreaterThan(1);
    expect(z.level).toBeLessThan(4);
    hold(z, { ...steady, wanted: false });
    expect(z.level).toBe(1);
    expect(z.scope).toBe(0);
  });

  it("drops on a hit, a weapon switch, a sprint or death", () => {
    for (const drop of [{ hit: true }, { weapon: "shotgun" as const }, { sprinting: true }, { alive: false }]) {
      const z = new Zoom();
      hold(z, steady);
      expect(z.update(1 / 60, { ...steady, ...drop })).toBe(true);
      // Still asking (button held) but dropped: it opens out until a fresh press.
      hold(z, { ...steady, ...drop, hit: false, wanted: false });
      expect(z.level).toBe(1);
    }
  });

  it("doesn't count a weapon change while not zoomed", () => {
    const z = new Zoom();
    z.update(1 / 60, { ...steady, wanted: false, weapon: "shotgun" });
    expect(z.update(1 / 60, steady)).toBe(false);
  });
});
