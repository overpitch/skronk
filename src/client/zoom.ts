/**
 * Zooming in (scope and narrower view): how you see, nothing more. The sim never
 * knows, so it's the same in network play and bots don't need it.
 *
 * Every gun zooms a little; the railgun and laser have a scope that zooms a lot.
 * Fists don't. Zoom drops when you're hit (so a sniper can be knocked off their
 * aim), switch weapons, sprint or die; you zoom again with a fresh press.
 */
import type { WeaponId } from "../sim/weapons";

/** How much each weapon zooms (1: not at all). */
export const ZOOM: Partial<Record<WeaponId, number>> = { railgun: 4, laser: 4, fists: 1 };
/** Every other gun's mild zoom. */
export const DEFAULT_ZOOM = 1.5;
/** Weapons drawn through a scope (the gun hidden, a dark ring round the view). */
export const SCOPED: ReadonlySet<WeaponId> = new Set(["railgun", "laser"]);

export const zoomOf = (weapon: WeaponId) => ZOOM[weapon] ?? DEFAULT_ZOOM;

/** How fast the view closes in or opens out (per second, exponential). */
const ZOOM_EASE = 16;

export interface ZoomInput {
  /** The player is asking to zoom (button held, or toggled on). */
  wanted: boolean;
  weapon: WeaponId;
  alive: boolean;
  /** Going faster than an ordinary run. */
  sprinting: boolean;
  /** Took a hit since the last update. */
  hit: boolean;
}

export class Zoom {
  /** Current magnification, eased (1: none). */
  level = 1;
  /** How far into the scope (0..1), for the scope overlay; 0 for weapons without one. */
  scope = 0;
  private weapon: WeaponId | null = null;
  /** Zoomed in (or closing in) as of the last update. */
  private on = false;

  /**
   * One frame. Returns true when zoom was dropped (hit, switch, sprint, death), so
   * the input can forget a toggle and wait for a fresh press.
   */
  update(dt: number, i: ZoomInput): boolean {
    const switched = this.weapon !== null && this.weapon !== i.weapon;
    this.weapon = i.weapon;
    // A switch drops a zoom that was on; pressing zoom just as you switch still zooms.
    const drop = i.wanted && ((switched && this.on) || !i.alive || i.sprinting || i.hit);
    this.on = i.wanted && !drop;
    const target = this.on ? zoomOf(i.weapon) : 1;
    this.level += (target - this.level) * (1 - Math.exp(-ZOOM_EASE * dt));
    if (Math.abs(this.level - target) < 0.002) this.level = target;
    const full = zoomOf(i.weapon);
    this.scope = SCOPED.has(i.weapon) && full > 1 ? Math.max(0, Math.min(1, (this.level - 1) / (full - 1))) : 0;
    return drop;
  }

  /** Look speed while zoomed: slower in step with the zoom, so aim feels the same on screen. */
  get lookScale() {
    return 1 / this.level;
  }
}
