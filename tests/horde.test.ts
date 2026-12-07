import { describe, expect, it } from "vitest";
import { set } from "../src/math/vec3";
import { buildNavGraph } from "../src/bots/nav";
import { MonsterDirector } from "../src/bots/monsterDirector";
import { Bot } from "../src/bots/bot";
import { applySnapshot, captureSnapshot } from "../src/net/snapshot";
import { emptyCommand, type PlayerCommand } from "../src/sim/command";
import type { SimEvent } from "../src/sim/events";
import { bruteShare, HORDE, runnerShare, spitterShare, waveSize, type MatchRules } from "../src/sim/match";
import { MOVE } from "../src/sim/movement";
import { MONSTERS, isMonsterId, type MonsterState } from "../src/sim/monsters";
import { SPIT, WEAPONS, weaponIndex } from "../src/sim/weapons";
import { World, type PlayerState } from "../src/sim/world";
import { loadTestMap } from "./helpers";

const HORDE_RULES: MatchRules = { fragLimit: 0, timeLimitTicks: 0, mode: "horde" };
const arena = loadTestMap("arena");
const nav = buildNavGraph(arena, new World(arena).collision);
const RAILGUN = weaponIndex("railgun");

function place(p: { origin: { x: number; y: number; z: number }; prevOrigin: { x: number; y: number; z: number }; velocity: { x: number; y: number; z: number } }, x: number, y: number) {
  set(p.origin, x, y, 24.5);
  set(p.prevOrigin, x, y, 24.5);
  set(p.velocity, 0, 0, 0);
}

function horde() {
  const world = new World(arena, HORDE_RULES);
  const director = new MonsterDirector(nav);
  const run = (ticks: number, cmds: (t: number) => Map<number, PlayerCommand> = () => new Map(), until?: (e: SimEvent[]) => boolean) => {
    const all: SimEvent[] = [];
    for (let t = 0; t < ticks; t++) {
      world.step(cmds(t), director.commands(world));
      all.push(...world.events);
      if (until?.(all)) break;
    }
    return all;
  };
  return { world, run };
}

const armRail = (p: PlayerState) => {
  p.weapons |= 1 << RAILGUN;
  p.ammo = WEAPONS.map((w) => w.maxAmmo);
  p.weapon = RAILGUN;
};

describe("Horde mode", () => {
  it("starts the first wave after a moment, its monsters coming in a few at a time", () => {
    const { world, run } = horde();
    world.addPlayer(1);
    const start = run(HORDE.firstWaveTicks + 1);
    expect(start).toContainEqual({ type: "waveStart", wave: 1 });
    expect(world.monsters.length).toBeLessThanOrEqual(1);
    run(HORDE.spawnEveryTicks * waveSize(1) + 5);
    expect(world.monsters.filter((m) => m.alive)).toHaveLength(waveSize(1));
    expect(world.monsters.every((m) => isMonsterId(m.id))).toBe(true);
  });

  it("sends them after you, slower than you run, and they swipe when they reach you", () => {
    const { world, run } = horde();
    const me = world.addPlayer(1);
    place(me, 0, 0);
    const events = run(30 * 60, () => new Map(), (all) => all.some((e) => e.type === "hit" && e.victim === 1));
    const swipe = events.find((e) => e.type === "hit" && e.victim === 1);
    expect(swipe?.type === "hit" && isMonsterId(swipe.attacker)).toBe(true);
    expect(swipe?.type === "hit" && swipe.damage).toBe(MONSTERS.shambler.damage);
    expect(events.some((e) => e.type === "monsterAttack")).toBe(true);
    const fastest = Math.max(...world.monsters.map((m) => Math.hypot(m.velocity.x, m.velocity.y)));
    expect(fastest).toBeLessThanOrEqual(MONSTERS.shambler.speed + 1);
  });

  it("they die to your shots, and each counts for you", () => {
    const { world, run } = horde();
    const me = world.addPlayer(1);
    run(HORDE.firstWaveTicks + 2);
    const m = world.monsters[0];
    place(me, -400, 0);
    place(m, 0, 0);
    armRail(me);
    me.fireCooldown = 0;
    const events = run(1, () => new Map([[1, { ...emptyCommand(), yaw: 0, fire: true }]]));
    expect(events).toContainEqual({ type: "kill", attacker: 1, victim: m.id, weapon: "railgun" });
    expect(m.alive).toBe(false);
    expect(me.frags).toBe(1);
  });

  it("clears a wave when its monsters are all dead, then brings everyone back for the next", () => {
    const { world, run } = horde();
    const me = world.addPlayer(1);
    const ally = world.addPlayer(2);
    place(me, -500, 0);
    armRail(me);
    // Shoot each monster as it comes (they're slow), until the wave is cleared.
    const aimAtNearest = () => {
      const target = world.monsters.find((m) => m.alive);
      const cmd = { ...emptyCommand(), yaw: me.yaw, fire: false };
      if (target) {
        const dx = target.origin.x - me.origin.x;
        const dy = target.origin.y - me.origin.y;
        cmd.yaw = Math.atan2(dy, dx);
        cmd.fire = true;
      }
      me.ammo[RAILGUN] = 25;
      me.health = 100;
      return new Map([[1, cmd]]);
    };
    run(HORDE.firstWaveTicks + 1);
    ally.alive = false; // down during wave 1: out until the next wave
    ally.respawnTick = Infinity;
    const events = run(60 * 60, aimAtNearest, (all) => all.some((e) => e.type === "waveCleared"));
    expect(events).toContainEqual({ type: "waveCleared", wave: 1 });
    expect(ally.alive).toBe(false);
    const next = run(HORDE.breakTicks + 2);
    expect(next).toContainEqual({ type: "waveStart", wave: 2 });
    expect(ally.alive).toBe(true);
  });

  it("is over when everyone is down at once: the horde wins", () => {
    const { world, run } = horde();
    const me = world.addPlayer(1);
    place(me, 0, 0);
    me.armor = 0;
    me.health = 1;
    const events = run(40 * 60, () => {
      me.protectedUntil = 0;
      return new Map();
    }, (all) => all.some((e) => e.type === "matchOver"));
    expect(events).toContainEqual({ type: "matchOver", winner: null });
    expect(world.match.phase).toBe("over");
    expect(me.respawnTick).toBe(Infinity);
  });

  it("puts players on one side: no friendly fire", () => {
    const world = new World(arena, HORDE_RULES);
    const a = world.addPlayer(1);
    const b = world.addPlayer(2);
    place(a, -300, 0);
    place(b, 0, 0);
    a.protectedUntil = b.protectedUntil = 0;
    armRail(a);
    a.fireCooldown = 0;
    world.step(new Map([[1, { ...emptyCommand(), yaw: 0, fire: true }]]));
    expect(b.health).toBe(100);
    expect(world.areEnemies(a, b)).toBe(false);
    expect(world.areEnemies(a, { id: 100000, team: -1 })).toBe(true);
  });

  it("sends monsters in snapshots", () => {
    const { world, run } = horde();
    world.addPlayer(1);
    run(HORDE.firstWaveTicks + HORDE.spawnEveryTicks * 3);
    const mirror = new World(arena, HORDE_RULES);
    applySnapshot(mirror, JSON.parse(JSON.stringify(captureSnapshot(world))));
    expect(mirror.monsters.map((m) => m.id)).toEqual(world.monsters.map((m) => m.id));
    expect(mirror.match.horde).toEqual(world.match.horde);
  });

  it("has bots fight the horde alongside you, never at you", () => {
    const { world, run } = horde();
    const me = world.addPlayer(1);
    world.addPlayer(2);
    const bot = new Bot(2, nav, 0.6);
    const hits: SimEvent[] = [];
    for (let t = 0; t < 40 * 60 && world.match.phase === "playing"; t++) {
      me.health = 100; // you just stand there; the bot does the work
      hits.push(...run(1, () => new Map([[2, bot.command(world)]])));
    }
    const botKills = hits.filter((e) => e.type === "kill" && e.attacker === 2 && isMonsterId(e.victim));
    expect(botKills.length).toBeGreaterThan(0);
    expect(hits.some((e) => e.type === "hit" && e.attacker === 2 && !isMonsterId(e.victim))).toBe(false);
  });

  it("sends runners from wave 3: faster than you run, slower than your sprint, and quick to drop", () => {
    expect(runnerShare(1)).toBe(0);
    expect(runnerShare(2)).toBe(0);
    expect(runnerShare(3)).toBeGreaterThan(0);
    expect(runnerShare(20)).toBeLessThanOrEqual(0.4);
    const spec = MONSTERS.runner;
    expect(spec.speed).toBeGreaterThan(MOVE.maxSpeed);
    expect(spec.speed).toBeLessThan(MOVE.maxSpeed * MOVE.sprintFactor);
    expect(spec.health).toBeLessThan(MONSTERS.shambler.health);

    // A late wave has some in it; a runner chasing you gets up to its speed.
    const { world, run } = horde();
    const me = world.addPlayer(1);
    place(me, 0, 0);
    world.match.horde!.wave = 7;
    world.match.horde!.nextWaveTick = world.tick + 1;
    run(2 + HORDE.spawnEveryTicks * waveSize(8), () => {
      me.health = 100;
      return new Map();
    });
    const runners = world.monsters.filter((m) => m.kind === "runner");
    expect(runners.length).toBeGreaterThan(0);
    expect(world.monsters.some((m) => m.kind === "shambler")).toBe(true);
    let fastest = 0;
    for (let t = 0; t < 90; t++) {
      run(1, () => {
        me.health = 100;
        return new Map();
      });
      for (const m of world.monsters) if (m.kind === "runner" && m.alive) fastest = Math.max(fastest, Math.hypot(m.velocity.x, m.velocity.y));
    }
    expect(fastest).toBeGreaterThan(MOVE.maxSpeed);
    // (Steering in mid-air off a drop can add a little, as it does for you; never a sprint's worth.)
    expect(fastest).toBeLessThan(MOVE.maxSpeed * MOVE.sprintFactor);
  });

  describe("spitters", () => {
    /** One spitter (and nothing else) facing you `gap` away across open floor. */
    function duel(gap: number) {
      const { world, run } = horde();
      const me = world.addPlayer(1);
      place(me, -300, 0);
      world.match.horde!.nextWaveTick = Infinity; // no waves: just this one
      const m = (world as unknown as { spawnMonster(k: string): MonsterState }).spawnMonster("spitter");
      place(m, -300 + gap, 0);
      return { world, run, me, m };
    }

    it("join from wave 5, and never more than a fifth of a wave", () => {
      expect([1, 2, 3, 4].map(spitterShare)).toEqual([0, 0, 0, 0]);
      expect(spitterShare(5)).toBeGreaterThan(0);
      expect(spitterShare(30)).toBeLessThanOrEqual(0.2);
    });

    it("stand off and spit at you, and hit you if you stand still", () => {
      const { run, me, m } = duel(600);
      const events = run(8 * 60, () => {
        me.health = 100;
        me.protectedUntil = 0;
        return new Map();
      });
      const spitHits = events.filter((e) => e.type === "hit" && e.victim === 1 && e.attacker === m.id);
      expect(spitHits.length).toBeGreaterThan(0);
      expect(spitHits.every((e) => e.type === "hit" && e.weapon === null && e.damage === SPIT.damage)).toBe(true);
      // It kept its distance rather than walking up to you.
      expect(Math.hypot(m.origin.x - me.origin.x, m.origin.y - me.origin.y)).toBeGreaterThan(MONSTERS.spitter.ranged!.min - 40);
    });

    it("back off when you get close", () => {
      const { run, me, m } = duel(120);
      run(60, () => {
        me.protectedUntil = 0;
        return new Map();
      });
      expect(Math.hypot(m.origin.x - me.origin.x, m.origin.y - me.origin.y)).toBeGreaterThan(200);
    });

    it("never hurt other monsters with their spit", () => {
      const { world, run, me, m } = duel(600);
      // A shambler standing right in the line of fire.
      const s = (world as unknown as { spawnMonster(k: string): MonsterState }).spawnMonster("shambler");
      place(s, 0, 0);
      const events = run(6 * 60, () => {
        me.health = 100;
        me.protectedUntil = 0;
        place(s, 0, 0); // keep it in the way
        return new Map();
      });
      expect(events.some((e) => e.type === "hit" && e.attacker === m.id && isMonsterId(e.victim))).toBe(false);
    });
  });

  describe("brutes", () => {
    /** One brute (nothing else) and you, both on open floor along y = 130 (clear of the plinth and pillars). */
    function faceOff(bruteX: number, meX: number) {
      const { world, run } = horde();
      const me = world.addPlayer(1);
      place(me, meX, 130);
      world.match.horde!.nextWaveTick = Infinity;
      const b = (world as unknown as { spawnMonster(k: string): MonsterState }).spawnMonster("brute");
      place(b, bruteX, 130);
      const keepAlive = () => {
        me.health = 100;
        me.protectedUntil = 0;
        return new Map();
      };
      return { world, run, me, b, keepAlive };
    }

    it("are tough and join from wave 7", () => {
      expect(MONSTERS.brute.health).toBeGreaterThanOrEqual(5 * MONSTERS.shambler.health);
      expect([1, 3, 5, 6].map(bruteShare)).toEqual([0, 0, 0, 0]);
      expect(bruteShare(7)).toBeGreaterThan(0);
      expect(bruteShare(40)).toBeLessThanOrEqual(0.1);
    });

    it("charge you from a distance, hitting hard and throwing you", () => {
      const { run, me, b, keepAlive } = faceOff(-500, 0);
      const events = run(4 * 60, keepAlive, (all) => all.some((e) => e.type === "hit" && e.victim === 1));
      expect(events.some((e) => e.type === "monsterCharge" && e.monster === b.id)).toBe(true);
      const hit = events.find((e) => e.type === "hit" && e.victim === 1);
      expect(hit?.type === "hit" && hit.damage).toBe(MONSTERS.brute.charge!.damage);
      expect(Math.hypot(me.velocity.x, me.velocity.y)).toBeGreaterThan(300);
    });

    it("charge in a straight line: step aside and it runs into the wall, stunned", () => {
      const { run, me, b, keepAlive } = faceOff(200, 500);
      // Wait for it to set off, then step out of the way.
      run(4 * 60, keepAlive, () => b.charge > 0);
      expect(b.charge).toBeGreaterThan(0);
      place(me, 500, 400);
      const events = run(3 * 60, keepAlive, (all) => all.some((e) => e.type === "monsterStunned"));
      expect(events).toContainEqual({ type: "monsterStunned", monster: b.id });
      expect(events.some((e) => e.type === "hit" && e.victim === 1)).toBe(false);
      expect(b.stun).toBeGreaterThan(0);
    });
  });

  it("brings monsters in at the map's monster spawns", () => {
    const spots = arena.monsterSpawns;
    expect(spots.length).toBeGreaterThan(0);
    const { world, run } = horde();
    world.addPlayer(1);
    // Where each monster is on the tick it first appears.
    const firstSeen = new Map<number, { x: number; y: number; z: number }>();
    run(HORDE.firstWaveTicks + HORDE.spawnEveryTicks * waveSize(1) + 2, () => {
      for (const m of world.monsters) if (!firstSeen.has(m.id)) firstSeen.set(m.id, { ...m.origin });
      return new Map();
    });
    expect(firstSeen.size).toBe(waveSize(1));
    for (const at of firstSeen.values()) {
      expect(spots.some((s) => Math.hypot(s.x - at.x, s.y - at.y) < 24 && Math.abs(s.z - at.z) < 24)).toBe(true);
    }
  });

  describe("falls (portal traps)", () => {
    /** A shambler dropped from `height` above Arena's floor, with no wave running. */
    function drop(height: number, portalBy = -1) {
      const { world, run } = horde();
      const me = world.addPlayer(1);
      place(me, -600, -500);
      world.match.horde!.nextWaveTick = Infinity;
      const m = (world as unknown as { spawnMonster(k: string): MonsterState }).spawnMonster("shambler");
      place(m, 200, 130);
      m.origin.z = m.prevOrigin.z = 24.5 + height;
      m.onGround = false;
      if (portalBy >= 0) {
        m.portalBy = portalBy;
        m.portalTick = world.tick;
      }
      const events = run(3 * 60, () => {
        me.health = 100;
        return new Map();
      });
      return { world, me, m, events };
    }

    it("a plain drop like the chasm's doesn't hurt", () => {
      const { m } = drop(256);
      expect(m.health).toBe(MONSTERS.shambler.health);
    });

    it("a long drop, like out of a portal high on a wall, kills a shambler", () => {
      const { m } = drop(370);
      expect(m.alive).toBe(false);
    });

    it("counts as the kill of whoever's portal it came out of", () => {
      const { me, m, events } = drop(370, 1);
      expect(events).toContainEqual({ type: "kill", attacker: 1, victim: m.id, weapon: null });
      expect(me.frags).toBe(1);
    });

    it("never hurts players", () => {
      const world = new World(arena, HORDE_RULES);
      const me = world.addPlayer(1);
      place(me, 200, 130);
      me.origin.z = me.prevOrigin.z = 24.5 + 380;
      me.protectedUntil = 0;
      for (let t = 0; t < 120; t++) world.step(new Map());
      expect(me.health).toBe(100);
    });
  });
});
