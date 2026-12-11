/**
 * Copying a world's state into a snapshot (on the server) and a snapshot into a
 * world (on a client). The client's World is a mirror: it's never stepped, just
 * overwritten, so the renderer and HUD draw it exactly as they draw a local game.
 */
import { set, vec3, type Vec3 } from "../math/vec3";
import type { World } from "../sim/world";
import type { PlayerSnap, V3, WorldSnapshot } from "./protocol";

const v3 = (v: Vec3): V3 => [v.x, v.y, v.z];
const into = (out: Vec3, a: V3) => set(out, a[0], a[1], a[2]);

export function captureSnapshot(world: World): WorldSnapshot {
  const players: PlayerSnap[] = [...world.players.values()].map((p) => ({
    id: p.id,
    team: p.team,
    origin: v3(p.origin),
    prev: v3(p.prevOrigin),
    velocity: v3(p.velocity),
    yaw: p.yaw,
    pitch: p.pitch,
    onGround: p.onGround,
    alive: p.alive,
    health: p.health,
    armor: p.armor,
    weapon: p.weapon,
    weapons: p.weapons,
    ammo: [...p.ammo],
    loaded: p.loaded,
    loading: p.loading,
    firing: p.firing,
    spin: p.spin,
    frags: p.frags,
    deaths: p.deaths,
    respawnTick: p.respawnTick,
    fireCooldown: p.fireCooldown,
    portalCooldown: p.portalCooldown,
    portalHeld: p.portalHeld,
    protectedUntil: p.protectedUntil,
  }));
  return {
    tick: world.tick,
    match: { ...world.match, rules: { ...world.match.rules } },
    players,
    projectiles: world.projectiles.map((pr) => ({
      id: pr.id,
      owner: pr.owner,
      origin: v3(pr.origin),
      prev: v3(pr.prevOrigin),
      velocity: v3(pr.velocity),
      hops: pr.hops,
      weapon: pr.weapon,
      fuse: pr.fuse,
      bounces: pr.bounces,
    })),
    monsters: world.monsters.map((m) => ({
      id: m.id,
      kind: m.kind,
      origin: v3(m.origin),
      prev: v3(m.prevOrigin),
      velocity: v3(m.velocity),
      yaw: m.yaw,
      onGround: m.onGround,
      health: m.health,
      alive: m.alive,
      windup: m.windup,
      attackCooldown: m.attackCooldown,
      diedTick: m.diedTick,
      chargeWindup: m.chargeWindup,
      charge: m.charge,
      chargeYaw: m.chargeYaw,
      chargeCooldown: m.chargeCooldown,
      stun: m.stun,
    })),
    portals: world.portals.map((p) => ({ ...p })),
    pickups: world.pickups.map((pk) => pk.availableAtTick),
    events: world.events,
  };
}

/** Makes `world` match the snapshot: players come and go, everything else is overwritten. */
export function applySnapshot(world: World, snap: WorldSnapshot) {
  world.tick = snap.tick;
  world.match = snap.match;
  const present = new Set(snap.players.map((p) => p.id));
  for (const id of [...world.players.keys()]) if (!present.has(id)) world.removePlayer(id);
  for (const s of snap.players) {
    const p = world.players.get(s.id) ?? world.addPlayer(s.id, s.team);
    p.team = s.team;
    into(p.origin, s.origin);
    into(p.prevOrigin, s.prev);
    into(p.velocity, s.velocity);
    p.yaw = s.yaw;
    p.pitch = s.pitch;
    p.onGround = s.onGround;
    p.alive = s.alive;
    p.health = s.health;
    p.armor = s.armor;
    p.weapon = s.weapon;
    p.weapons = s.weapons;
    p.ammo = [...s.ammo];
    p.loaded = s.loaded;
    p.loading = s.loading;
    p.firing = s.firing;
    p.spin = s.spin ?? 0;
    p.frags = s.frags;
    p.deaths = s.deaths;
    p.respawnTick = s.respawnTick;
    p.fireCooldown = s.fireCooldown;
    p.portalCooldown = s.portalCooldown;
    p.portalHeld = s.portalHeld;
    p.protectedUntil = s.protectedUntil;
  }
  world.projectiles.length = 0;
  for (const s of snap.projectiles) {
    world.projectiles.push({
      id: s.id,
      owner: s.owner,
      origin: into(vec3(), s.origin),
      prevOrigin: into(vec3(), s.prev),
      velocity: into(vec3(), s.velocity),
      hops: s.hops,
      weapon: s.weapon,
      fuse: s.fuse,
      bounces: s.bounces,
    });
  }
  world.monsters.length = 0;
  for (const s of snap.monsters ?? []) {
    world.monsters.push({
      id: s.id,
      kind: s.kind,
      origin: into(vec3(), s.origin),
      prevOrigin: into(vec3(), s.prev),
      velocity: into(vec3(), s.velocity),
      onGround: s.onGround,
      groundNormal: vec3(0, 0, 1),
      yaw: s.yaw,
      pitch: 0,
      health: s.health,
      alive: s.alive,
      windup: s.windup,
      attackCooldown: s.attackCooldown,
      diedTick: s.diedTick,
      chargeWindup: s.chargeWindup ?? 0,
      charge: s.charge ?? 0,
      chargeYaw: s.chargeYaw ?? 0,
      chargeCooldown: s.chargeCooldown ?? 0,
      stun: s.stun ?? 0,
      fallSpeed: 0,
      portalBy: -1,
      portalTick: 0,
      team: -1,
      protectedUntil: 0,
    });
  }
  world.restorePortals(snap.portals);
  snap.pickups.forEach((at, i) => {
    if (world.pickups[i]) world.pickups[i].availableAtTick = at;
  });
  world.events = snap.events;
}
