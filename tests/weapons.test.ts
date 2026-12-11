import { describe, expect, it } from "vitest";
import { set, vec3 } from "../src/math/vec3";
import { applySnapshot, captureSnapshot } from "../src/net/snapshot";
import { emptyCommand, type PlayerCommand } from "../src/sim/command";
import type { SimEvent } from "../src/sim/events";
import { EYE_HEIGHT, PLAYER_MAXS } from "../src/sim/movement";
import {
  cycleWeapon,
  falloffShare,
  FISTS,
  MACHINE_GUN,
  SPAWN_AMMO,
  SWITCH_TICKS,
  weaponById,
  weaponIndex,
  WEAPONS,
} from "../src/sim/weapons";
import { VITALS } from "../src/sim/weapon";
import { vestStops, World, type PlayerState } from "../src/sim/world";
import { chooseWeapon, lobAim } from "../src/bots/weaponChoice";
import { loadTestMap } from "./helpers";

const FLOOR_Z = 24.5;
const SHOTGUN = weaponIndex("shotgun");
const ROCKETS = weaponIndex("rocketlauncher");
const RAILGUN = weaponIndex("railgun");

function place(p: PlayerState, x: number, y: number, z = FLOOR_Z) {
  set(p.origin, x, y, z);
  set(p.prevOrigin, x, y, z);
  set(p.velocity, 0, 0, 0);
}

function run(world: World, n: number, cmds: Record<number, Partial<PlayerCommand>> = {}): SimEvent[] {
  const all: SimEvent[] = [];
  const map = new Map(Object.entries(cmds).map(([id, c]) => [Number(id), { ...emptyCommand(), ...c }]));
  for (let i = 0; i < n; i++) {
    world.step(map);
    all.push(...world.events);
  }
  return all;
}

/** Gives a weapon with ammo and puts it in hand, ready to fire. */
function arm(p: PlayerState, w: number, ammo = WEAPONS[w].maxAmmo) {
  p.weapons |= 1 << w;
  p.ammo[w] = ammo;
  p.weapon = w;
  p.fireCooldown = 0;
}

/** A at (-300, 0) looking along +X; B `gap` units in front of it, open floor between. */
function duel(gap = 300) {
  const world = new World(loadTestMap());
  const a = world.addPlayer(1);
  const b = world.addPlayer(2);
  place(a, -300, 0);
  place(b, -300 + gap, 0);
  a.protectedUntil = b.protectedUntil = 0;
  a.fireCooldown = b.fireCooldown = 0;
  return { world, a, b };
}

const hitsOn = (events: SimEvent[], victim: number) => events.filter((e) => e.type === "hit" && e.victim === victim);

describe("holding and switching weapons", () => {
  it("spawns with fists and the machine gun, machine gun in hand", () => {
    const { a } = duel();
    expect(a.weapon).toBe(MACHINE_GUN);
    expect(a.ammo[MACHINE_GUN]).toBe(SPAWN_AMMO);
    expect(cycleWeapon(a, MACHINE_GUN, 1)).toBe(FISTS); // nothing else held: wraps round to the fists
  });

  it("switches by slot to a weapon it holds, taking a moment to come up", () => {
    const { world, a } = duel();
    a.weapons |= 1 << SHOTGUN;
    a.ammo[SHOTGUN] = 5;
    const events = run(world, 1, { 1: { weapon: SHOTGUN + 1 } });
    expect(events).toContainEqual({ type: "weaponSwitch", player: 1, weapon: "shotgun" });
    expect(a.weapon).toBe(SHOTGUN);
    expect(a.fireCooldown).toBe(SWITCH_TICKS);
    // Can't fire until it's up.
    expect(run(world, SWITCH_TICKS - 1, { 1: { fire: true } }).some((e) => e.type === "fire")).toBe(false);
    expect(run(world, 1, { 1: { fire: true } }).some((e) => e.type === "fire")).toBe(true);
  });

  it("won't switch to a weapon it doesn't hold, or one that's empty", () => {
    const { world, a } = duel();
    run(world, 1, { 1: { weapon: RAILGUN + 1 } });
    expect(a.weapon).toBe(MACHINE_GUN);
    a.weapons |= 1 << RAILGUN;
    a.ammo[RAILGUN] = 0;
    run(world, 1, { 1: { weapon: RAILGUN + 1 } });
    expect(a.weapon).toBe(MACHINE_GUN);
  });

  it("steps through only the weapons it can use", () => {
    const { a } = duel();
    a.weapons |= (1 << SHOTGUN) | (1 << RAILGUN);
    a.ammo[SHOTGUN] = 5;
    a.ammo[RAILGUN] = 0; // empty: skipped
    expect(cycleWeapon(a, MACHINE_GUN, 1)).toBe(SHOTGUN);
    expect(cycleWeapon(a, SHOTGUN, 1)).toBe(FISTS);
    expect(cycleWeapon(a, FISTS, -1)).toBe(SHOTGUN);
  });

  it("switches to something with ammo when the trigger is pulled on an empty one", () => {
    const { world, a } = duel();
    a.weapons |= 1 << SHOTGUN;
    a.ammo[SHOTGUN] = 3;
    a.ammo[MACHINE_GUN] = 0;
    run(world, 1, { 1: { fire: true } });
    expect(a.weapon).toBe(SHOTGUN);
  });

  it("goes back to fists and the machine gun on respawn", () => {
    const { world, a } = duel();
    arm(a, RAILGUN);
    world.respawn(a);
    expect(a.weapon).toBe(MACHINE_GUN);
    expect(a.weapons & (1 << RAILGUN)).toBe(0);
    expect(a.ammo[RAILGUN]).toBe(0);
  });
});

describe("fists", () => {
  it("punch someone right in front of you: damage and a shove", () => {
    const { world, a, b } = duel(40);
    arm(a, FISTS);
    const events = run(world, 1, { 1: { fire: true } });
    const [hit] = hitsOn(events, 2);
    expect(hit?.type === "hit" && hit.damage).toBe(weaponById("fists").damage);
    expect(b.velocity.x).toBeGreaterThan(200);
    expect(b.velocity.z).toBeGreaterThan(100);
  });

  it("don't reach far", () => {
    const { world, a } = duel(110);
    arm(a, FISTS);
    expect(hitsOn(run(world, 1, { 1: { fire: true } }), 2)).toHaveLength(0);
  });

  it("punch off the floor for a jump", () => {
    const { world, a } = duel();
    arm(a, FISTS);
    run(world, 1, { 1: { fire: true, pitch: -Math.PI / 2 + 0.01 } });
    expect(a.velocity.z).toBeGreaterThan(300);
    expect(a.health).toBe(100);
  });
});

describe("loading the shotgun", () => {
  const spec = weaponById("shotgun");
  const shots = (events: SimEvent[]) => events.filter((e) => e.type === "fire").length;

  it("fires its two barrels, then only clicks until it's loaded", () => {
    const { world, a } = duel(2000);
    arm(a, SHOTGUN, 10);
    expect(a.loaded).toBe(2);
    const events = run(world, spec.fireTicks * 4, { 1: { fire: true } });
    expect(shots(events)).toBe(2);
    expect(events.some((e) => e.type === "dryFire")).toBe(true);
    expect(events.some((e) => e.type === "load")).toBe(false); // never by itself
    expect(a.weapon).toBe(SHOTGUN);
    expect(a.loaded).toBe(0);
    expect(a.ammo[SHOTGUN]).toBe(8);

    expect(run(world, 1, { 1: { load: true } })).toContainEqual({ type: "load", player: 1, weapon: "shotgun" });
    // Nothing fires while it's being loaded.
    expect(shots(run(world, spec.loadTicks - 1, { 1: { fire: true } }))).toBe(0);
    const after = run(world, 2, { 1: { fire: true } });
    expect(shots(after)).toBe(1);
    expect(a.loaded).toBe(1);
  });

  it("can be topped up after one shot, right away, and not when full", () => {
    const { world, a } = duel(2000);
    arm(a, SHOTGUN, 10);
    expect(run(world, 1, { 1: { load: true } }).some((e) => e.type === "load")).toBe(false);
    run(world, 1, { 1: { fire: true } });
    expect(a.loaded).toBe(1);
    expect(run(world, 1, { 1: { load: true } }).some((e) => e.type === "load")).toBe(true);
    // Asking again part-way doesn't start over.
    expect(run(world, spec.loadTicks, { 1: { load: true } }).some((e) => e.type === "load")).toBe(false);
    expect(a.loaded).toBe(2);
    expect(a.ammo[SHOTGUN]).toBe(9); // loading costs nothing
  });

  it("loads only what there is, and switching away stops it", () => {
    const { world, a } = duel(2000);
    arm(a, SHOTGUN, 3);
    run(world, spec.fireTicks * 2, { 1: { fire: true } });
    expect(a.loaded).toBe(0);
    run(world, 1, { 1: { load: true } });
    run(world, 1, { 1: { weapon: MACHINE_GUN + 1 } });
    run(world, spec.loadTicks * 2);
    expect(a.loaded).toBe(0);
    run(world, SWITCH_TICKS + 1, { 1: { weapon: SHOTGUN + 1 } });
    run(world, spec.loadTicks + 1, { 1: { load: true } });
    expect(a.loaded).toBe(1);
  });
});

describe("shotgun", () => {
  it("lands every pellet up close, as one hit", () => {
    const { world, a } = duel(60);
    arm(a, SHOTGUN, 10);
    const events = run(world, 1, { 1: { fire: true } });
    const hits = hitsOn(events, 2);
    expect(hits).toHaveLength(1);
    const spec = weaponById("shotgun");
    expect(hits[0].type === "hit" && hits[0].damage).toBe(spec.damage * spec.pellets);
    expect(a.ammo[SHOTGUN]).toBe(9);
  });

  it("spreads out with distance", () => {
    const { world, a } = duel(700);
    arm(a, SHOTGUN, 10);
    const events = run(world, 1, { 1: { fire: true } });
    const hit = hitsOn(events, 2)[0];
    const spec = weaponById("shotgun");
    expect(hit?.type === "hit" && hit.damage).toBeGreaterThan(0);
    expect(hit?.type === "hit" && hit.damage).toBeLessThan(spec.damage * spec.pellets);
    expect(events.some((e) => e.type === "impact")).toBe(true); // the rest hit the wall behind
  });

  it("kills from full health point blank, but loses damage with distance", () => {
    const spec = weaponById("shotgun");
    const close = duel(60);
    arm(close.a, SHOTGUN, 10);
    run(close.world, 1, { 1: { fire: true } });
    expect(close.b.alive).toBe(false);

    // The test box is too small to stand at the far end, so check the share directly.
    const f = spec.falloff!;
    expect(falloffShare(spec, f.start)).toBe(1);
    expect(falloffShare(spec, (f.start + f.end) / 2)).toBeCloseTo((1 + f.min) / 2);
    expect(falloffShare(spec, f.end + 500)).toBe(f.min);
    expect(falloffShare(weaponById("railgun"), 5000)).toBe(1);
  });

  it("doesn't kill through a vest point blank, and wears the vest badly", () => {
    const { world, a, b } = duel(60);
    b.armor = VITALS.maxArmor;
    arm(a, SHOTGUN, 10);
    run(world, 1, { 1: { fire: true } });
    expect(b.alive).toBe(true);
    expect(b.armor).toBeLessThan(VITALS.maxArmor / 2);
    // The second blast finishes them.
    a.fireCooldown = 0;
    run(world, 1, { 1: { fire: true } });
    expect(b.alive).toBe(false);
  });
});

describe("a vest", () => {
  it("stops a fixed amount of each hit, so it matters little against big ones", () => {
    expect(vestStops(100, 10)).toBe(VITALS.vestBlock);
    expect(vestStops(100, 110, 11)).toBe(VITALS.vestBlock * 11); // a shotgun blast, pellet by pellet
    expect(vestStops(100, 80)).toBe(VITALS.vestBlock); // a railgun slug
    expect(vestStops(100, 3)).toBe(1); // never more than half a small hit (the laser)
    expect(vestStops(0, 80)).toBe(0); // no vest
  });
});

describe("railgun", () => {
  it("hits at once, hard, and leaves a trail", () => {
    const { world, a, b } = duel(700);
    arm(a, RAILGUN);
    const events = run(world, 1, { 1: { fire: true } });
    expect(b.health).toBe(100 - weaponById("railgun").damage);
    const trail = events.find((e) => e.type === "trail");
    expect(trail?.type === "trail" && trail.segments).toHaveLength(1);
    expect(a.fireCooldown).toBe(weaponById("railgun").fireTicks);
  });

  it("goes through your portals, in the same instant", () => {
    const { world, a, b } = duel();
    place(a, 0, 25);
    // East wall portal at y 200 and west wall portal at y -150 (both portal walls in test_box).
    const portal = (yaw: number) => {
      a.portalCooldown = 0;
      run(world, 1, { 1: { yaw, portal: true } });
      run(world, 1, { 1: { yaw } });
    };
    portal(Math.atan2(200, 512));
    portal(Math.atan2(-150, -512));
    expect(world.portals).toHaveLength(2);
    // Out of the west portal heading (512, 175): b waits on that line.
    place(b, -400, -150 + (175 / 512) * 112);
    arm(a, RAILGUN);
    const events = run(world, 1, { 1: { fire: true, yaw: Math.atan2(175, 512) } });
    expect(hitsOn(events, 2)).toHaveLength(1);
    const trail = events.find((e) => e.type === "trail");
    expect(trail?.type === "trail" && trail.segments).toHaveLength(2);
  });
});

describe("rocket launcher", () => {
  it("a direct hit does the full damage, and the blast leaves the shooter alone at range", () => {
    const { world, a, b } = duel(300);
    arm(a, ROCKETS);
    const events = run(world, 40, { 1: { fire: true } }).slice(0); // one rocket per 0.8 s: just the first matters
    const first = hitsOn(events, 2)[0];
    expect(first?.type === "hit" && first.damage).toBe(weaponById("rocketlauncher").damage);
    expect(events.some((e) => e.type === "explosion")).toBe(true);
    expect(a.health).toBe(100);
    expect(b.velocity.x).not.toBe(0);
  });

  it("splashes someone near the blast, less the further away, and throws them", () => {
    const { world, a, b } = duel(300);
    arm(a, ROCKETS);
    // At the floor 40 short of b.
    const eyeZ = FLOOR_Z + EYE_HEIGHT;
    const pitch = -Math.atan2(eyeZ, 260);
    const events = run(world, 1, { 1: { fire: true, pitch } });
    events.push(...run(world, 30));
    const hit = hitsOn(events, 2)[0];
    expect(hit?.type === "hit" && hit.damage).toBeGreaterThan(30);
    expect(hit?.type === "hit" && hit.damage).toBeLessThan(weaponById("rocketlauncher").damage);
    expect(b.alive).toBe(true);
  });

  it("rocket jumps: firing at your feet throws you up, for some of the damage", () => {
    const { world, a } = duel();
    arm(a, ROCKETS);
    let top = 0;
    for (let i = 0; i < 10; i++) {
      run(world, 1, { 1: { fire: i === 0, pitch: -Math.PI / 2 + 0.01 } });
      top = Math.max(top, a.velocity.z);
    }
    expect(top).toBeGreaterThan(400);
    const self = Math.round(weaponById("rocketlauncher").splash!.damage * weaponById("rocketlauncher").splash!.selfDamage);
    expect(a.health).toBeGreaterThanOrEqual(100 - self);
    expect(a.health).toBeLessThan(100);
  });
});

describe("weapon pickups", () => {
  function withPickups(...kinds: string[]) {
    const level = loadTestMap();
    kinds.forEach((kind, i) => level.pickups.push({ kind, origin: vec3(-200 + i * 120, -100, 17), properties: {} }));
    const world = new World(level);
    const p = world.addPlayer(1);
    p.fireCooldown = 0;
    const index = (kind: string) => world.pickups.findIndex((pk) => pk.kind === kind);
    return { world, p, index };
  }

  it("give you the weapon and its ammo, and bring it up", () => {
    const { world, p, index } = withPickups("railgun");
    const pk = world.pickups[index("railgun")];
    place(p, pk.origin.x, pk.origin.y);
    const events = run(world, 1);
    expect(events).toContainEqual({ type: "pickup", player: 1, kind: "railgun", index: index("railgun") });
    expect(p.weapon).toBe(RAILGUN);
    expect(p.ammo[RAILGUN]).toBe(weaponById("railgun").pickupAmmo);
  });

  it("are left alone once you're full", () => {
    const { world, p, index } = withPickups("shotgun");
    arm(p, SHOTGUN);
    const pk = world.pickups[index("shotgun")];
    place(p, pk.origin.x, pk.origin.y);
    expect(run(world, 1).some((e) => e.type === "pickup")).toBe(false);
  });

  it("an ammo box tops up every gun you hold", () => {
    const { world, p } = withPickups();
    p.weapons |= (1 << SHOTGUN) | (1 << ROCKETS);
    p.ammo[MACHINE_GUN] = 0;
    const box = world.pickups.find((pk) => pk.kind === "ammo")!;
    place(p, box.origin.x, box.origin.y);
    run(world, 1);
    expect(p.ammo[MACHINE_GUN]).toBe(weaponById("machinegun").boxAmmo);
    expect(p.ammo[SHOTGUN]).toBe(weaponById("shotgun").boxAmmo);
    expect(p.ammo[ROCKETS]).toBe(weaponById("rocketlauncher").boxAmmo);
    expect(p.ammo[RAILGUN]).toBe(0); // not held
  });
});

describe("weapons over the network", () => {
  it("travel in snapshots: what's held, what's in hand, ammo, rockets in flight", () => {
    const { world, a } = duel();
    arm(a, ROCKETS, 7);
    run(world, 1, { 1: { fire: true } });
    const mirror = new World(loadTestMap());
    applySnapshot(mirror, JSON.parse(JSON.stringify(captureSnapshot(world))));
    const m = mirror.players.get(1)!;
    expect([m.weapon, m.weapons, m.ammo]).toEqual([a.weapon, a.weapons, a.ammo]);
    expect(m.ammo).not.toBe(a.ammo);
    expect(mirror.projectiles[0].weapon).toBe("rocketlauncher");
  });
});

describe("bots' choice of weapon", () => {
  const holding = (...ws: number[]) => {
    const ammo = WEAPONS.map((w) => w.maxAmmo);
    return { weapon: MACHINE_GUN, weapons: ws.reduce((m, w) => m | (1 << w), (1 << FISTS) | (1 << MACHINE_GUN)), ammo };
  };

  it("suits the distance", () => {
    const all = holding(SHOTGUN, ROCKETS, RAILGUN);
    expect(chooseWeapon(all, 150)).toBe(SHOTGUN);
    expect(chooseWeapon(all, 500)).toBe(ROCKETS);
    expect(chooseWeapon(all, 1500)).toBe(RAILGUN);
  });

  it("doesn't fire rockets at someone right on top of it", () => {
    expect(chooseWeapon(holding(ROCKETS), 60)).not.toBe(ROCKETS);
  });

  it("falls back on its fists with nothing else", () => {
    const empty = holding();
    empty.ammo[MACHINE_GUN] = 0;
    expect(chooseWeapon(empty, 50)).toBe(FISTS);
  });
});

describe("fists against the machine gun", () => {
  it("do far less damage per second: a last resort, not a rival", () => {
    const perSecond = (id: "fists" | "machinegun") => (weaponById(id).damage * 60) / weaponById(id).fireTicks;
    expect(perSecond("fists")).toBeLessThan(perSecond("machinegun") * 0.3);
  });

  it("aren't a bot's choice up close while the machine gun has ammo", () => {
    const me = { weapon: MACHINE_GUN, weapons: (1 << FISTS) | (1 << MACHINE_GUN), ammo: WEAPONS.map(() => 50) };
    expect(chooseWeapon(me, 40)).toBe(MACHINE_GUN);
  });
});

describe("where hits come from", () => {
  it("a hit points back at the shooter, and says what armor took", () => {
    const { world, b } = duel(400);
    b.armor = 50;
    const events = run(world, 25, { 1: { fire: true } });
    const hit = hitsOn(events, 2)[0];
    expect(hit?.type).toBe("hit");
    if (hit?.type !== "hit") return;
    expect(hit.from.x).toBeCloseTo(-1, 2); // the shooter is to the west
    expect(hit.saved).toBeGreaterThan(0);
    expect(b.armor).toBeLessThan(50); // the vest wore
  });

  it("through a portal, it points at the portal the shot came out of", () => {
    const { world, a, b } = duel();
    place(a, 0, 25);
    const portal = (yaw: number) => {
      a.portalCooldown = 0;
      run(world, 1, { 1: { yaw, portal: true } });
      run(world, 1, { 1: { yaw } });
    };
    portal(Math.atan2(200, 512)); // east wall, y 200
    portal(Math.atan2(-150, -512)); // west wall, y -150
    place(b, -400, -150 + (175 / 512) * 112);
    arm(a, RAILGUN);
    const hit = hitsOn(run(world, 1, { 1: { fire: true, yaw: Math.atan2(175, 512) } }), 2)[0];
    expect(hit?.type).toBe("hit");
    if (hit?.type !== "hit") return;
    // Out of the west wall heading east: it came from the west.
    expect(hit.from.x).toBeLessThan(-0.9);
  });
});

describe("grenade launcher", () => {
  const GRENADES = weaponIndex("grenadelauncher");
  const spec = weaponById("grenadelauncher");

  it("lobs a grenade that arcs, bounces, settles and goes off when its fuse runs out", () => {
    const { world, a } = duel(2000); // nobody in the way
    arm(a, GRENADES);
    run(world, 1, { 1: { fire: true } });
    const grenade = world.projectiles[0];
    expect(grenade.weapon).toBe("grenadelauncher");
    expect(grenade.velocity.z).toBeGreaterThan(0); // thrown up a little
    const later = run(world, spec.fuseTicks - 2);
    expect(later.some((e) => e.type === "bounce")).toBe(true);
    expect(later.some((e) => e.type === "explosion")).toBe(false);
    expect(world.projectiles).toHaveLength(1);
    expect(Math.hypot(grenade.velocity.x, grenade.velocity.y, grenade.velocity.z)).toBeLessThan(60); // settled
    const boom = run(world, 3);
    expect(boom.some((e) => e.type === "explosion")).toBe(true);
    expect(world.projectiles).toHaveLength(0);
  });

  it("goes off at once when it touches someone", () => {
    const { world, a, b } = duel(150);
    arm(a, GRENADES);
    const events = run(world, 30, { 1: { fire: true, pitch: -0.25 } });
    const blast = events.findIndex((e) => e.type === "explosion");
    expect(blast).toBeGreaterThanOrEqual(0);
    expect(b.health).toBeLessThan(100);
    expect(hitsOn(events, 2).some((e) => e.type === "hit" && e.damage === spec.damage)).toBe(true);
  });

  it("kills anyone right beside it, whoever threw it, and only hurts further off", () => {
    const beside = (away: number, own: boolean) => {
      const { world, a, b } = duel(2000);
      arm(a, GRENADES);
      run(world, 1, { 1: { fire: true } });
      run(world, spec.fuseTicks - 3);
      const victim = own ? a : b;
      place(victim, 0, 0);
      victim.health = 100;
      victim.armor = 0;
      victim.protectedUntil = 0;
      const grenade = world.projectiles[0];
      grenade.velocity = { x: 0, y: 0, z: 0 };
      // Beside them, `away` from the side of their body.
      grenade.origin = { x: victim.origin.x, y: victim.origin.y + PLAYER_MAXS.y + away, z: victim.origin.z };
      const events = run(world, 5);
      expect(events.some((e) => e.type === "explosion")).toBe(true);
      return victim;
    };
    for (const own of [false, true]) {
      expect(beside(50, own).alive).toBe(false);
      const further = beside(110, own);
      expect(further.alive).toBe(true);
      expect(further.health).toBeLessThan(60);
    }
  });

  it("has bots aim an arc that lands where they mean", () => {
    for (const [dist, dz] of [[300, -40], [500, -40], [600, 60]]) {
      const { pitch, time } = lobAim(dist, dz, spec);
      const z = (spec.speed * Math.sin(pitch) + spec.lob) * time - (spec.gravity * time * time) / 2;
      expect(spec.speed * Math.cos(pitch) * time).toBeCloseTo(dist, 0);
      expect(Math.abs(z - dz)).toBeLessThan(10);
    }
  });
});

describe("weapons batch two", () => {
  const W = (id: string) => weaponIndex(id);
  const keepAlive = (...ps: PlayerState[]) => ps.forEach((p) => ((p.health = 100), (p.armor = 0), (p.protectedUntil = 0)));

  it("chaingun: starts slow and spins up while held", () => {
    const { world, a } = duel(2000);
    arm(a, W("chaingun"));
    const shotsIn = (ticks: number) => run(world, ticks, { 1: { fire: true } }).filter((e) => e.type === "fire").length;
    const first = shotsIn(30);
    run(world, 60, { 1: { fire: true } });
    const later = shotsIn(30);
    expect(later).toBeGreaterThan(first * 1.8);
    expect(a.spin).toBeCloseTo(1, 1);
    run(world, 120); // let go: it winds down
    expect(a.spin).toBe(0);
  });

  it("laser: held on someone, a steady stream of small hits", () => {
    const { world, a, b } = duel(700);
    arm(a, W("laser"));
    let dealt = 0;
    for (let t = 0; t < 60; t++) {
      keepAlive(b);
      for (const e of run(world, 1, { 1: { fire: true } })) if (e.type === "hit" && e.victim === 2) dealt += e.damage;
    }
    expect(dealt).toBeGreaterThan(70);
    expect(dealt).toBeLessThan(110);
  });

  it("ricochet: a disc bounces off walls without slowing, and after a bounce can hit whoever threw it", () => {
    const { world, a } = duel(2000);
    // Facing the east wall from close in: the disc comes straight back.
    place(a, 350, 0);
    arm(a, W("ricochet"));
    const events = run(world, 1, { 1: { fire: true } });
    const disc = world.projectiles[0];
    expect(disc.weapon).toBe("ricochet");
    const speed = Math.hypot(disc.velocity.x, disc.velocity.y, disc.velocity.z);
    events.push(...run(world, 6, {}));
    if (world.projectiles[0]) expect(Math.hypot(disc.velocity.x, disc.velocity.y, disc.velocity.z)).toBeCloseTo(speed, 3);
    events.push(...run(world, 34, {}));
    expect(events.some((e) => e.type === "bounce")).toBe(true);
    const back = events.find((e) => e.type === "hit" && e.victim === 1 && e.attacker === 1);
    expect(back).toBeDefined();
  });

  it("keys: nine weapons, 9 picks the last", () => {
    expect(WEAPONS[8].id).toBe("ricochet");
    expect(WEAPONS).toHaveLength(9);
  });
});
