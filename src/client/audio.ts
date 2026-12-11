/**
 * Synthesized sound effects (Web Audio, no sound files). Browsers only allow
 * audio after a user gesture, so call unlock() from a click or button press.
 */
import type { PlayerId, SimEvent } from "../sim/events";
import type { Vec3 } from "../math/vec3";
import { MOVE } from "../sim/movement";
import { TICK_DT } from "../sim/tick";
import { weaponById, type WeaponId } from "../sim/weapons";
import { PUMP_BACK, PUMP_FORWARD } from "../render/gunMotion";
import type { World } from "../sim/world";
import type { Announcement } from "./hud";

/** Ground covered per footstep, map units. */
const STRIDE = 110;
/** Footsteps are only heard above this speed (walking quietly is a choice), and landings from this fall speed. */
const STEP_SPEED = MOVE.maxSpeed * 0.6;
const LAND_SPEED = 300;
/** At or below this health your heart pounds. */
const HEARTBEAT_HEALTH = 25;

const HEARING_DISTANCE = 1600;

/** Soft clipping for a WaveShaper: quiet sounds come out louder, loud ones level off below 1. */
const OVERDRIVE = Float32Array.from({ length: 1025 }, (_, i) => Math.tanh((i / 512 - 1) * 1.6));

export class Sfx {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private volume = 1;
  private noise!: AudioBuffer;
  /** Per player: ground covered since the last footstep, whether on the ground and how fast falling last frame. */
  private feet = new Map<PlayerId, { travelled: number; onGround: boolean; fall: number; x: number; y: number }>();
  private heartTime = 0;
  /** Each player's last pump sound, to cut it off if they switch or die. */
  private pumps = new Map<PlayerId, GainNode>();

  /** 0 silent, 1 full. */
  setVolume(volume: number) {
    this.volume = volume;
    if (this.ctx) this.master.gain.value = 0.45 * volume;
  }

  unlock() {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.45 * this.volume;
      this.master.connect(this.ctx.destination);
      const len = Math.floor(this.ctx.sampleRate * 1.5);
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  /** Plays sounds for a frame's events, heard from the listener's position and facing. */
  play(events: readonly SimEvent[], world: World, localId: PlayerId, ear: Vec3, yaw: number) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return;
    const at = (pos: Vec3) => this.place(pos, ear, yaw);
    for (const e of events) {
      switch (e.type) {
        case "fire": {
          const [gain, pan] = e.player === localId ? [1, 0] : at(e.origin);
          if (e.weapon === "fists") this.swing(gain, pan);
          else if (e.weapon === "shotgun") this.boom(gain, pan);
          else if (e.weapon === "rocketlauncher") this.launch(gain, pan);
          else if (e.weapon === "grenadelauncher") this.thunk(gain, pan);
          else if (e.weapon === "railgun") this.zap(gain, pan);
          else if (e.weapon === "chaingun") this.shot(gain * 0.7, pan);
          else if (e.weapon === "laser") this.buzz(gain, pan);
          else if (e.weapon === "ricochet") this.whirr(gain, pan);
          else this.shot(gain, pan);
          break;
        }
        case "monsterCharge": {
          const m = this.monsterAt(e.monster);
          if (m) this.roar(...at(m.pos));
          break;
        }
        case "monsterStunned": {
          const m = this.monsterAt(e.monster);
          if (m) this.slam(...at(m.pos));
          break;
        }
        case "monsterAttack": {
          const m = this.monsterAt(e.monster);
          if (m?.kind === "spitter") this.hork(...at(m.pos));
          else if (m) this.snarl(...at(m.pos), m.kind === "runner" ? 1.8 : 1);
          break;
        }
        case "bounce":
          this.clink(...at(e.pos));
          break;
        case "explosion":
          this.blast(...at(e.pos));
          break;
        case "load": {
          const who = world.players.get(e.player);
          if (e.player === localId) this.pump(1, 0, e.player, e.weapon);
          else if (who) this.pump(...at(who.origin), e.player, e.weapon);
          break;
        }
        case "weaponSwitch":
          this.stopPump(e.player);
          if (e.player === localId) {
            this.tone("square", 1100, 1000, 0.02, 0.06);
            this.tone("square", 700, 650, 0.03, 0.06, 0.07);
          }
          break;
        case "dryFire":
          if (e.player === localId) this.tone("square", 2200, 2000, 0.015, 0.12);
          break;
        case "impact":
          if (e.weapon === "spit") this.splat(...at(e.pos));
          else this.impact(...at(e.pos));
          break;
        case "hit":
          if (e.weapon === "fists") this.thud(...at(e.pos));
          if (e.attacker === localId && e.victim !== localId) this.tone("sine", 1500, 1300, 0.06, 0.25); // hit marker
          if (e.victim === localId) {
            this.hurt();
            if (e.saved > 0) this.armorHit();
          }
          break;
        case "kill":
          this.stopPump(e.victim);
          if (e.attacker === localId && e.victim !== localId) {
            this.tone("triangle", 880, 880, 0.09, 0.3);
            this.tone("triangle", 1320, 1320, 0.14, 0.3, 0.08);
          }
          if (e.victim === localId) this.tone("sawtooth", 220, 55, 0.6, 0.35);
          break;
        case "shielded":
          if (e.attacker === localId) this.tone("square", 900, 700, 0.05, 0.08); // a dull tick: no damage
          break;
        case "matchOver":
          // Rising for a win, falling otherwise.
          if (e.winner === localId) [660, 880, 1320].forEach((f, i) => this.tone("triangle", f, f, 0.22, 0.3, i * 0.14));
          else [440, 370, 294].forEach((f, i) => this.tone("triangle", f, f, 0.26, 0.28, i * 0.18));
          break;
        case "matchStart":
          this.tone("square", 440, 440, 0.12, 0.12);
          this.tone("square", 880, 880, 0.2, 0.12, 0.15);
          break;
        case "pickup":
          if (e.player === localId) this.pickup(e.kind);
          break;
        case "respawn":
          if (e.player === localId) this.tone("sine", 300, 600, 0.25, 0.2);
          break;
        case "teleport":
          if (e.player === localId) {
            this.tone("sine", 600, 160, 0.22, 0.22);
            this.tone("triangle", 1400, 500, 0.15, 0.06);
          }
          break;
        case "portalShot":
          if (e.player !== localId) break;
          if (e.portal !== null) {
            // A rising whoosh as it opens.
            this.tone("sine", 180, 520, 0.2, 0.28);
            this.tone("triangle", 700, 1500, 0.12, 0.07, 0.03);
          } else {
            this.tone("square", 320, 110, 0.12, 0.08);
          }
          break;
      }
    }
  }

  /**
   * Per frame, from the world as it stands: footsteps of anyone running on the
   * ground (so you hear a bot coming), landing thumps, and your heartbeat when
   * you're nearly dead.
   */
  movement(world: World, localId: PlayerId, ear: Vec3, yaw: number, dt: number) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return;
    for (const id of this.feet.keys()) if (!world.players.has(id)) this.feet.delete(id);
    for (const p of world.players.values()) {
      let f = this.feet.get(p.id);
      if (!f) this.feet.set(p.id, (f = { travelled: 0, onGround: p.onGround, fall: 0, x: p.origin.x, y: p.origin.y }));
      const moved = Math.hypot(p.origin.x - f.x, p.origin.y - f.y);
      f.x = p.origin.x;
      f.y = p.origin.y;
      if (!p.alive || moved > 200) {
        // Dead, or a teleport: no steps for that.
        f.travelled = 0;
        f.onGround = p.onGround;
        continue;
      }
      const [gain, pan] = p.id === localId ? [0.45, 0] : this.place(p.origin, ear, yaw);
      if (p.onGround && !f.onGround && f.fall > LAND_SPEED) this.land(gain, pan, Math.min(1, f.fall / 800));
      const speed = Math.hypot(p.velocity.x, p.velocity.y);
      if (p.onGround && speed > STEP_SPEED) {
        f.travelled += moved;
        if (f.travelled >= STRIDE) {
          f.travelled = 0;
          this.step(gain, pan);
        }
      }
      f.onGround = p.onGround;
      f.fall = p.onGround ? 0 : Math.max(f.fall, -p.velocity.z);
    }
    // The horde: where each monster is (for their snarls), and the odd groan from one near you.
    this.monsterSpots.clear();
    for (const m of world.monsters) if (m.alive) this.monsterSpots.set(m.id, { pos: m.origin, kind: m.kind });
    this.groanTime -= dt;
    if (this.groanTime <= 0 && this.monsterSpots.size > 0) {
      this.groanTime = 0.6 + Math.random() * 1.2;
      const near = [...this.monsterSpots.values()].map((m) => m.pos).filter((p) => Math.hypot(p.x - ear.x, p.y - ear.y) < 1200);
      if (near.length) this.groan(...this.place(near[Math.floor(Math.random() * near.length)], ear, yaw));
    }
    const me = world.players.get(localId);
    this.heartTime -= dt;
    if (me && me.alive && me.health <= HEARTBEAT_HEALTH && this.heartTime <= 0) {
      this.heartTime = 0.85;
      this.tone("sine", 70, 45, 0.12, 0.5);
      this.tone("sine", 65, 40, 0.1, 0.35, 0.18);
    }
  }

  /** The big calls: rising for good news, falling for bad, a tick for the clock. */
  announce(said: readonly Announcement[]) {
    if (!this.ctx || this.ctx.state !== "running") return;
    for (const kind of said) {
      const notes: Record<Announcement, number[]> = {
        lead: [523, 659, 784],
        tied: [523, 587],
        lostLead: [622, 523, 415],
        fragsLeft: [784, 988, 1175, 1568],
        rivalFragsLeft: [494, 415, 349],
        minute: [880, 880],
        tenSeconds: [988, 740],
        wave: [196, 196, 262],
        waveCleared: [523, 659, 784, 1047],
      };
      notes[kind].forEach((f, i) => this.tone("triangle", f, f, 0.16, 0.22, i * 0.11));
    }
  }

  /** A pickup, by kind: health warm and rising, armor a metal clank, ammo a click-clack, a weapon a heavy rack. */
  private pickup(kind: string) {
    const dest = this.out(1, 0);
    switch (kind) {
      case "health":
        this.tone("sine", 440, 880, 0.18, 0.3);
        this.tone("sine", 660, 1320, 0.14, 0.18, 0.06);
        break;
      case "armor":
        this.tone("square", 220, 210, 0.08, 0.12);
        this.noiseBurst(dest, "bandpass", 3200, 2400, 0.12, 0.6, 6);
        this.tone("triangle", 1250, 1200, 0.25, 0.12, 0.03);
        break;
      case "ammo":
        this.noiseBurst(dest, "highpass", 3000, 2500, 0.03, 0.6);
        this.noiseBurst(dest, "highpass", 2400, 2000, 0.04, 0.6, 0.8, 0.09);
        break;
      default: // a weapon
        this.noiseBurst(dest, "bandpass", 1400, 700, 0.08, 0.8, 2);
        this.noiseBurst(dest, "bandpass", 900, 500, 0.1, 0.9, 2, 0.14);
        this.tone("square", 110, 90, 0.08, 0.15, 0.14);
    }
  }

  /** A footstep: a short soft thud. */
  private step(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const dest = this.out(gain * (0.8 + Math.random() * 0.3), pan);
    this.noiseBurst(dest, "lowpass", 700 + Math.random() * 200, 200, 0.07, 0.55, 0.7);
  }

  /** Landing from a fall: a heavier thud, bigger for a bigger drop. */
  private land(gain: number, pan: number, size: number) {
    if (gain <= 0.01) return;
    const dest = this.out(gain, pan);
    this.noiseBurst(dest, "lowpass", 600, 120, 0.14, 0.5 + size * 0.6, 0.7);
    this.drop(dest, 110, 45, 0.12, 0.4 + size * 0.5);
  }

  /** Armor taking a hit: a bright metal ping over the hurt sound. */
  private armorHit() {
    this.tone("triangle", 1900, 1700, 0.12, 0.16);
    this.noiseBurst(this.out(1, 0), "bandpass", 4200, 3000, 0.06, 0.4, 5);
  }

  /** [gain, pan] for a sound at pos: quieter with distance, panned by direction. */
  private place(pos: Vec3, ear: Vec3, yaw: number): [number, number] {
    const dx = pos.x - ear.x;
    const dy = pos.y - ear.y;
    const dist = Math.hypot(dx, dy, pos.z - ear.z);
    const gain = Math.max(0, 1 - dist / HEARING_DISTANCE) ** 2;
    // Right vector for yaw is (sin yaw, -cos yaw).
    const pan = dist > 1 ? (dx * Math.sin(yaw) - dy * Math.cos(yaw)) / (Math.hypot(dx, dy) || 1) : 0;
    return [gain, Math.max(-1, Math.min(1, pan * 0.8))];
  }

  private out(gain: number, pan: number): AudioNode {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.value = gain;
    if (pan !== 0 && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      g.connect(p).connect(this.master);
    } else {
      g.connect(this.master);
    }
    return g;
  }

  private shot(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const pitch = 0.94 + Math.random() * 0.12; // slight variety so rapid fire doesn't drone
    const dest = this.out(gain, pan);

    const crack = ctx.createBufferSource();
    crack.buffer = this.noise;
    crack.playbackRate.value = pitch;
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.setValueAtTime(2600 * pitch, t);
    band.frequency.exponentialRampToValueAtTime(700, t + 0.08);
    band.Q.value = 0.9;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.9, t);
    cg.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    crack.connect(band).connect(cg).connect(dest);
    crack.start(t, Math.random() * 0.3, 0.1);

    const thump = ctx.createOscillator();
    thump.type = "sine";
    thump.frequency.setValueAtTime(170 * pitch, t);
    thump.frequency.exponentialRampToValueAtTime(45, t + 0.09);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.8, t);
    tg.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    thump.connect(tg).connect(dest);
    thump.start(t);
    thump.stop(t + 0.11);
  }

  /** Noise through a filter with a falling cutoff, for the bangs and whooshes below. */
  private noiseBurst(dest: AudioNode, type: BiquadFilterType, from: number, to: number, seconds: number, gain: number, q = 0.8, delay = 0) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + seconds);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + seconds);
    src.connect(f).connect(g).connect(dest);
    src.start(t, Math.random() * 0.2, Math.min(1.2, seconds + 0.02));
  }

  /** Noise through a fixed filter, its loudness following [seconds, gain] points. */
  private swell(dest: AudioNode, type: BiquadFilterType, freq: number, q: number, shape: readonly (readonly [number, number])[], delay = 0) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(shape[0][1], t);
    for (const [at, gain] of shape.slice(1)) g.gain.linearRampToValueAtTime(gain, t + at);
    src.connect(f).connect(g).connect(dest);
    src.start(t, Math.random() * 0.2, Math.min(1.2, shape[shape.length - 1][0]));
  }

  /** A sine that drops in pitch: the body of a shot or a blast. */
  private drop(dest: AudioNode, from: number, to: number, seconds: number, gain: number, type: OscillatorType = "sine") {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, to), t + seconds);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + seconds);
    osc.connect(g).connect(dest);
    osc.start(t);
    osc.stop(t + seconds + 0.02);
  }

  /** Fists: a quick whoosh. */
  private swing(gain: number, pan: number) {
    if (gain <= 0.01) return;
    this.noiseBurst(this.out(gain, pan), "bandpass", 500, 1800, 0.12, 0.5, 1.4);
  }

  /** A punch landing. */
  private thud(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const dest = this.out(gain, pan);
    this.drop(dest, 140, 50, 0.12, 0.9);
    this.noiseBurst(dest, "lowpass", 900, 200, 0.08, 0.6);
  }

  /**
   * Shotgun: a short deep kick, then a wall of noise that holds for a quarter of
   * a second and takes a full second to die away. Mostly mid-range: that is what
   * makes it a blast and not a bass note. Overdriven, so it is dense without clipping.
   */
  private boom(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const ctx = this.ctx!;
    const drive = ctx.createWaveShaper();
    drive.curve = OVERDRIVE;
    drive.oversample = "2x";
    drive.connect(this.out(gain * 1.5, pan));
    const pitch = 0.93 + Math.random() * 0.14;
    this.drop(drive, 95 * pitch, 36, 0.2, 1.2);
    // The blast in three layers (low, middle, hiss), each with its own shape; the shelf from 0.3 to 0.65 s is the echo.
    this.swell(drive, "bandpass", 170 * pitch, 0.6, [[0, 1.2], [0.05, 2.2], [0.25, 2.4], [0.31, 1.4], [0.5, 1.1], [0.64, 0.95], [0.74, 0.45], [0.84, 0.18], [1.02, 0]]);
    this.swell(drive, "bandpass", 480 * pitch, 0.6, [[0, 1], [0.05, 1.2], [0.16, 0.75], [0.4, 0.45], [0.62, 0.38], [0.74, 0.18], [0.84, 0.07], [1.02, 0]]);
    this.swell(drive, "bandpass", 2600 * pitch, 0.5, [[0, 0.1], [0.1, 0.2], [0.34, 0.17], [0.5, 0.08], [0.65, 0.03], [0.9, 0]]);
  }

  /** Working the pump: pulled back, then pushed forward, each a rattling slide into a clack; forward locks up harder. */
  private pump(gain: number, pan: number, player: PlayerId, weapon: WeaponId) {
    if (gain <= 0.01) return;
    const seconds = weaponById(weapon).loadTicks * TICK_DT;
    const back = PUMP_BACK * seconds;
    const forward = PUMP_FORWARD * seconds;
    const dest = this.ctx!.createGain();
    dest.connect(this.out(gain * 2.1, pan));
    this.pumps.set(player, dest);
    const slide = (clack: number, seconds: number, pitch: number) => {
      const t = clack - seconds;
      const rattle = [0, 0.2, 0.35, 0.55, 0.7, 0.9, 1].map((k, i) => [seconds * k, (i % 2 ? 0.75 : 0.35) * k + 0.05] as const);
      this.swell(dest, "bandpass", 2300 * pitch, 0.7, rattle, t);
    };
    const clack = (at: number, pitch: number, loud: number) => {
      this.noiseBurst(dest, "bandpass", 2600 * pitch, 1500 * pitch, 0.09, 1.2 * loud, 0.8, at);
      this.noiseBurst(dest, "bandpass", 520 * pitch, 380 * pitch, 0.08, 1.3 * loud, 1.5, at);
      this.noiseBurst(dest, "bandpass", 3900 * pitch, 3700 * pitch, 0.14, 0.8 * loud, 14, at + 0.005);
    };
    slide(back, 0.09, 0.9);
    clack(back, 0.9, 0.85);
    slide(forward, 0.16, 1.05);
    clack(forward, 1.12, 0.8);
    clack(forward + 0.045, 0.95, 1);
  }

  /** Stops a player's pump sound: they put the gun away, or died. */
  private stopPump(player: PlayerId) {
    this.pumps.get(player)?.gain.setTargetAtTime(0, this.ctx!.currentTime, 0.01);
    this.pumps.delete(player);
  }

  /** Rocket launcher: a hollow thunk and a rushing whoosh. */
  private launch(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const dest = this.out(gain, pan);
    this.drop(dest, 90, 45, 0.18, 0.9);
    this.noiseBurst(dest, "bandpass", 300, 1400, 0.45, 0.7, 1.2);
  }

  /** Where each monster is, for its sounds (set each frame by movement()). */
  private monsterSpots = new Map<number, { pos: Vec3; kind: string }>();
  private groanTime = 0;
  private monsterAt(id: number): { pos: Vec3; kind: string } | undefined {
    return this.monsterSpots.get(id);
  }

  /** A monster winding up a swipe: a rough snarl (higher and sharper from a runner). */
  private snarl(gain: number, pan: number, pitch = 1) {
    if (gain <= 0.01) return;
    const dest = this.out(gain, pan);
    this.drop(dest, 150 * pitch, 90 * pitch, 0.35 / pitch, 0.5, "sawtooth");
    this.noiseBurst(dest, "bandpass", 600 * pitch, 300 * pitch, 0.3 / pitch, 0.4, 3);
  }

  /** A spitter drawing up and spitting: a wet gurgle and a hork. */
  private hork(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const dest = this.out(gain, pan);
    this.noiseBurst(dest, "bandpass", 300, 900, 0.45, 0.5, 4);
    this.drop(dest, 260, 120, 0.25, 0.4, "sawtooth");
  }

  /** A brute about to charge: a deep, rising roar. */
  private roar(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const dest = this.out(gain, pan);
    this.drop(dest, 70, 110, 0.7, 0.7, "sawtooth");
    this.noiseBurst(dest, "bandpass", 250, 500, 0.7, 0.5, 2);
  }

  /** A brute charging into a wall: a heavy slam. */
  private slam(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const dest = this.out(gain, pan);
    this.drop(dest, 90, 30, 0.35, 1);
    this.noiseBurst(dest, "lowpass", 1500, 100, 0.3, 0.9);
  }

  /** Spit landing: a wet slap. */
  private splat(gain: number, pan: number) {
    if (gain <= 0.01) return;
    this.noiseBurst(this.out(gain, pan), "lowpass", 1800, 300, 0.12, 0.7, 1.2);
  }

  /** A monster groaning, now and then: low, wavering. */
  private groan(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const dest = this.out(gain * 0.6, pan);
    const f = 70 + Math.random() * 40;
    this.drop(dest, f * 1.3, f, 0.8, 0.45, "sawtooth");
    this.noiseBurst(dest, "bandpass", 400, 250, 0.7, 0.25, 4);
  }

  /** Laser: a buzzing hum, at most a few times a second however fast it fires. */
  private lastBuzz = 0;
  private buzz(gain: number, pan: number) {
    const ctx = this.ctx!;
    if (gain <= 0.01 || ctx.currentTime - this.lastBuzz < 0.1) return;
    this.lastBuzz = ctx.currentTime;
    this.drop(this.out(gain * 0.5, pan), 220, 210, 0.11, 0.3, "sawtooth");
  }

  /** Ricochet: a spinning whirr. */
  private whirr(gain: number, pan: number) {
    if (gain <= 0.01) return;
    this.drop(this.out(gain, pan), 1400, 700, 0.25, 0.25, "triangle");
  }

  /** Grenade launcher: a hollow pop. */
  private thunk(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const dest = this.out(gain, pan);
    this.drop(dest, 160, 60, 0.14, 0.9);
    this.noiseBurst(dest, "bandpass", 900, 300, 0.12, 0.6, 1.5);
  }

  /** A grenade bouncing: a short metal clink. */
  private clink(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const dest = this.out(gain * 0.7, pan);
    this.drop(dest, 1700 + Math.random() * 300, 1200, 0.07, 0.35, "triangle");
    this.noiseBurst(dest, "highpass", 3000, 2000, 0.03, 0.3);
  }

  /** Railgun: a bright electric crack with a ringing tail. */
  private zap(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const dest = this.out(gain, pan);
    this.noiseBurst(dest, "highpass", 5000, 1500, 0.12, 0.6);
    this.drop(dest, 2400, 260, 0.45, 0.35, "sawtooth");
    this.drop(dest, 1200, 600, 0.6, 0.25);
  }

  /** An explosion: a long low roar. */
  private blast(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const dest = this.out(gain, pan);
    this.noiseBurst(dest, "lowpass", 2400, 90, 0.7, 1.3, 0.7);
    this.drop(dest, 90, 28, 0.6, 1.1);
  }

  private impact(gain: number, pan: number) {
    if (gain <= 0.01) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 2500 + Math.random() * 1500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.35, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.04);
    src.connect(hp).connect(g).connect(this.out(gain, pan));
    src.start(t, Math.random() * 0.4, 0.05);
  }

  private hurt() {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    this.tone("square", 140, 70, 0.12, 0.22);
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 600;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    src.connect(lp).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.3, 0.13);
  }

  private tone(type: OscillatorType, from: number, to: number, seconds: number, gain: number, delay = 0) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, to), t + seconds);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + seconds);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + seconds + 0.02);
  }
}
