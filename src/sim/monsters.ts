/**
 * Monsters (Horde mode): a second kind of enemy, not players. They have no
 * weapons, pickups or frags; they walk (through portals too), swipe whoever
 * they reach, and die. Like players they're driven by commands, here from a
 * MonsterDirector (src/bots/monsterDirector.ts); the sim never decides where
 * they go.
 *
 * Shamblers: slow and weak, but they come in crowds. Runners: fragile, but a
 * little faster than you run (only a sprint gets away), and they join from wave 3.
 * Spitters: keep their distance and lob slow blobs of spit; from wave 5.
 * Brutes: big and tough, and they charge in a straight line (sidestep it, and a
 * brute that hits a wall is stunned for a moment); from wave 7.
 */
import type { MoveState } from "./movement";
import { secondsToTicks } from "./tick";

export type MonsterKind = "shambler" | "runner" | "spitter" | "brute";

export interface ChargeSpec {
  /** Charges at someone between these distances that it can see. */
  minRange: number;
  maxRange: number;
  /** Lowering its head first (you see it coming), then running flat out along where it was facing. */
  windupTicks: number;
  speed: number;
  /** Longest a charge lasts. */
  ticks: number;
  damage: number;
  knockback: number;
  /** Ticks between charges, and how long a wall leaves it stunned. */
  cooldownTicks: number;
  stunTicks: number;
}

export interface MonsterSpec {
  kind: MonsterKind;
  /** Shown to players. */
  name: string;
  health: number;
  /** Walking speed, units per second (a player runs at 320). */
  speed: number;
  /** How far past the edge of its body a swipe reaches. */
  reach: number;
  damage: number;
  /** Ticks from starting a swipe to it landing (you can see it coming, and step back). */
  windupTicks: number;
  /** Ticks between swipes. */
  cooldownTicks: number;
  /** A swipe's shove, units per second. */
  knockback: number;
  /** Spitters: the distance they like to spit from (closer, they back off; further, they come in). Its attack is a spit, not a swipe. */
  ranged: { min: number; max: number } | null;
  /** Brutes: the charge (null for the rest). */
  charge: ChargeSpec | null;
}

export const MONSTERS: Record<MonsterKind, MonsterSpec> = {
  shambler: {
    kind: "shambler",
    name: "Shambler",
    health: 60,
    speed: 110,
    reach: 30,
    damage: 15,
    windupTicks: secondsToTicks(0.45),
    cooldownTicks: secondsToTicks(1.1),
    knockback: 180,
    ranged: null,
    charge: null,
  },
  runner: {
    kind: "runner",
    name: "Runner",
    health: 30,
    speed: 360,
    reach: 26,
    damage: 10,
    windupTicks: secondsToTicks(0.25),
    cooldownTicks: secondsToTicks(0.7),
    knockback: 120,
    ranged: null,
    charge: null,
  },
  spitter: {
    kind: "spitter",
    name: "Spitter",
    health: 45,
    speed: 140,
    reach: 0,
    damage: 0, // the spit does the damage (SPIT in weapons.ts)
    windupTicks: secondsToTicks(0.6),
    cooldownTicks: secondsToTicks(2.4),
    knockback: 0,
    ranged: { min: 260, max: 900 },
    charge: null,
  },
  brute: {
    kind: "brute",
    name: "Brute",
    health: 300,
    speed: 130,
    reach: 34,
    damage: 25,
    windupTicks: secondsToTicks(0.6),
    cooldownTicks: secondsToTicks(1.4),
    knockback: 300,
    ranged: null,
    charge: {
      minRange: 220,
      maxRange: 800,
      windupTicks: secondsToTicks(0.8),
      speed: 540,
      ticks: secondsToTicks(1.6),
      damage: 40,
      knockback: 650,
      cooldownTicks: secondsToTicks(4),
      stunTicks: secondsToTicks(1.8),
    },
  },
};

/** Monster ids start here, so they never clash with player ids (events name either). */
export const MONSTER_ID_BASE = 100000;
export const isMonsterId = (id: number) => id >= MONSTER_ID_BASE;
/**
 * Monsters (never players: portal play needs long falls) are hurt by landing hard:
 * falling faster than this, they take FALL_DAMAGE_PER_SPEED for each unit per second
 * over it. A plain 256 drop (Portal Gym's chasm) is about 640: nothing. A drop of 370
 * (a portal high on Arena's wall) is about 770: a shambler, runner or spitter dies, and
 * higher still (Portal Gym's 512 walls) hurts even a brute badly.
 */
export const FALL_HURT_SPEED = 650;
export const FALL_DAMAGE_PER_SPEED = 0.8;
/** A monster that dies falling this soon after coming out of someone's portal is their kill. */
export const PORTAL_CREDIT_TICKS = secondsToTicks(4);

/** A dead monster lies there this long before it's gone. */
export const CORPSE_TICKS = secondsToTicks(3);

export interface MonsterState extends MoveState {
  id: number;
  kind: MonsterKind;
  prevOrigin: MoveState["origin"];
  yaw: number;
  pitch: number;
  health: number;
  alive: boolean;
  /** Ticks until it can swipe again. */
  attackCooldown: number;
  /** A swipe on its way: ticks until it lands (0: none). */
  windup: number;
  /** When it died (for the corpse to go). */
  diedTick: number;
  /** Brutes: lowering its head before a charge (ticks left), charging (ticks left), which way, and how long until the next. */
  chargeWindup: number;
  charge: number;
  chargeYaw: number;
  chargeCooldown: number;
  /** Ticks it's stunned (a brute that charged into a wall). */
  stun: number;
  /** Fastest it's been falling since it left the ground (for landing hard). */
  fallSpeed: number;
  /** The player whose portal it last came out of (-1: none), and when. */
  portalBy: number;
  portalTick: number;
  /** Always an enemy to every player; never under spawn protection. Here so code about "someone to fight" reads it like a player's. */
  team: -1;
  protectedUntil: 0;
}

/** What a monster wants to do this tick. */
export interface MonsterCommand {
  /** Walk forward along `yaw`, 0..1 of its own speed. */
  forward: number;
  yaw: number;
  jump: boolean;
  /** Start a swipe or a spit (if it can). */
  attack: boolean;
  /** Spitters: how high to aim (radians, up positive). */
  pitch?: number;
  /** Brutes: start a charge along `yaw` (if it can). */
  charge?: boolean;
}
