/**
 * The on-screen HUD: health, armor, ammo, frags, hit markers, damage flash and
 * short messages. Plain DOM, updated once per rendered frame.
 */
import type { PlayerId, SimEvent } from "../sim/events";
import { TICK_RATE, type PlayerState, type World } from "../sim/world";
import { portalColorCss } from "../render/portalColors";
import { AUTO_REMATCH_TICKS, describeRules, REMATCH_READY_TICKS, ticksLeft } from "../sim/match";
import { canFire, holds, WEAPONS, weaponIndex, type WeaponId } from "../sim/weapons";
import { isMonsterId } from "../sim/monsters";

/** Your best Horde wave on a map, kept in this browser. */
const BEST_KEY = (map: string) => `skronk.hordeBest.${map}`;
function bestWave(map: string): number {
  try {
    return Number(localStorage.getItem(BEST_KEY(map))) || 0;
  } catch {
    return 0;
  }
}
function saveBestWave(map: string, wave: number) {
  try {
    localStorage.setItem(BEST_KEY(map), String(wave));
  } catch {
    // Storage blocked: no record kept.
  }
}

/** What a pickup is called on screen. */
const pickupName = (kind: string) => WEAPONS[weaponIndex(kind)]?.name ?? kind;

/** The clock turns orange in the last minute, or when someone is this close to the frag limit. */
const URGENT_TICKS = 60 * TICK_RATE;
const URGENT_FRAGS = 3;

const HIT_MARKER_SECONDS = 0.14;
const KILL_MARKER_SECONDS = 0.35;
const HIT_DIR_SECONDS = 1.1;
const HIT_DIRS = 4;
const FEED_SECONDS = 5;
const FEED_LINES = 5;
const ANNOUNCE_SECONDS = 2.2;

/** Something worth a big message (and a sound): returned by update for the audio. */
export type Announcement = "lead" | "tied" | "lostLead" | "fragsLeft" | "rivalFragsLeft" | "minute" | "tenSeconds" | "wave" | "waveCleared";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** Names short enough for ten boxes across the weapon bar. */
const SHORT_NAMES: Partial<Record<WeaponId, string>> = {
  machinegun: "MG",
  grenadelauncher: "Grenades",
  rocketlauncher: "Rockets",
};

export class Hud {
  private root = el("hud");
  private health = el("hud-health");
  private armor = el("hud-armor");
  private ammo = el("hud-ammo");
  private weaponName = el("hud-weapon");
  private rounds = el("hud-rounds");
  private loadMsg = el("load-msg");
  private weaponBar = el("weapon-bar");
  private barText = "";
  private frags = el("hud-frags");
  private marker = el("hitmarker");
  private flash = el("damage-flash");
  private centre = el("centre-msg");
  private note = el("pickup-msg");
  private crosshair = el("crosshair");
  private scope = el("scope");
  private scopeLevel = -1;
  private scoreboard = el("scoreboard");
  private scoreRows = this.scoreboard.querySelector("tbody")!;
  private clock = el("match-clock");
  private protectedMsg = el("protected-msg");
  private endBox = el("match-end");
  private scoresHint = el("scores-hint");
  private lastBox = el("last-match");
  private lastTitle = el("last-match-title");
  private lastRows = this.lastBox.querySelector("tbody")!;
  /** The last match's result, kept from its end screen for after the rematch. */
  private lastMatch: { title: string; rows: [name: string, frags: number, deaths: number, me: boolean][] } | null = null;
  private lastShown: unknown = null;
  private winnerText = el("match-winner");
  private rulesText = el("match-rules");
  private nextText = el("match-next");
  private scoreText = "";
  private crosshairColor = "";
  private markerTime = 0;
  private flashLevel = 0;
  private centreText = "";
  private centreTime = 0;
  private noteTime = 0;
  private announceEl = el("announce");
  private announceTime = 0;
  /** Your standing last time anyone scored: in the lead, tied for it, or behind. */
  private standing: "lead" | "tied" | "behind" = "behind";
  /** Frags-left and time calls already made this match. */
  private called = new Set<string>();
  private arcs: { el: HTMLElement; time: number }[] = [];
  private arcCursor = 0;
  private feed = el("kill-feed");
  private feedLines: { el: HTMLElement; time: number }[] = [];
  /** How you last died, for the respawn message. */
  private killedBy = "";

  constructor(
    private nameOf: (id: PlayerId) => string,
    /** In a network game the server starts the next match; on your own you ask for it. */
    private networked = false,
  ) {}

  private visible = false;

  setVisible(visible: boolean) {
    this.visible = visible;
    this.root.classList.toggle("hidden", !visible);
  }

  /** Per frame. Returns the announcements made this frame, for the sounds that go with them. */
  /** The scope's dark ring and fine lines, faded in by how far into the scope you are (0..1). */
  setScope(amount: number) {
    const level = Math.round(amount * 20) / 20;
    if (level === this.scopeLevel) return;
    this.scopeLevel = level;
    this.scope.style.opacity = String(level);
    this.scope.style.display = level > 0 ? "block" : "none";
  }

  update(world: World, me: PlayerState, events: readonly SimEvent[], dt: number, showScores = false, loadKey = "L"): Announcement[] {
    const over = world.match.phase === "over";
    const said = this.announce(world, me, events);
    this.hitDirections(me, events, dt);
    this.killFeed(me, events, dt);
    this.updateScores(world, me, showScores || !me.alive || over);
    this.updateLastMatch(showScores && !over);
    // Fragged: the scores show only until you respawn, so say how to see them again.
    this.scoresHint.classList.toggle("hidden", showScores || over || me.alive);
    this.updateMatch(world, me);
    for (const e of events) {
      if (e.type === "hit" && e.attacker === me.id && e.victim !== me.id) this.showMarker(HIT_MARKER_SECONDS, false);
      if (e.type === "hit" && e.victim === me.id) this.flashLevel = Math.min(0.55, this.flashLevel + 0.22);
      if (e.type === "kill" && e.attacker === me.id && e.victim !== me.id) {
        this.showMarker(KILL_MARKER_SECONDS, true);
        if (!isMonsterId(e.victim)) this.say(`Fragged ${this.nameOf(e.victim)}`, 1.6);
        // A monster you killed with no weapon: it fell out of your portal.
        else if (e.weapon === null) this.say("Portal kill!", 1.4);
      }
      if (e.type === "suddenDeath") this.say("Sudden death: the next frag wins", 3);
      if (e.type === "matchStart") this.say("Fight!", 1.2);
      if (e.type === "pickup" && e.player === me.id) {
        this.note.textContent = `+ ${pickupName(e.kind)}`;
        this.noteTime = 1.2;
      }
    }

    this.markerTime = Math.max(0, this.markerTime - dt);
    this.marker.classList.toggle("on", this.markerTime > 0);
    this.flashLevel *= Math.exp(-5 * dt);
    this.flash.style.opacity = this.flashLevel.toFixed(3);
    this.noteTime = Math.max(0, this.noteTime - dt);
    this.note.style.opacity = Math.min(1, this.noteTime * 3).toFixed(2);

    let centre = "";
    if (over) {
      // The end screen says it all.
    } else if (!me.alive) {
      const seconds = Math.max(0, Math.ceil((me.respawnTick - world.tick) / TICK_RATE));
      centre = world.match.horde
        ? `${this.killedBy || "You're down"}. Back in when the next wave starts`
        : `${this.killedBy || "You were fragged"}. Respawning in ${seconds}`;
    } else if (this.centreTime > 0) {
      this.centreTime -= dt;
      centre = this.centreText;
    }
    if (this.centre.textContent !== centre) this.centre.textContent = centre;

    // The ring round the crosshair is the colour your next portal shot places.
    const next = portalColorCss(true, world.nextPortalSlot(world.portalOwnerOf(me)));
    if (next !== this.crosshairColor) {
      this.crosshairColor = next;
      this.crosshair.style.setProperty("--portal-next", next);
    }

    setText(this.health, String(Math.max(0, me.health)));
    // The vest's durability; none until you pick one up.
    setText(this.armor, me.armor > 0 ? `${me.armor}%` : "NONE");
    const spec = WEAPONS[me.weapon];
    const ammo = me.ammo[me.weapon];
    setText(this.weaponName, spec.name.toUpperCase());
    // With a magazine: a shell for each barrel, lit if it's loaded, and the number is what's spare.
    setText(this.ammo, spec.ammoPerShot > 0 ? String(spec.magazine > 0 ? Math.max(0, ammo - me.loaded) : ammo) : "");
    this.rounds.classList.toggle("hidden", spec.magazine === 0);
    this.rounds.classList.toggle("loading", me.loading > 0);
    [...this.rounds.children].forEach((shell, i) => shell.classList.toggle("spent", me.loaded <= i));
    const empty = me.alive && !over && spec.magazine > 0 && me.loaded === 0 && ammo > 0 && me.loading === 0;
    this.loadMsg.classList.toggle("hidden", !empty);
    if (empty) setText(this.loadMsg, `Empty: ${loadKey} to load`);
    this.updateWeaponBar(me);
    setText(this.frags, `${world.match.horde ? "KILLS" : "FRAGS"} ${me.frags}`);
    this.health.classList.toggle("low", me.health <= 25);
    this.ammo.classList.toggle("low", spec.ammoPerShot > 0 && ammo <= spec.maxAmmo * 0.1);

    this.announceTime = Math.max(0, this.announceTime - dt);
    this.announceEl.style.opacity = Math.min(1, this.announceTime * 2.5).toFixed(2);
    return said;
  }

  /**
   * The big calls: lead taken, tied or lost (when someone scores), frags left to win,
   * a minute and ten seconds left. Each frags-left and time call once per match.
   */
  private announce(world: World, me: PlayerState, events: readonly SimEvent[]): Announcement[] {
    const said: Announcement[] = [];
    const m = world.match;
    const say = (kind: Announcement, text: string, bad = false) => {
      said.push(kind);
      this.announceEl.textContent = text;
      this.announceEl.classList.toggle("bad", bad);
      this.announceTime = ANNOUNCE_SECONDS;
    };
    for (const e of events) {
      if (e.type === "matchStart") {
        this.called.clear();
        this.standing = "behind";
      }
      if (e.type === "waveStart") say("wave", `Wave ${e.wave}`);
      if (e.type === "waveCleared") say("waveCleared", `Wave ${e.wave} cleared`);
      if (e.type === "matchOver" && m.horde && m.horde.wave > bestWave(world.level.name)) saveBestWave(world.level.name, m.horde.wave);
      if (e.type === "kill" && e.victim === me.id) {
        const how = e.weapon ? ` (${WEAPONS[weaponIndex(e.weapon)].name.toLowerCase()})` : "";
        this.killedBy =
          e.attacker === null ? "You fell" : e.attacker === me.id ? `You fragged yourself${how}` : `Fragged by ${this.nameOf(e.attacker)}${how}`;
      }
    }
    // Who's ahead only matters when you're playing against each other.
    if (m.phase !== "playing" || world.players.size < 2 || m.horde) return said;

    if (events.some((e) => e.type === "kill")) {
      let best = -Infinity;
      let leader: PlayerState | null = null;
      for (const p of world.players.values()) {
        if (p === me) continue;
        if (p.frags > best) {
          best = p.frags;
          leader = p;
        }
      }
      const now = me.frags > best ? "lead" : me.frags === best && me.frags > 0 ? "tied" : "behind";
      if (now !== this.standing) {
        if (now === "lead") say("lead", "You've taken the lead");
        else if (now === "tied") say("tied", "Tied for the lead");
        else if (this.standing === "lead" || this.standing === "tied") say("lostLead", "You've lost the lead", true);
        this.standing = now;
      }
      // Close to the frag limit.
      const limit = m.rules.fragLimit;
      const top = Math.max(me.frags, best);
      const left = limit - top;
      if (limit > 0 && (left === 1 || left === 3) && !this.called.has(`frags${left}`)) {
        this.called.add(`frags${left}`);
        const frags = left === 1 ? "1 frag" : `${left} frags`;
        if (me.frags === top) say("fragsLeft", `${frags} to win`);
        else say("rivalFragsLeft", `${capitalise(this.nameOf(leader!.id))} needs ${frags}`, true);
      }
    }
    if (m.rules.timeLimitTicks > 0 && !m.suddenDeath) {
      const left = ticksLeft(m, world.tick);
      if (left <= 60 * TICK_RATE && left > 59 * TICK_RATE && !this.called.has("minute")) {
        this.called.add("minute");
        say("minute", "1 minute left");
      }
      if (left <= 10 * TICK_RATE && left > 9 * TICK_RATE && !this.called.has("ten")) {
        this.called.add("ten");
        say("tenSeconds", "10 seconds", true);
      }
    }
    return said;
  }

  /** Red arcs round the crosshair pointing back the way each hit came (through portals too). */
  private hitDirections(me: PlayerState, events: readonly SimEvent[], dt: number) {
    if (this.arcs.length === 0) {
      const root = el("hit-dirs");
      for (let i = 0; i < HIT_DIRS; i++) {
        const arc = document.createElement("div");
        arc.className = "arc";
        // An arc at the top of a ring (straight ahead); turned to point the right way.
        arc.innerHTML =
          '<svg viewBox="0 0 260 260" width="260" height="260"><path d="M 75 22 A 120 120 0 0 1 185 22" fill="none" stroke="#ff3b2f" stroke-width="10" stroke-linecap="round"/></svg>';
        root.append(arc);
        this.arcs.push({ el: arc, time: 0 });
      }
    }
    for (const e of events) {
      if (e.type !== "hit" || e.victim !== me.id || e.attacker === me.id) continue;
      // Angle of the hit's direction relative to where you face: 0 ahead, positive to the left.
      const rel = Math.atan2(e.from.y, e.from.x) - me.yaw;
      const a = this.arcs[this.arcCursor];
      this.arcCursor = (this.arcCursor + 1) % this.arcs.length;
      a.time = HIT_DIR_SECONDS;
      a.el.style.transform = `rotate(${(-rel * 180) / Math.PI}deg)`;
    }
    for (const a of this.arcs) {
      a.time = Math.max(0, a.time - dt);
      a.el.style.opacity = Math.min(1, a.time * 1.6).toFixed(2);
    }
  }

  /** "Bot 1 [Railgun] You": one line per frag, top right, fading after a few seconds. */
  private killFeed(me: PlayerState, events: readonly SimEvent[], dt: number) {
    const who = (id: number) => (id === me.id ? "You" : capitalise(this.nameOf(id)));
    for (const e of events) {
      // Monsters falling would flood it: only frags of players go in.
      if (e.type !== "kill" || isMonsterId(e.victim)) continue;
      const line = document.createElement("div");
      line.className = "line";
      if (e.victim === me.id || e.attacker === me.id) line.classList.add("me");
      const weapon = e.weapon ? WEAPONS[weaponIndex(e.weapon)].name : "";
      if (e.attacker === null) line.textContent = `${who(e.victim)} fell`;
      else if (isMonsterId(e.attacker)) line.textContent = `${who(e.attacker)} got ${who(e.victim)}`;
      else if (e.attacker === e.victim) {
        const you = e.victim === me.id;
        line.textContent =
          e.weapon === "rocketlauncher"
            ? `${who(e.victim)} ${you ? "were" : "was"} caught in ${you ? "your" : "their"} own blast`
            : `${who(e.victim)} shot ${you ? "yourself" : "themselves"}`;
      }
      else {
        const w = document.createElement("span");
        w.className = "weapon";
        w.textContent = `[${weapon}]`;
        line.append(who(e.attacker), w, who(e.victim));
      }
      this.feed.append(line);
      this.feedLines.push({ el: line, time: FEED_SECONDS });
      while (this.feedLines.length > FEED_LINES) this.feedLines.shift()!.el.remove();
    }
    for (const l of this.feedLines) {
      l.time -= dt;
      l.el.style.opacity = Math.min(1, l.time * 1.5).toFixed(2);
    }
    while (this.feedLines.length && this.feedLines[0].time <= 0) this.feedLines.shift()!.el.remove();
  }

  /** One box per slot: short name over key and ammo; the weapon in hand lit. */
  private updateWeaponBar(me: PlayerState) {
    // Only the weapons you're carrying (eleven slots don't fit across the screen).
    const parts = WEAPONS.map((w, i) => {
      const held = holds(me, i);
      if (!held) return "";
      const cls = ["slot", i === me.weapon ? "current" : "", held ? "" : "missing", held && !canFire(me, i) ? "empty" : ""].filter(Boolean).join(" ");
      const ammo = w.ammoPerShot > 0 && held ? ` ${me.ammo[i]}` : "";
      const key = i < 9 ? String(i + 1) : "0";
      // Every slot names its gun, so you never have to remember which number is which.
      const name = SHORT_NAMES[w.id] ?? w.name;
      return `<span class="${cls}"><span class="name">${name}</span><span><span class="key">${key}</span>${ammo}</span></span>`;
    });
    const markup = parts.join("");
    if (markup === this.barText) return;
    this.barText = markup;
    this.weaponBar.innerHTML = markup;
  }

  /** The clock and frag race at the top, spawn protection, and the end screen. */
  private updateMatch(world: World, me: PlayerState) {
    const m = world.match;
    const { fragLimit, timeLimitTicks } = m.rules;
    const over = m.phase === "over";
    const limited = fragLimit > 0 || timeLimitTicks > 0;

    // The clock and protection notice belong to play; the menu covers the rest.
    this.clock.classList.toggle("hidden", !(limited || m.horde) || over || !this.visible);
    if (m.horde && !over) {
      // Horde: the wave, what's left of it, and your kills.
      const h = m.horde;
      const kills = `Kills: ${me.frags}`;
      let text: string;
      if (h.nextWaveTick > 0) {
        const s = Math.max(0, Math.ceil((h.nextWaveTick - world.tick) / TICK_RATE));
        text = h.wave === 0 ? `Get ready  ·  wave 1 in ${s}` : `Wave ${h.wave} cleared  ·  next in ${s}  ·  ${kills}`;
      } else {
        const left = h.toSpawn + world.monsters.filter((x) => x.alive).length;
        text = `Wave ${h.wave}  ·  ${left} left  ·  ${kills}`;
      }
      const best = bestWave(world.level.name);
      setText(this.clock, best > 0 ? `${text}  ·  best: wave ${best}` : text);
      this.clock.classList.toggle("urgent", h.nextWaveTick === 0 && !me.alive);
    } else if (limited && !over) {
      const parts: string[] = [];
      const left = ticksLeft(m, world.tick);
      if (m.suddenDeath) parts.push("SUDDEN DEATH");
      else if (timeLimitTicks > 0) {
        const s = Math.ceil(left / TICK_RATE);
        parts.push(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
      }
      // You against the best of the rest.
      let rival: PlayerState | null = null;
      for (const p of world.players.values()) {
        if (p !== me && (!rival || p.frags > rival.frags || (p.frags === rival.frags && p.id < rival.id))) rival = p;
      }
      parts.push(`You: ${me.frags}`);
      if (rival) parts.push(`${capitalise(this.nameOf(rival.id))}: ${rival.frags}`);
      if (fragLimit > 0) parts.push(`first to ${fragLimit}`);
      setText(this.clock, parts.join("  ·  "));
      const best = Math.max(me.frags, rival?.frags ?? 0);
      const urgent = m.suddenDeath || (timeLimitTicks > 0 && left <= URGENT_TICKS) || (fragLimit > 0 && fragLimit - best <= URGENT_FRAGS);
      this.clock.classList.toggle("urgent", urgent);
    }

    this.protectedMsg.classList.toggle("hidden", !this.visible || over || !me.alive || world.tick >= me.protectedUntil);

    this.endBox.classList.toggle("hidden", !over);
    this.nextText.classList.toggle("hidden", !over);
    if (!over) return;
    if (m.horde) {
      setText(this.winnerText, `Overrun on wave ${m.horde.wave}`);
      const best = bestWave(world.level.name);
      setText(this.rulesText, `Horde · ${me.frags} kills · best: wave ${Math.max(best, m.horde.wave)}`);
    } else {
      const winner = m.winner === me.id ? "You win!" : m.winner === null ? "Match over" : `${capitalise(this.nameOf(m.winner))} wins`;
      setText(this.winnerText, winner);
      setText(this.rulesText, capitalise(describeRules(m.rules)));
    }
    // Kept for after the rematch (hold Tab or View to see it again).
    const title = m.horde ? `Last match: overrun on wave ${m.horde.wave}` : `Last match: ${m.winner === me.id ? "you won" : m.winner === null ? "no winner" : `${this.nameOf(m.winner)} won`}`;
    const rows = [...world.players.values()]
      .sort((a, b) => b.frags - a.frags || a.deaths - b.deaths || a.id - b.id)
      .map((p): [string, number, number, boolean] => [p.id === me.id ? "You" : this.nameOf(p.id), p.frags, p.deaths, p.id === me.id]);
    this.lastMatch = { title, rows };
    const since = world.tick - m.endTick;
    const next = this.networked
      ? `Next match in ${Math.max(0, Math.ceil((AUTO_REMATCH_TICKS - since) / TICK_RATE))}`
      : since >= REMATCH_READY_TICKS
        ? "Space or A for a rematch · hold Tab or View later to see this again"
        : "";
    setText(this.nextText, next);
  }

  /** The match before this one, under the live scores. */
  private updateLastMatch(show: boolean) {
    const last = show ? this.lastMatch : null;
    this.lastBox.classList.toggle("hidden", !last);
    if (!last || last === this.lastShown) return;
    this.lastShown = last;
    setText(this.lastTitle, last.title);
    this.lastRows.replaceChildren(
      ...last.rows.map(([name, frags, deaths, mine]) => {
        const tr = document.createElement("tr");
        if (mine) tr.className = "me";
        for (const value of [name, String(frags), String(deaths)]) {
          const td = document.createElement("td");
          td.textContent = value;
          tr.append(td);
        }
        return tr;
      }),
    );
  }

  /** Everyone, most frags first (fewest deaths breaks ties); you highlighted. */
  private updateScores(world: World, me: PlayerState, show: boolean) {
    this.scoreboard.classList.toggle("hidden", !show);
    if (!show) return;
    const head = this.scoreboard.querySelector("thead th:nth-child(2)");
    if (head) setText(head as HTMLElement, world.match.horde ? "Kills" : "Frags");
    const rows = [...world.players.values()].sort((a, b) => b.frags - a.frags || a.deaths - b.deaths || a.id - b.id);
    const text = rows.map((p) => `${p.id}:${p.frags}:${p.deaths}:${this.nameOf(p.id)}`).join("|");
    if (text === this.scoreText) return;
    this.scoreText = text;
    this.scoreRows.replaceChildren(
      ...rows.map((p) => {
        const tr = document.createElement("tr");
        if (p.id === me.id) tr.className = "me";
        for (const value of [p.id === me.id ? "You" : this.nameOf(p.id), String(p.frags), String(p.deaths)]) {
          const td = document.createElement("td");
          td.textContent = value;
          tr.append(td);
        }
        return tr;
      }),
    );
  }

  private showMarker(seconds: number, kill: boolean) {
    this.markerTime = seconds;
    this.marker.classList.toggle("kill", kill);
  }

  private say(text: string, seconds: number) {
    this.centreText = text;
    this.centreTime = seconds;
  }
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function setText(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
}
