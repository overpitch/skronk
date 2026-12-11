import maps from "virtual:maps";
import { RIGS } from "./render/rigs";
import { PLAYER_CHARACTERS, botCharacter, characterLabel } from "./characters";
import { buildNavGraph, type NavGraph } from "./bots/nav";
import { Bot } from "./bots/bot";
import { personalityFor } from "./bots/personality";
import { MonsterDirector } from "./bots/monsterDirector";
import { isMonsterId, MONSTERS } from "./sim/monsters";
import { DUMMY_DEFAULT_SPEED, TargetDummy } from "./bots/targetDummy";
import { Sfx } from "./client/audio";
import { Hud } from "./client/hud";
import { LocalInput } from "./client/localInput";
import { NetClient, serverAddress } from "./client/netClient";
import { Predictor } from "./client/prediction";
import { cleanName, DIFFICULTIES, difficultyOf, loadSettings, MAX_BOTS, MOUSE_SENSITIVITY_RANGE, saveSettings, STICK_SENSITIVITY_RANGE } from "./client/settings";
import { aimAssist, type AssistTarget } from "./client/aimAssist";
import { Zoom } from "./client/zoom";
import { MOVE } from "./sim/movement";
import { GAME_PORT } from "./net/protocol";
import { TrenchBroomLoader } from "./level/trenchbroom/trenchbroomLoader";
import { lerp, set, vec3 } from "./math/vec3";
import { applySnapshot } from "./net/snapshot";
import { browserDevice, chooseQuality, type QualitySetting } from "./render/quality";
import { GameRenderer } from "./render/renderer";
import type { LevelData } from "./level/types";
import { emptyCommand, type PlayerCommand } from "./sim/command";
import type { PlayerId, SimEvent } from "./sim/events";
import { FREE_PLAY, MATCH_PRESETS, matchPreset, REMATCH_READY_TICKS, type MatchRules } from "./sim/match";
import { EYE_HEIGHT, PLAYER_MAXS, PLAYER_MINS } from "./sim/movement";
import { secondsToTicks, TICK_RATE } from "./sim/tick";
import { TuningPanel } from "./client/tuning";
import { VITALS } from "./sim/weapon";
import { TICK_DT, World } from "./sim/world";
import { canFire, cycleWeapon, weaponById, WEAPONS, type Armed, type WeaponId } from "./sim/weapons";

/** Test mode's "All weapons" (or ?allweapons): every weapon, full ammo. */
function armFully(p: Armed) {
  p.weapons = (1 << WEAPONS.length) - 1;
  p.ammo = WEAPONS.map((w) => w.maxAmmo);
  p.loaded = weaponById("shotgun").magazine;
}

/** Your player id in a game on this machine (a network game gets one from the server). */
const LOCAL_PLAYER = 1;
/** Lower the view while dead so it reads as being down. */
const DEAD_EYE_DROP = 30;
/** Never simulate more than this many ticks per frame (e.g. after a tab was hidden). */
const MAX_TICKS_PER_FRAME = 8;

const canvas = document.getElementById("game") as HTMLCanvasElement;
const overlay = document.getElementById("overlay")!;
const status = document.getElementById("status")!;
const debug = document.getElementById("debug")!;

async function start() {
  const params = new URLSearchParams(location.search);
  const settings = loadSettings();
  // ?join plays on the game server (npm run server) on the machine this page came from;
  // ?join=host or ?join=host:port another one. The server picks the map and the bots.
  // A page served by the game server itself (npm run lan) joins without being asked; ?solo stops it.
  const servedByGameServer = location.port === String(GAME_PORT);
  const joining = (params.has("join") || servedByGameServer) && !params.has("solo");
  let net: NetClient | null = null;
  let localId = LOCAL_PLAYER;
  let serverMap: string | null = null;
  // The live site is built with VITE_GAME_SERVER set to the online server's address, if there is one.
  const onlineServer: string | undefined = import.meta.env.VITE_GAME_SERVER || undefined;
  const url = serverAddress(params.get("join") ?? (servedByGameServer ? location.host : ""), location, onlineServer);
  if (joining) {
    status.textContent = `Joining ${url}…`;
    // ?lag=ms pretends the connection is that slow (round trip), to try out prediction at home.
    const lag = Math.max(0, Math.min(1000, Number(params.get("lag")) || 0));
    const joined = await NetClient.connect(url, settings.name || undefined, settings.character, lag);
    net = joined.net;
    localId = joined.welcome.id;
    serverMap = joined.welcome.map;
  }
  // ?map=<name> plays public/assets/maps/<name>.map this visit; otherwise the menu's choice.
  const known = (name: string | null) => !!name && maps.some((m) => m.name === name);
  const mapName = serverMap ?? params.get("map") ?? (known(settings.map) ? settings.map : (maps[0]?.name ?? "test_box"));
  const mapTitle = maps.find((m) => m.name === mapName)?.title ?? mapName;
  // Address options override the menu's saved choices for this visit (handy for testing):
  // ?bots=N bots that roam and fight; ?difficulty=beginner|easy|normal|hard instead of the menu's;
  // ?navdebug draws the bots' walk graph; ?mute plays no sound.
  // ?showcase: one character standing still in front of you, cycling its poses, to walk round and look at
  // (C: the next character). ?character=<id> looks like that one this visit (src/render/rigs.ts; none: the built body).
  const showcase = !net && params.has("showcase");
  const botCount = showcase ? 0 : net ? 0 : params.has("bots") ? Math.max(0, Math.min(MAX_BOTS, Number(params.get("bots")) || 0)) : settings.bots;
  const difficultyParam = DIFFICULTIES.find((d) => d.id === params.get("difficulty")) ?? null;
  let difficultyOverride = difficultyParam;
  const navDebug = params.has("navdebug");
  let muted = params.has("mute");
  // ?dummies=N practice targets (default: one when there are no bots); ?dummyfire makes them shoot back;
  // ?dummyspeed=0..1 sets how fast they strafe (0 stands still).
  const dummiesParam = net ? 0 : params.has("dummies") ? Math.max(0, Math.min(8, Number(params.get("dummies")) || 0)) : null;
  const dummiesShoot = params.has("dummyfire");
  // Test mode (menu button, or ?test): test mode (your own game only): a tuning panel beside the pause menu, P pauses the bots, god mode.
  // Its saved values apply before the bots map the level, so their jumps match.
  const testMode = !net && (settings.testMode || params.has("test"));
  // All weapons (test mode switch, saved in this browser; or ?allweapons): every spawn comes with every
  // weapon and full ammo. Your own game only.
  let allWeapons = params.has("allweapons") || (testMode && localStorage.getItem("skronk.allWeapons") === "1");
  const speedParam = Number(params.get("dummyspeed"));
  const dummySpeed = params.has("dummyspeed") && Number.isFinite(speedParam) ? Math.max(0, Math.min(1, speedParam)) : DUMMY_DEFAULT_SPEED;
  const assets = `${import.meta.env.BASE_URL}assets`;
  status.textContent = `Loading ${mapTitle}…`;
  const level = await new TrenchBroomLoader().load(`${assets}/maps/${mapName}.map`);

  // Match rules: the menu's choice when bots play; practice on your own has no limits.
  // ?fraglimit=N and ?timelimit=minutes set them for this visit (handy for testing the end screen).
  const rulesParam: MatchRules | null =
    params.has("fraglimit") || params.has("timelimit")
      ? {
          fragLimit: Math.max(0, Math.floor(Number(params.get("fraglimit")) || 0)),
          timeLimitTicks: secondsToTicks(Math.max(0, Number(params.get("timelimit")) || 0) * 60),
        }
      : null;
  // Horde is played with or without bots (they fight on your side); the other rules only with bots.
  const rulesFor = (botsPlaying: number): MatchRules => {
    if (rulesParam) return rulesParam;
    const preset = matchPreset(settings.match).rules;
    return preset.mode === "horde" || botsPlaying > 0 ? preset : FREE_PLAY;
  };
  const world = new World(level, rulesFor(botCount));
  // In a network game this is a mirror of the server's world, overwritten by every snapshot.
  const me = world.addPlayer(localId);
  if (allWeapons && !net) armFully(me);
  // Everyone who isn't you: practice dummies and bots, both just command sources.
  const bots: { id: PlayerId; command(world: World): PlayerCommand }[] = [];
  const dummies: TargetDummy[] = [];
  const fighters: Bot[] = [];
  const names = new Map<PlayerId, string>([[localId, "yourself"]]);
  let nextId = LOCAL_PLAYER + 1;
  let nav: NavGraph | null = null;
  const tuning = testMode ? new TuningPanel() : null;
  let botsFrozen = false;
  if (tuning) {
    /** Map units as a 1.8 m person, the player being 56 units tall. */
    const metres = (units: number) => (units / 56) * 1.8;
    tuning.group(
      "Movement",
      [
        { kind: "slider", key: "maxSpeed", label: "Run speed", min: 60, max: 420, step: 5, get: () => MOVE.maxSpeed, set: (v) => (MOVE.maxSpeed = v), show: (v) => `${v} · ${metres(v).toFixed(1)} m/s` },
        { kind: "slider", key: "sprintFactor", label: "Sprint ×", min: 1, max: 2.2, step: 0.05, get: () => MOVE.sprintFactor, set: (v) => (MOVE.sprintFactor = v), show: (v) => `${v.toFixed(2)} · ${metres(v * MOVE.maxSpeed).toFixed(1)} m/s` },
        { kind: "slider", key: "accelerate", label: "Speed-up", min: 1, max: 20, step: 0.5, get: () => MOVE.accelerate, set: (v) => (MOVE.accelerate = v) },
        { kind: "slider", key: "friction", label: "Stopping", min: 1, max: 12, step: 0.5, get: () => MOVE.friction, set: (v) => (MOVE.friction = v) },
        { kind: "slider", key: "airAccelerate", label: "Air control", min: 0, max: 20, step: 0.5, get: () => MOVE.airAccelerate, set: (v) => (MOVE.airAccelerate = v) },
        { kind: "slider", key: "jumpSpeed", label: "Jump", min: 100, max: 420, step: 10, get: () => MOVE.jumpSpeed, set: (v) => (MOVE.jumpSpeed = v), show: (v) => `${v} · ${((v * v) / (2 * MOVE.gravity)).toFixed(0)} high` },
        { kind: "slider", key: "gravity", label: "Gravity", min: 400, max: 1600, step: 20, get: () => MOVE.gravity, set: (v) => (MOVE.gravity = v) },
        {
          kind: "slider", key: "respawnSeconds", label: "Respawn wait", min: 0.5, max: 10, step: 0.5,
          get: () => VITALS.respawnTicks / TICK_RATE, set: (v) => (VITALS.respawnTicks = Math.round(v * TICK_RATE)), show: (v) => `${v} s`,
        },
      ],
      "Speeds in map units a second (a player is 56 tall). Bots map their jumps when the level loads: reload after changing Jump or Gravity.",
    );
    // Weapon sessions: one group per weapon, added as we tune them.
    const shotgun = weaponById("shotgun");
    const falloff = shotgun.falloff!;
    const m = (units: number) => `${units} · ${metres(units).toFixed(1)} m`;
    tuning.group(
      "Shotgun",
      [
        { kind: "slider", key: "damage", label: "Per pellet", min: 2, max: 20, step: 1, get: () => shotgun.damage, set: (v) => (shotgun.damage = v), show: (v) => `${v} · ${v * shotgun.pellets} all in` },
        { kind: "slider", key: "pellets", label: "Pellets", min: 1, max: 20, step: 1, get: () => shotgun.pellets, set: (v) => (shotgun.pellets = v) },
        { kind: "slider", key: "spread", label: "Spread", min: 0.01, max: 0.2, step: 0.005, get: () => shotgun.spread, set: (v) => (shotgun.spread = v), show: (v) => `${((v * 180) / Math.PI).toFixed(1)}°` },
        { kind: "slider", key: "falloffStart", label: "Full damage to", min: 0, max: 1024, step: 16, get: () => falloff.start, set: (v) => (falloff.start = Math.min(v, falloff.end)), show: m },
        { kind: "slider", key: "falloffEnd", label: "Weakest from", min: 64, max: 2048, step: 32, get: () => falloff.end, set: (v) => (falloff.end = Math.max(v, falloff.start + 1)), show: m },
        { kind: "slider", key: "falloffMin", label: "Weakest", min: 0, max: 1, step: 0.05, get: () => falloff.min, set: (v) => (falloff.min = v), show: (v) => `${Math.round(v * 100)}%` },
        {
          kind: "slider", key: "barrelSeconds", label: "Between barrels", min: 0.1, max: 2, step: 0.05,
          get: () => shotgun.fireTicks / TICK_RATE, set: (v) => (shotgun.fireTicks = Math.round(v * TICK_RATE)), show: (v) => `${v.toFixed(2)} s`,
        },
        {
          kind: "slider", key: "loadSeconds", label: "Loading", min: 0.4, max: 2, step: 0.05,
          get: () => shotgun.loadTicks / TICK_RATE, set: (v) => (shotgun.loadTicks = Math.round(v * TICK_RATE)), show: (v) => `${v.toFixed(2)} s`,
        },
        { kind: "slider", key: "knockback", label: "Shove per pellet", min: 0, max: 40, step: 1, get: () => shotgun.knockback, set: (v) => (shotgun.knockback = v) },
      ],
      "100 health. A vest stops a fixed amount of each pellet. Damage drops evenly between the two distances.",
    );
    tuning.group(
      "Vest",
      [
        { kind: "slider", key: "block", label: "Stops per hit", min: 0, max: 15, step: 1, get: () => VITALS.vestBlock, set: (v) => (VITALS.vestBlock = v) },
        { kind: "slider", key: "maxShare", label: "At most", min: 0, max: 1, step: 0.05, get: () => VITALS.vestMaxShare, set: (v) => (VITALS.vestMaxShare = v), show: (v) => `${Math.round(v * 100)}% of a hit` },
        { kind: "slider", key: "wear", label: "Wear", min: 0, max: 1, step: 0.05, get: () => VITALS.vestWear, set: (v) => (VITALS.vestWear = v), show: (v) => `${Math.round(v * 100)}% of what gets through` },
      ],
      "A vest starts at 100% and is gone at 0. Each hit wears it by what it stopped plus a share of what got through, so big hits wreck it.",
    );
    tuning.setVisible(true); // the menu is open at the start
  }
  if (botCount > 0 || navDebug || world.horde) {
    status.textContent = `Mapping ${mapTitle} for bots…`;
    await new Promise((r) => setTimeout(r)); // let the status show before the build blocks
    nav = buildNavGraph(level, world.collision);
  }
  const botSkillLevel = () => (difficultyOverride ?? difficultyOf(settings.difficulty)).skill;
  /** Adds or removes players so there are n of them, made by `make`. */
  const resize = <T extends { id: PlayerId }>(list: T[], n: number, make: (id: PlayerId) => T) => {
    while (list.length > n) {
      const gone = list.pop()!;
      world.removePlayer(gone.id);
      names.delete(gone.id);
    }
    while (list.length < n) {
      const id = nextId++;
      world.addPlayer(id);
      list.push(make(id));
    }
  };
  /** n bots; with none, a practice dummy (unless ?dummies says otherwise). */
  const setBots = (n: number) => {
    if (n > 0 && !nav) nav = buildNavGraph(level, world.collision);
    resize(fighters, n, (id) => new Bot(id, nav!, botSkillLevel(), personalityFor(fighters.length)));
    fighters.forEach((b) => names.set(b.id, b.personality.name));
    const dummyCount = dummiesParam ?? (n > 0 || rulesFor(n).mode === "horde" ? 0 : 1);
    resize(dummies, dummyCount, (id) => new TargetDummy(id, dummiesShoot, dummySpeed));
    dummies.forEach((d, i) => names.set(d.id, dummyCount > 1 ? `Dummy ${i + 1}` : "the dummy"));
    bots.length = 0;
    bots.push(...dummies, ...fighters);
    // Bots joining practice (or all leaving) changes the rules: a fresh match.
    const rules = rulesFor(n);
    const now = world.match.rules;
    if (!net && (rules.fragLimit !== now.fragLimit || rules.timeLimitTicks !== now.timeLimitTicks || (rules.mode ?? "deathmatch") !== (now.mode ?? "deathmatch"))) {
      world.rematch(rules);
    }
  };
  setBots(botCount);
  let showcaseId: PlayerId | null = null;
  if (showcase) {
    // Swap the practice dummy for one that stands where it's put, facing you, and never turns.
    const id = dummies[0]?.id ?? nextId++;
    if (!dummies[0]) world.addPlayer(id);
    const model = world.players.get(id)!;
    const facing = me.yaw;
    const reach = vec3(me.origin.x + Math.cos(facing) * 110, me.origin.y + Math.sin(facing) * 110, me.origin.z);
    const tr = world.collision.traceBox(me.origin, reach, PLAYER_MINS, PLAYER_MAXS);
    const along = Math.max(70, 110 * tr.fraction - 40);
    model.origin = vec3(me.origin.x + Math.cos(facing) * along, me.origin.y + Math.sin(facing) * along, me.origin.z);
    model.prevOrigin = { ...model.origin };
    model.velocity = vec3();
    model.yaw = facing + Math.PI;
    model.protectedUntil = 0;
    const still = facing + Math.PI;
    bots.length = 0;
    bots.push({ id, command: () => ({ ...emptyCommand(), yaw: still }) });
    names.set(id, "the model");
    showcaseId = id;
  }
  const nameOf = (id: PlayerId) => {
    if (isMonsterId(id)) {
      const m = world.body(id);
      return `a ${MONSTERS[m && "kind" in m ? m.kind : "shambler"].name.toLowerCase()}`;
    }
    return id === localId ? "yourself" : (net?.names.get(id) ?? names.get(id) ?? `Player ${id}`);
  };
  // Horde's monsters: moved by a director (on the game server in a network game).
  let director: MonsterDirector | null = null;
  const monsterCommands = () => {
    if (!world.horde) return undefined;
    if (!nav) nav = buildNavGraph(level, world.collision);
    director ??= new MonsterDirector(nav);
    if (botsFrozen) return new Map();
    return director.commands(world);
  };
  if (tuning) {
    const setFrozen = (on: boolean) => {
      botsFrozen = on;
      frozenLabel.classList.toggle("hidden", !on);
      tuning.refresh();
    };
    tuning.group("Test", [
      { kind: "toggle", label: "Pause bots (P)", get: () => botsFrozen, set: setFrozen },
      { kind: "toggle", label: "God mode (can't die)", get: () => world.undying.has(localId), set: (v) => (v ? world.undying.add(localId) : world.undying.delete(localId)) },
      {
        kind: "toggle",
        label: "All weapons (every spawn)",
        get: () => allWeapons,
        set: (v) => {
          allWeapons = v;
          localStorage.setItem("skronk.allWeapons", v ? "1" : "0");
          if (v) armFully(me);
        },
      },
    ]);
    window.addEventListener("keydown", (e) => {
      if (e.code === "KeyP" && !e.repeat && !(e.target instanceof HTMLInputElement && e.target.type === "text")) setFrozen(!botsFrozen);
    });
  }
  // Shown while the bots are paused, so it's never a mystery why nobody moves.
  const frozenLabel = document.body.appendChild(document.createElement("div"));
  frozenLabel.className = "hidden";
  frozenLabel.id = "frozen-label";
  frozenLabel.textContent = "Bots paused · P to let them go";
  // Graphics quality: ?quality=full|light for this visit, else the menu's setting (Auto picks for this device).
  const qualityParam = params.get("quality");
  const qualitySetting: QualitySetting = qualityParam === "full" || qualityParam === "light" ? qualityParam : settings.quality;
  const quality = chooseQuality(qualitySetting, browserDevice());
  const renderer = new GameRenderer(canvas, `${assets}/textures`, quality.profile);
  renderer.loadLevel(level);
  if (nav && navDebug) renderer.setDebugLines(...navLines(nav));
  window.addEventListener("resize", () => renderer.resize());
  // Who looks like whom: you by the menu (or ?character=), bots as robots, everyone else as the server says.
  const characterParam = params.get("character");
  let myCharacter: string | null =
    characterParam === "none" ? null : characterParam && RIGS[characterParam] ? characterParam : settings.character;
  renderer.useCharacters((id) => {
    if (id === localId || id === showcaseId) return myCharacter;
    if (net) return net.characters.get(id) ?? null;
    const bot = fighters.findIndex((b) => b.id === id);
    if (bot >= 0) return botCharacter(bot);
    return dummies.some((d) => d.id === id) ? botCharacter(1) : null;
  }, assets);
  if (showcaseId !== null) renderer.showcase(showcaseId);
  // A caption naming the showcase character and pose, top centre.
  const showcaseLabel = showcaseId !== null ? document.body.appendChild(document.createElement("div")) : null;
  if (showcaseLabel) {
    showcaseLabel.style.cssText =
      "position:fixed;top:14px;left:50%;transform:translateX(-50%);color:#e8ecf4;font:600 18px system-ui,sans-serif;text-shadow:0 1px 3px #000;pointer-events:none;z-index:5";
    // C: the next character (every model, bots' included).
    const all = Object.keys(RIGS);
    window.addEventListener("keydown", (e) => {
      if (e.code === "KeyC") myCharacter = all[(all.indexOf(myCharacter ?? "") + 1) % all.length];
    });
  }
  // Dev server only: handles for poking at the renderer and world from the console (effects, looks).
  if (import.meta.env.DEV) (window as unknown as { skronk: unknown }).skronk = { renderer, world };

  const input = new LocalInput(canvas);
  input.yaw = me.yaw;
  const hud = new Hud(nameOf, !!net);
  const sfx = new Sfx();
  // Audio needs a user gesture; gamepad presses may not count, so take any key or click too.
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, () => sfx.unlock());
  let active = false;
  input.onActivate = () => {
    tuning?.setVisible(false);
    active = true;
    overlay.classList.add("hidden");
    hud.setVisible(true);
    sfx.unlock(); // a click or button press is the user gesture browsers require for audio
  };
  input.onDeactivate = () => {
    tuning?.setVisible(true);
    active = false;
    overlay.classList.remove("hidden");
    hud.setVisible(false);
    // Gamepad pause while the mouse is still locked: release it so the menu is clickable.
    if (document.pointerLockElement) document.exitPointerLock();
  };

  const invertButton = document.getElementById("invert-look") as HTMLButtonElement;
  const sensSlider = document.getElementById("mouse-sens") as HTMLInputElement;
  const sensValue = document.getElementById("mouse-sens-value")!;
  const botButton = document.getElementById("bot-count") as HTMLButtonElement;
  const mapButton = document.getElementById("map-choice") as HTMLButtonElement;
  const difficultyButton = document.getElementById("difficulty") as HTMLButtonElement;
  const matchButton = document.getElementById("match-choice") as HTMLButtonElement;
  const volumeSlider = document.getElementById("volume") as HTMLInputElement;
  const volumeValue = document.getElementById("volume-value")!;
  const networkButton = document.getElementById("network") as HTMLButtonElement;
  const graphicsButton = document.getElementById("graphics") as HTMLButtonElement;
  const nameBox = document.getElementById("player-name") as HTMLInputElement;
  const stickSlider = document.getElementById("stick-sens") as HTMLInputElement;
  const stickValue = document.getElementById("stick-sens-value")!;
  const assistButton = document.getElementById("aim-assist") as HTMLButtonElement;
  const rumbleButton = document.getElementById("rumble") as HTMLButtonElement;
  const characterButton = document.getElementById("character") as HTMLButtonElement;
  sensSlider.min = String(MOUSE_SENSITIVITY_RANGE.min);
  sensSlider.max = String(MOUSE_SENSITIVITY_RANGE.max);
  sensSlider.step = String(MOUSE_SENSITIVITY_RANGE.step);
  const applySettings = () => {
    input.invertLook = settings.invertLook;
    input.mouseSensitivity = settings.mouseSensitivity;
    sensSlider.value = String(settings.mouseSensitivity);
    sensValue.textContent = settings.mouseSensitivity.toFixed(2);
    input.stickSensitivity = settings.stickSensitivity;
    input.rumbleOn = settings.rumble;
    stickSlider.value = String(settings.stickSensitivity);
    stickValue.textContent = settings.stickSensitivity.toFixed(1);
    assistButton.textContent = `Aim assist: ${settings.aimAssist ? "On" : "Off"}`;
    assistButton.setAttribute("aria-pressed", String(settings.aimAssist));
    rumbleButton.textContent = `Rumble: ${settings.rumble ? "On" : "Off"}`;
    rumbleButton.setAttribute("aria-pressed", String(settings.rumble));
    characterButton.textContent = `Character: ${myCharacter ? characterLabel(myCharacter) : "built body"}`;
    invertButton.textContent = `Invert look: ${settings.invertLook ? "On" : "Off"}`;
    invertButton.setAttribute("aria-pressed", String(settings.invertLook));
    mapButton.textContent = `Map: ${mapTitle}`;
    botButton.textContent = fighters.length > 0 ? `Bots: ${fighters.length}` : world.horde ? "Bots: none" : "Bots: none (practice dummy)";
    difficultyButton.textContent = `Difficulty: ${(difficultyOverride ?? difficultyOf(settings.difficulty)).label}`;
    const preset = matchPreset(settings.match).label;
    const horde = matchPreset(settings.match).rules.mode === "horde";
    matchButton.textContent = rulesParam
      ? "Match: set in the address"
      : fighters.length > 0 || horde
        ? `Match: ${preset}`
        : `Match: ${preset} (when bots play)`;
    const modeName = quality.profile.mode === "full" ? "Full" : "Light";
    graphicsButton.textContent = qualitySetting === "auto" ? `Graphics: Auto (${modeName})` : `Graphics: ${modeName}`;
    graphicsButton.title = `${modeName}: ${quality.reason}`;
    networkButton.textContent = net ? "Leave network game" : "Join network game";
    // On the live (https) site there's nothing to join until an online server is set up.
    if (!net && location.protocol === "https:" && !onlineServer) {
      networkButton.textContent = "Network game: no online server yet";
      networkButton.disabled = true;
    }
    if (nameBox !== document.activeElement) nameBox.value = settings.name;
    if (net) {
      // The server decides these in a network game.
      mapButton.textContent = `Map: ${mapTitle} (server)`;
      botButton.textContent = "Bots: set on the server";
      difficultyButton.textContent = "Difficulty: set on the server";
      matchButton.textContent = "Match: set on the server";
      for (const b of [mapButton, botButton, difficultyButton, matchButton]) b.disabled = true;
    }
    const volume = muted ? 0 : settings.volume;
    sfx.setVolume(volume);
    volumeSlider.value = String(volume);
    volumeValue.textContent = `${Math.round(volume * 100)}%`;
  };
  /** Buttons are clicked with the mouse; take focus off so Space (jump) can't press them again. */
  const onClick = (button: HTMLButtonElement, action: () => void) =>
    button.addEventListener("click", () => {
      action();
      button.blur();
    });
  const changeBots = (n: number) => {
    if (net) return;
    settings.bots = Math.max(0, Math.min(MAX_BOTS, n));
    saveSettings(settings);
    setBots(settings.bots);
    applySettings();
  };
  // Click goes round 0..MAX; the controller's LB / RB step down and up.
  onClick(botButton, () => changeBots((fighters.length + 1) % (MAX_BOTS + 1)));
  // Right-click: one fewer (from none, round to the most).
  botButton.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    changeBots((fighters.length + MAX_BOTS) % (MAX_BOTS + 1));
  });
  input.onChangeBots = (delta) => changeBots(fighters.length + delta);
  // Another map: saved, then the page reloads with it (a fresh match).
  const changeMap = (delta: number) => {
    if (net || maps.length < 2) return;
    const i = Math.max(0, maps.findIndex((m) => m.name === mapName));
    const next = maps[(i + delta + maps.length) % maps.length].name;
    settings.map = next;
    saveSettings(settings);
    const url = new URL(location.href);
    if (url.searchParams.has("map")) url.searchParams.set("map", next);
    location.assign(url);
  };
  onClick(mapButton, () => changeMap(1));
  input.onChangeMap = changeMap;
  const cycleDifficulty = () => {
    if (net) return;
    // From what's showing (the address's choice, if it gave one).
    const i = DIFFICULTIES.findIndex((d) => d.id === (difficultyOverride?.id ?? settings.difficulty));
    settings.difficulty = DIFFICULTIES[(i + 1) % DIFFICULTIES.length].id;
    difficultyOverride = null;
    saveSettings(settings);
    for (const b of fighters) b.setSkill(botSkillLevel());
    applySettings();
  };
  onClick(difficultyButton, cycleDifficulty);
  // Match rules: the next choice, and a fresh match with it if bots are playing.
  const cycleMatch = () => {
    if (net) return;
    const i = MATCH_PRESETS.findIndex((m) => m.id === settings.match);
    settings.match = MATCH_PRESETS[(i + 1) % MATCH_PRESETS.length].id;
    saveSettings(settings);
    // A fresh match if the rules in play change (and the practice dummy goes in Horde).
    if (!rulesParam) setBots(fighters.length);
    applySettings();
  };
  onClick(matchButton, cycleMatch);
  input.onCycleMatch = cycleMatch;
  input.onCycleDifficulty = cycleDifficulty;
  volumeSlider.addEventListener("input", () => {
    settings.volume = Number(volumeSlider.value);
    muted = false;
    applySettings();
  });
  volumeSlider.addEventListener("change", () => {
    saveSettings(settings);
    volumeSlider.blur();
  });
  const toggleInvertLook = () => {
    settings.invertLook = !settings.invertLook;
    saveSettings(settings);
    applySettings();
  };
  onClick(invertButton, toggleInvertLook);
  // Join the game server (or leave it for a game on your own): a fresh page either way.
  const toggleNetwork = () => {
    const next = new URL(location.href);
    if (net) {
      next.searchParams.delete("join");
      if (servedByGameServer) next.searchParams.set("solo", "");
    } else {
      next.searchParams.delete("solo");
      if (!servedByGameServer) next.searchParams.set("join", "");
    }
    location.assign(next);
  };
  onClick(networkButton, toggleNetwork);
  // Graphics: Auto, Full, Light, round again. Edge smoothing is fixed when the graphics start, so reload.
  const cycleGraphics = () => {
    const order: QualitySetting[] = ["auto", "full", "light"];
    settings.quality = order[(order.indexOf(qualitySetting) + 1) % order.length];
    saveSettings(settings);
    const next = new URL(location.href);
    next.searchParams.delete("quality");
    location.assign(next);
  };
  onClick(graphicsButton, cycleGraphics);
  // Character: round the players' choices. Others see it straight away in a network game.
  const cycleCharacter = () => {
    const ids = PLAYER_CHARACTERS.map((c) => c.id);
    settings.character = ids[(ids.indexOf(myCharacter ?? "") + 1) % ids.length];
    myCharacter = settings.character;
    net?.setCharacter(settings.character);
    saveSettings(settings);
    applySettings();
  };
  onClick(characterButton, cycleCharacter);
  // Test mode (menu button, saved): starts a fresh game with it on or off, since its values apply before the bots map the level.
  const testButton = document.getElementById("test-mode") as HTMLButtonElement;
  testButton.textContent = `Test mode: ${testMode ? "On" : "Off"}`;
  testButton.setAttribute("aria-pressed", String(testMode));
  testButton.hidden = !!net; // network games have no test mode
  const toggleTestMode = () => {
    settings.testMode = !testMode;
    saveSettings(settings);
    const next = new URL(location.href);
    next.searchParams.delete("test");
    location.assign(next);
  };
  onClick(testButton, toggleTestMode);
  // The panel can cover the menu's button on a narrow window, so it has its own.
  tuning?.headButton("Turn off", toggleTestMode);
  input.onCycleCharacter = cycleCharacter;
  input.onCycleGraphics = cycleGraphics;
  input.onToggleNetwork = toggleNetwork;
  // Your name, for network games. Saved as you type; takes effect next time you join.
  nameBox.addEventListener("input", () => {
    settings.name = cleanName(nameBox.value);
    saveSettings(settings);
  });
  nameBox.addEventListener("keydown", (e) => {
    if (e.key === "Enter") nameBox.blur();
  });
  input.onToggleInvertLook = toggleInvertLook;
  // Controller: look speed (slider, or LT / RT in the menu), aim assist (R3), rumble (L3).
  const { min: stickMin, max: stickMax, step: stickStep } = STICK_SENSITIVITY_RANGE;
  const setStickSpeed = (v: number) => {
    settings.stickSensitivity = Math.round(Math.max(stickMin, Math.min(stickMax, v)) * 10) / 10;
    applySettings();
  };
  stickSlider.addEventListener("input", () => setStickSpeed(Number(stickSlider.value)));
  stickSlider.addEventListener("change", () => {
    saveSettings(settings);
    stickSlider.blur();
  });
  input.onChangeStickSpeed = (delta) => {
    setStickSpeed(settings.stickSensitivity + delta * stickStep);
    saveSettings(settings);
  };
  const toggleAimAssist = () => {
    settings.aimAssist = !settings.aimAssist;
    saveSettings(settings);
    applySettings();
  };
  const toggleRumble = () => {
    settings.rumble = !settings.rumble;
    saveSettings(settings);
    applySettings();
    if (settings.rumble) input.rumble(0.4, 0.4, 150); // so you feel it's on
  };
  onClick(assistButton, toggleAimAssist);
  onClick(rumbleButton, toggleRumble);
  input.onToggleAimAssist = toggleAimAssist;
  input.onToggleRumble = toggleRumble;
  // Aim assist: the enemies you can see right now, chest high.
  const assistEye = vec3();
  const zero = vec3();
  input.aimAssist = (activity, dt) => {
    if (!settings.aimAssist || !me.alive) return { scale: 1, yaw: 0, pitch: 0 };
    set(assistEye, me.origin.x, me.origin.y, me.origin.z + EYE_HEIGHT);
    const targets: AssistTarget[] = [];
    // Enemies only (not your allies in Horde), and the monsters too.
    for (const p of [...world.players.values(), ...world.monsters]) {
      if (p === me || !p.alive || !world.areEnemies(me, p)) continue;
      const centre = vec3(p.origin.x, p.origin.y, p.origin.z + 4);
      if (world.collision.traceBox(assistEye, centre, zero, zero).fraction < 1) continue;
      targets.push({ centre, velocity: p.velocity });
    }
    return aimAssist(assistEye, input.yaw, input.pitch, targets, activity, dt);
  };
  sensSlider.addEventListener("input", () => {
    settings.mouseSensitivity = Number(sensSlider.value);
    applySettings();
  });
  sensSlider.addEventListener("change", () => {
    saveSettings(settings);
    // Otherwise arrow keys would keep nudging the slider during play.
    sensSlider.blur();
  });
  applySettings();
  status.textContent = net
    ? `${mapTitle}: on the game server, ${net.names.size} in the game`
    : `${mapTitle}: ${level.brushes.length} brushes, ${level.spawns.length} spawns`;
  if (net) {
    net.onClose = (reason) => {
      input.onDeactivate();
      status.textContent = `${reason} Trying to reconnect…`;
      // Back in as soon as the server answers again (a restart, a Wi-Fi blip).
      void NetClient.waitForServer(url).then(() => location.reload());
    };
  }
  // Building maps: on the dev server, check the map and list what's wrong in the menu.
  if (import.meta.env.DEV && !net) setTimeout(() => void showMapCheck(level, `${assets}/textures`, nav), 100);

  const eye = vec3();
  const frameEvents: SimEvent[] = [];
  // Network game: your own player runs ahead of the server's snapshots.
  const predictor = new Predictor();
  let last = performance.now();
  let acc = 0;
  let fps = 0;
  let fpsFrames = 0;
  let fpsTime = 0;
  /** Jump held last tick: on the end screen, a fresh press asks for a rematch. */
  let rematchHeld = true;
  /**
   * The weapon you last asked for and when: further wheel steps go on from it, even
   * before a network game's server has made the switch.
   */
  let wanted = { weapon: -1, tick: 0 };
  /** A weapon change asked for: the slot to send (1 = fists), or 0. */
  const weaponSlot = (): number => {
    const req = input.takeWeaponRequest();
    if (!req || !me.alive) return 0;
    const recent = wanted.weapon >= 0 && wanted.weapon !== me.weapon && world.tick - wanted.tick < 30;
    const w = "slot" in req ? req.slot - 1 : cycleWeapon(me, recent ? wanted.weapon : me.weapon, req.cycle);
    if (!canFire(me, w)) return 0;
    wanted = { weapon: w, tick: world.tick };
    return w + 1;
  };

  const zoom = new Zoom();
  const frame = (now: number) => {
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    input.update(dt, !active);

    // On your own the game waits while the menu is open (a network game can't).
    acc = !net && !active ? 0 : acc + dt;
    let ticks = 0;
    let firedNow = false;
    let loadNow = false;
    let firedWeapon: WeaponId = WEAPONS[me.weapon].id;
    frameEvents.length = 0;
    while (acc >= TICK_DT && ticks < MAX_TICKS_PER_FRAME) {
      const local = { ...input.command(), weapon: weaponSlot() };
      const mine = active ? local : { ...local, forward: 0, right: 0, jump: false, sprint: false, fire: false, portal: false, load: false, weapon: 0 };
      // This tick's events: from our own step, or from the server's snapshots.
      const tickEvents: SimEvent[] = [];
      if (net) {
        predictor.sent(net.sendCommand(mine), mine);
        let ack: number | null = null;
        for (const received of net.take()) {
          applySnapshot(world, received.snap);
          // Your own portal trips were already shown (and your view turned) by prediction.
          tickEvents.push(...received.snap.events.filter((e) => !(e.type === "teleport" && e.player === localId)));
          ack = received.ack;
        }
        const predicted = predictor.tick(world, me, ack);
        predictor.writeTo(me);
        if (predicted.teleported) {
          input.yaw = me.yaw;
          input.pitch = me.pitch;
        }
        if (predicted.fired) {
          firedNow = true;
          firedWeapon = predicted.weapon;
        }
        if (predicted.loadStarted) loadNow = true;
      } else {
        // A deliberate jump, not fire: you're usually still shooting when the match ends.
        const press = mine.jump;
        const m = world.match;
        if (m.phase === "over" && press && !rematchHeld && world.tick - m.endTick >= REMATCH_READY_TICKS) world.rematch();
        rematchHeld = press;
        const commands = new Map<PlayerId, PlayerCommand>([[localId, mine]]);
        for (const bot of bots) {
          const p = world.players.get(bot.id);
          // Paused (test mode): they stand where they are, facing the way they were.
          commands.set(bot.id, botsFrozen && p ? { ...emptyCommand(), yaw: p.yaw, pitch: p.pitch } : bot.command(world));
        }
        world.step(commands, monsterCommands());
        tickEvents.push(...world.events);
      }
      for (const e of tickEvents) {
        frameEvents.push(e);
        // Respawning faces you the way the spawn point says; a portal turns you to face out of the exit.
        if (e.type === "respawn" && e.player === localId) {
          if (allWeapons && !net) armFully(me);
          input.yaw = me.yaw;
          input.pitch = 0;
        }
        if (e.type === "teleport" && e.player === localId) {
          input.yaw = me.yaw;
          input.pitch = me.pitch;
        }
      }
      acc -= TICK_DT;
      ticks++;
    }
    if (ticks === MAX_TICKS_PER_FRAME) acc = 0;

    // Interpolate position between ticks; use the latest view angles for responsiveness.
    const alpha = acc / TICK_DT;
    lerp(me.prevOrigin, me.origin, alpha, eye);
    eye.z += EYE_HEIGHT - (me.alive ? 0 : DEAD_EYE_DROP);
    if (net) {
      // A correction from the server fades in rather than jolting the view.
      predictor.smooth(dt);
      eye.x += predictor.offset.x;
      eye.y += predictor.offset.y;
      eye.z += predictor.offset.z;
    }
    const time = now / 1000;
    // Zoom (middle mouse or Z held, right stick click): drops on a hit, a weapon switch, a sprint or death.
    const hitMe = frameEvents.some((e) => e.type === "hit" && e.victim === localId);
    const sprinting = Math.hypot(me.velocity.x, me.velocity.y) > MOVE.maxSpeed * 1.05;
    if (zoom.update(dt, { wanted: active && input.zoomWanted, weapon: WEAPONS[me.weapon].id, alive: me.alive, sprinting, hit: hitMe })) input.dropZoom();
    input.lookScale = zoom.lookScale;
    hud.setScope(zoom.scope);
    renderer.render(
      { world, localId, alpha, eye, yaw: input.yaw, pitch: input.pitch, timeSeconds: time, dt, predictedFire: !!net, zoom: zoom.level, scope: zoom.scope },
      frameEvents,
    );
    if (showcaseLabel) showcaseLabel.textContent = `${myCharacter ? characterLabel(myCharacter) : "Built body"}: ${renderer.showcasePose} (C: next character)`;
    if (firedNow) renderer.localShot(firedWeapon);
    if (loadNow || (!net && frameEvents.some((e) => e.type === "load" && e.player === localId))) {
      renderer.localLoad(WEAPONS[me.weapon].id);
      input.rumble(0.25, 0.4, 70);
    }
    // Rumble: your shots (harder for the heavy weapons), hits on you (by damage), being fragged.
    const rumbleShot = (w: WeaponId) => {
      if (w === "machinegun") input.rumble(0.05, 0.25, 50);
      else if (w === "fists") input.rumble(0.3, 0.1, 80);
      else input.rumble(w === "railgun" ? 0.5 : 0.7, 0.5, w === "rocketlauncher" ? 160 : 120);
    };
    if (firedNow) rumbleShot(firedWeapon);
    for (const e of frameEvents) {
      if (e.type === "fire" && e.player === localId && !net) rumbleShot(e.weapon);
      if (e.type === "hit" && e.victim === localId) input.rumble(Math.min(1, 0.3 + e.damage / 60), 0.4, 140);
      if (e.type === "kill" && e.victim === localId) input.rumble(1, 0.8, 450);
    }
    const said = hud.update(world, me, frameEvents, dt, input.scoresHeld, input.padStatus ? "X" : "L");
    // In a network game your shot's sound plays when you fire, not when the server's word comes back.
    const heard = net ? frameEvents.filter((e) => !((e.type === "fire" || e.type === "load") && e.player === localId)) : frameEvents;
    if (firedNow) heard.push({ type: "fire", player: localId, weapon: firedWeapon, projectile: -1, origin: { ...eye }, dir: { x: 0, y: 0, z: 0 } });
    if (loadNow) heard.push({ type: "load", player: localId, weapon: WEAPONS[me.weapon].id });
    sfx.play(heard, world, localId, eye, input.yaw);
    sfx.announce(said);
    if (active) sfx.movement(world, localId, eye, input.yaw, dt);

    fpsFrames++;
    fpsTime += dt;
    if (fpsTime >= 0.5) {
      fps = Math.round(fpsFrames / fpsTime);
      fpsFrames = 0;
      fpsTime = 0;
    }
    const speed = Math.round(Math.hypot(me.velocity.x, me.velocity.y));
    debug.textContent =
      `${fps} fps  ${speed} ups  ${me.onGround ? "ground" : "air"}\n` +
      `${me.origin.x.toFixed(0)} ${me.origin.y.toFixed(0)} ${me.origin.z.toFixed(0)}  tick ${world.tick}\n` +
      `controller: ${input.padStatus ?? "none (press a button to connect)"}` +
      (nav ? `\nnav: ${nav.nodes.length} nodes, ${nav.edgeCount} links` : "") +
      (net ? `\nnetwork game: you are player ${localId}` : "") +
      `\ngraphics: ${quality.profile.mode} (${quality.reason})`;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  if (import.meta.env.DEV) Object.assign(window, { skronk: { world, input, renderer, level, bots, nav, net, predictor, zoom } });
}

/** Runs the map checker and shows the results under the menu (dev server only). */
async function showMapCheck(level: LevelData, textureRoot: string, nav: NavGraph | null) {
  const { checkLevel } = await import("./devtools/mapCheck");
  // The dev server answers a missing file with the game page, so look at what came back.
  const textureExists = async (name: string) => {
    const res = await fetch(`${textureRoot}/${name}.png`, { method: "HEAD" });
    return res.ok && (res.headers.get("content-type") ?? "").startsWith("image/");
  };
  const issues = await checkLevel(level, { textureExists, nav: nav ?? undefined });
  const box = document.getElementById("map-check") as HTMLDetailsElement;
  const count = (l: string) => issues.filter((i) => i.level === l).length;
  const parts = [["error", "errors"], ["warning", "warnings"], ["note", "notes"]]
    .map(([l, word]) => (count(l) ? `${count(l)} ${count(l) === 1 ? word.slice(0, -1) : word}` : ""))
    .filter(Boolean);
  box.querySelector("summary")!.textContent = parts.length ? `Map check: ${parts.join(", ")}` : "Map check: all good";
  const list = box.querySelector("ul")!;
  list.replaceChildren(
    ...issues.map((i) => {
      const li = document.createElement("li");
      li.className = i.level;
      li.textContent = `${i.level}: ${i.message}`;
      return li;
    }),
  );
  box.open = count("error") + count("warning") > 0;
  box.hidden = false;
  for (const i of issues) console.warn(`[map check] ${i.level}: ${i.message}`);
}

/** The walk graph as line segments at foot level: walks green, jumps yellow, drops orange. */
function navLines(nav: NavGraph): [number[], number[]] {
  const pos: number[] = [];
  const col: number[] = [];
  const feet = -22; // node positions are player origins; draw just above the floor
  for (const n of nav.nodes) {
    for (const e of n.edges) {
      const t = nav.nodes[e.to].pos;
      pos.push(n.pos.x, n.pos.y, n.pos.z + feet, t.x, t.y, t.z + feet);
      const c = e.jump ? [1, 0.85, 0.2] : e.drop ? [1, 0.5, 0.15] : [0.25, 0.9, 0.45];
      col.push(...c, ...c);
    }
  }
  return [pos, col];
}

start().catch((err) => {
  console.error(err);
  const joining = new URLSearchParams(location.search).has("join");
  status.textContent = `Error: ${err instanceof Error ? err.message : String(err)}` + (joining ? " (Remove ?join from the address to play on your own.)" : "");
  overlay.classList.remove("hidden");
});
