/**
 * Turns keyboard, mouse and gamepad state into PlayerCommands for the local
 * player. The client owns the view angles; the sim just receives them.
 */
import { emptyCommand, type PlayerCommand } from "../sim/command";
import { WEAPON_COUNT } from "../sim/weapons";
import type { AssistResult } from "./aimAssist";

const MOUSE_SENSITIVITY = 0.0022; // radians per pixel
const PAD_DEADZONE = 0.15;
const PAD_YAW_RATE = 4.0; // radians per second at full stick
const PAD_PITCH_RATE = 2.6;
/**
 * Stick response: speed rises with the stick's push to this power, so small pushes
 * give fine aim. Held right at the edge for a moment, turning speeds up (to TURN_BOOST
 * times) so you can still spin round quickly.
 */
const PAD_CURVE = 2.2;
const BOOST_EDGE = 0.93;
const BOOST_DELAY = 0.2;
const BOOST_RAMP = 0.35;
const TURN_BOOST = 1.8;
const PITCH_LIMIT = (89 * Math.PI) / 180;
/** Wheel travel for one weapon step (a notch on a mouse is about 100; trackpads send many small ones). */
const WHEEL_STEP = 60;
/** After this long without wheel movement, a part-way scroll is forgotten. */
const WHEEL_IDLE_MS = 250;

// Standard Gamepad mapping indices.
const PAD_A = 0;
const PAD_B = 1;
const PAD_X = 2;
const PAD_Y = 3;
const PAD_LB = 4;
const PAD_RB = 5;
const PAD_VIEW = 8;
const PAD_UP = 12;
const PAD_DOWN = 13;
const PAD_LEFT = 14;
const PAD_RIGHT = 15;
const PAD_LT = 6;
const PAD_RT = 7;
const PAD_MENU = 9;
const PAD_L3 = 10;
const PAD_R3 = 11;

/** Stick turn speed (0..1 of the base rate, before any edge boost) for a push of `v` (-1..1) past the deadzone. */
export const stickResponse = (v: number) => Math.sign(v) * Math.abs(v) ** PAD_CURVE;

/** Radial deadzone, rescaled so the live range still starts at 0. */
function deadzone(x: number, y: number): [number, number] {
  const mag = Math.hypot(x, y);
  if (mag < PAD_DEADZONE) return [0, 0];
  const scaled = Math.min(1, (mag - PAD_DEADZONE) / (1 - PAD_DEADZONE));
  return [(x / mag) * scaled, (y / mag) * scaled];
}

export class LocalInput {
  yaw = 0;
  pitch = 0;
  /** Flight-stick style: pulling back (mouse or stick down) looks up. */
  invertLook = false;
  /** Player's multiplier on the base mouse look speed. */
  mouseSensitivity = 1;
  /** Called when the player first engages (click or gamepad button), to hide the menu. */
  onActivate: () => void = () => {};
  /** Called when the mouse is released or the gamepad Menu button pauses. */
  onDeactivate: () => void = () => {};
  /** Gamepad Y while the menu is open. */
  onToggleInvertLook: () => void = () => {};
  /** Gamepad X while the menu is open. */
  onCycleDifficulty: () => void = () => {};
  /** Gamepad LB (-1) / RB (+1) while the menu is open. */
  onChangeBots: (delta: number) => void = () => {};
  /** Gamepad D-pad left (-1) / right (+1) while the menu is open. */
  onChangeMap: (delta: number) => void = () => {};
  /** Gamepad D-pad up while the menu is open: join or leave the network game. */
  onToggleNetwork: () => void = () => {};
  /** Gamepad D-pad down while the menu is open: next graphics setting. */
  onCycleGraphics: () => void = () => {};
  onCycleCharacter: () => void = () => {};
  /** Gamepad B while the menu is open: next match rules. */
  onCycleMatch: () => void = () => {};
  /** Gamepad LT (-1) / RT (+1) while the menu is open: controller look speed. */
  onChangeStickSpeed: (delta: number) => void = () => {};
  /** Gamepad R3 / L3 while the menu is open: aim assist / rumble on or off. */
  onToggleAimAssist: () => void = () => {};
  onToggleRumble: () => void = () => {};
  /** Player's multiplier on the controller's look speed. */
  stickSensitivity = 1;
  /** Controller aim assist, given how active the player is (0..1) and the frame time; null for none. */
  aimAssist: ((active: number, dt: number) => AssistResult) | null = null;
  /** Rumble on the controller (when it can). */
  rumbleOn = true;
  /** Look speed multiplier (zoomed in: slower, so aim feels the same on screen). */
  lookScale = 1;
  private padIndex = -1;
  /** Seconds the look stick has been held at the edge (for the turn boost). */
  private edgeTime = 0;

  private keys = new Set<string>();
  /**
   * Portal presses (right click, E) since the sim last read a command. Counted as presses,
   * not held state: Chrome on a Mac can skip the mouseup after a right click, which left the
   * button "held" forever and blocked every later shot.
   */
  private portalPresses = 0;
  /** L, or X on a controller, pressed since the sim last read a command: load the gun. */
  private loadPressed = false;
  /** A weapon change asked for since the sim last read a command: a slot (1 = fists), or a step up/down the slots. */
  private weaponRequest: { slot: number } | { cycle: number } | null = null;
  private wheel = 0;
  private wheelAt = 0;
  private mouseButtons = 0;
  private pad = { forward: 0, right: 0, jump: false, sprint: false, fire: false, portal: false };
  /** Left stick click toggles sprint on; it ends when you stop pushing forward. */
  private padSprint = false;
  /** Right stick click toggles zoom; it ends when zoom drops (hit, switch, sprint) or on another click. */
  private padZoom = false;
  /** Zoom dropped while the button was still held: wait for it to be let go. */
  private zoomBlocked = false;
  private padScores = false;
  private padPrev: boolean[] = [];
  /** For the debug HUD: what the browser reports, or null if no pad is visible yet. */
  padStatus: string | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    // Edge on Xbox otherwise turns the controller into a mouse cursor.
    const nav = navigator as Navigator & { gamepadInputEmulation?: string };
    if ("gamepadInputEmulation" in nav) nav.gamepadInputEmulation = "gamepad";

    window.addEventListener("keydown", (e) => {
      // Typing in the menu's name box isn't playing.
      if (e.target instanceof HTMLInputElement && e.target.type === "text") return;
      this.keys.add(e.code);
      if (e.code === "Tab") e.preventDefault(); // held for the scoreboard, not moving focus
      if (e.code === "KeyE" && !e.repeat) this.portalPresses++;
      if (e.code === "KeyL" && !e.repeat) this.loadPressed = true;
      // Number keys pick a weapon by slot: 1-9 (0 would pick a tenth, if there were one).
      const digit = /^Digit([0-9])$/.exec(e.code);
      const slot = digit ? Number(digit[1]) || 10 : 0;
      if (slot && !e.repeat && slot <= WEAPON_COUNT) this.weaponRequest = { slot };
      if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    window.addEventListener("blur", () => {
      this.keys.clear();
      this.mouseButtons = 0;
      this.portalPresses = 0;
      this.loadPressed = false;
      this.weaponRequest = null;
    });

    canvas.addEventListener("click", () => {
      if (document.pointerLockElement !== canvas) canvas.requestPointerLock?.();
    });
    document.addEventListener("pointerlockchange", () => {
      if (document.pointerLockElement === canvas) this.onActivate();
      else this.onDeactivate();
    });
    document.addEventListener("mousemove", (e) => {
      if (document.pointerLockElement !== canvas) return;
      const k = MOUSE_SENSITIVITY * this.mouseSensitivity * this.lookScale;
      this.addLook(-e.movementX * k, -e.movementY * k);
    });
    document.addEventListener("mousedown", (e) => {
      if (document.pointerLockElement !== canvas) return;
      this.mouseButtons = e.buttons;
      if (e.button === 2) this.portalPresses++;
      if (e.button === 1) e.preventDefault(); // middle button zooms, no autoscroll
    });
    document.addEventListener("mouseup", (e) => (this.mouseButtons = e.buttons));
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    // Mouse wheel: down for the next weapon, up for the one before.
    document.addEventListener(
      "wheel",
      (e) => {
        if (document.pointerLockElement !== canvas) return;
        e.preventDefault();
        const now = performance.now();
        if (now - this.wheelAt > WHEEL_IDLE_MS) this.wheel = 0;
        this.wheelAt = now;
        this.wheel += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
        if (Math.abs(this.wheel) >= WHEEL_STEP) {
          this.weaponRequest = { cycle: Math.sign(this.wheel) };
          this.wheel = 0;
        }
      },
      { passive: false },
    );
  }

  /** Tab or the controller's View button held: show the scoreboard. */
  get scoresHeld(): boolean {
    return this.keys.has("Tab") || this.padScores;
  }

  /** Zoom asked for: middle mouse button or Z held, or toggled on with the right stick click. */
  get zoomWanted(): boolean {
    const held = (this.mouseButtons & 4) !== 0 || this.keys.has("KeyZ");
    if (!held) this.zoomBlocked = false;
    return (held && !this.zoomBlocked) || this.padZoom;
  }

  /** Zoom dropped (hit, weapon switch, sprint, death): it takes a fresh press to zoom again. */
  dropZoom() {
    this.padZoom = false;
    this.zoomBlocked = true;
  }

  get pointerLocked() {
    return document.pointerLockElement === this.canvas;
  }

  /**
   * Per rendered frame: poll the gamepad and apply stick look at a rate.
   * While the menu is open, sticks are ignored and buttons drive the menu.
   */
  update(dt: number, menuOpen: boolean) {
    const pads = navigator.getGamepads?.() ?? [];
    const pad = pads.find((p) => p && p.connected) ?? null;
    this.padIndex = pad ? pad.index : -1;
    if (!pad) {
      this.pad = { forward: 0, right: 0, jump: false, sprint: false, fire: false, portal: false };
      this.padSprint = false;
      this.padZoom = false;
      this.padPrev = [];
      this.padStatus = null;
      return;
    }
    // Ids are long ("Xbox Wireless Controller (STANDARD GAMEPAD Vendor: ...)"); keep the name.
    const name = pad.id.replace(/\s*\(.*$/, "").slice(0, 40) || "gamepad";
    this.padStatus = pad.mapping === "standard" ? name : `${name} (non-standard layout, buttons may be wrong)`;
    const pressed = (i: number) => !!pad.buttons[i]?.pressed;
    const justPressed = (i: number) => pressed(i) && !this.padPrev[i];
    // Menu buttons change settings; any other button starts play.
    const menuButtons = [PAD_B, PAD_X, PAD_Y, PAD_LB, PAD_RB, PAD_LEFT, PAD_RIGHT, PAD_UP, PAD_DOWN, PAD_VIEW, PAD_LT, PAD_RT, PAD_L3, PAD_R3];
    const otherJustPressed = () => pad.buttons.some((_, i) => !menuButtons.includes(i) && justPressed(i));
    if (menuOpen) {
      if (justPressed(PAD_Y)) this.onToggleInvertLook();
      else if (justPressed(PAD_X)) this.onCycleDifficulty();
      else if (justPressed(PAD_LB)) this.onChangeBots(-1);
      else if (justPressed(PAD_RB)) this.onChangeBots(1);
      else if (justPressed(PAD_LEFT)) this.onChangeMap(-1);
      else if (justPressed(PAD_RIGHT)) this.onChangeMap(1);
      else if (justPressed(PAD_UP)) this.onToggleNetwork();
      else if (justPressed(PAD_DOWN)) this.onCycleGraphics();
      else if (justPressed(PAD_B)) this.onCycleMatch();
      else if (justPressed(PAD_LT)) this.onChangeStickSpeed(-1);
      else if (justPressed(PAD_RT)) this.onChangeStickSpeed(1);
      else if (justPressed(PAD_R3)) this.onToggleAimAssist();
      else if (justPressed(PAD_L3)) this.onToggleRumble();
      else if (justPressed(PAD_VIEW)) this.onCycleCharacter();
      else if (otherJustPressed()) this.onActivate();
    } else if (justPressed(PAD_MENU)) {
      this.onDeactivate();
    } else if (justPressed(PAD_LB)) {
      this.weaponRequest = { cycle: -1 };
    } else if (justPressed(PAD_RB)) {
      this.weaponRequest = { cycle: 1 };
    }
    if (!menuOpen && justPressed(PAD_X)) this.loadPressed = true;
    if (!menuOpen && justPressed(PAD_L3)) this.padSprint = !this.padSprint;
    if (!menuOpen && justPressed(PAD_R3)) this.padZoom = !this.padZoom;
    this.padPrev = pad.buttons.map((b) => b.pressed);
    if (menuOpen) dt = 0;

    const [mx, my] = deadzone(pad.axes[0] ?? 0, pad.axes[1] ?? 0);
    const [lx, ly] = deadzone(pad.axes[2] ?? 0, pad.axes[3] ?? 0);
    // Fine aim near the centre; held at the edge, turning speeds up after a moment.
    const push = Math.hypot(lx, ly);
    this.edgeTime = push >= BOOST_EDGE && dt > 0 ? this.edgeTime + dt : 0;
    const boost = 1 + (TURN_BOOST - 1) * Math.max(0, Math.min(1, (this.edgeTime - BOOST_DELAY) / BOOST_RAMP));
    // Aim assist (controller only): slower on a target, and a gentle pull while you're moving or aiming.
    const assist = dt > 0 && this.aimAssist ? this.aimAssist(Math.max(push, Math.hypot(mx, my)), dt) : null;
    const k = this.stickSensitivity * (assist?.scale ?? 1) * this.lookScale;
    this.addLook(-stickResponse(lx) * PAD_YAW_RATE * boost * k * dt, -stickResponse(ly) * PAD_PITCH_RATE * k * dt);
    if (assist) this.addAssist(assist.yaw * this.lookScale, assist.pitch * this.lookScale);
    this.padScores = pressed(PAD_VIEW);
    if (-my < 0.2) this.padSprint = false;
    this.pad = {
      forward: -my,
      right: mx,
      jump: pressed(PAD_A),
      sprint: this.padSprint,
      fire: pressed(PAD_RT),
      portal: pressed(PAD_LT),
    };
  }

  command(): PlayerCommand {
    const k = (...codes: string[]) => (codes.some((c) => this.keys.has(c)) ? 1 : 0);
    const clamp = (v: number) => Math.max(-1, Math.min(1, v));
    return {
      ...emptyCommand(),
      forward: clamp(k("KeyW", "ArrowUp") - k("KeyS", "ArrowDown") + this.pad.forward),
      right: clamp(k("KeyD", "ArrowRight") - k("KeyA", "ArrowLeft") + this.pad.right),
      yaw: this.yaw,
      pitch: this.pitch,
      jump: k("Space") === 1 || this.pad.jump,
      sprint: k("ShiftLeft", "ShiftRight") === 1 || this.pad.sprint,
      // F as well as the left button: easier on a trackpad.
      fire: (this.mouseButtons & 1) !== 0 || k("KeyF") === 1 || this.pad.fire,
      // E as well as right click: two-finger clicks are awkward on a trackpad mid-fight.
      portal: this.takePortalPress() || this.pad.portal,
      load: this.takeLoadPress(),
    };
  }

  /** The weapon change asked for since the last call (number key, wheel, LB/RB), or null. */
  takeWeaponRequest(): { slot: number } | { cycle: number } | null {
    const r = this.weaponRequest;
    this.weaponRequest = null;
    return r;
  }

  /** True for one command per press, so the sim sees a press then a release. */
  private takePortalPress(): boolean {
    if (this.portalPresses === 0) return false;
    this.portalPresses = 0;
    return true;
  }

  private takeLoadPress(): boolean {
    const pressed = this.loadPressed;
    this.loadPressed = false;
    return pressed;
  }

  /** A rumble on the controller, if it has one: `strong` the low motor, `weak` the high one (0..1). */
  rumble(strong: number, weak: number, ms: number) {
    if (!this.rumbleOn || this.padIndex < 0) return;
    const pad = navigator.getGamepads?.()[this.padIndex] as (Gamepad & { vibrationActuator?: { playEffect?: (t: string, p: object) => Promise<unknown> } }) | null;
    void pad?.vibrationActuator?.playEffect?.("dual-rumble", { startDelay: 0, duration: ms, strongMagnitude: strong, weakMagnitude: weak })?.catch(() => {});
  }

  /** Aim assist's nudge: in view terms already (not inverted by the look setting). */
  private addAssist(dYaw: number, dPitch: number) {
    this.yaw = (this.yaw + dYaw) % (Math.PI * 2);
    this.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, this.pitch + dPitch));
  }

  /** dPitch is the uninverted delta (mouse/stick up = look up). */
  private addLook(dYaw: number, dPitch: number) {
    if (this.invertLook) dPitch = -dPitch;
    this.yaw = (this.yaw + dYaw) % (Math.PI * 2);
    this.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, this.pitch + dPitch));
  }
}
