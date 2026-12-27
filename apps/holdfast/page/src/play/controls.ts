// Look limits and held keys for play mode, apart from the page so they can be tested.
import { TICK } from "../sim/numbers.ts";
import { PITCH_STEP } from "../sim/input.ts";
import type { Stance } from "../sim/types.ts";
import type { Seen } from "../net/client.ts";
import { actionsOn, bindHeld, bindIs, keysOf, type Aim } from "../core/settings.ts";
import type { SightWheelMode } from "./armouryReticle.ts";

/** How far the view may look up and down, radians. */
export const LOOK_LIMIT = 1.5;

/** A mouse move of `by` radians: never taken farther outside the limits, always allowed back toward them. */
export function aim(pitch: number, by: number): number {
  return Math.max(Math.min(pitch, -LOOK_LIMIT), Math.min(Math.max(pitch, LOOK_LIMIT), pitch + by));
}

/** Recent ticks' recoil turns, so the view is drawn as the aim less the turn still to come at the drawn moment: a tick's
 *  turn is spread over the moment from the tick before it to its own, as the body's position is, so the view is as
 *  continuous as the drawn moment is. Mouse moves, already in the aim, show at once. */
export class TurnLog {
  private ticks: { tick: number; yaw: number; pitch: number }[] = [];
  add(tick: number, yaw: number, pitch: number): void {
    this.ticks = this.ticks.filter((t) => t.tick !== tick && t.tick > tick - 8);
    if (yaw || pitch) this.ticks.push({ tick, yaw, pitch });
  }
  clear(): void {
    this.ticks = [];
  }
  /** The turn still to come at moment `m` (in ticks), as [yaw, pitch]. */
  owed(m: number): [number, number] {
    let yaw = 0,
      pitch = 0;
    for (const t of this.ticks) {
      const f = Math.min(1, Math.max(0, t.tick - m));
      yaw += t.yaw * f;
      pitch += t.pitch * f;
    }
    return [yaw, pitch];
  }
}

/** The pitch the rules store for a tick (look in rules player.rs) is the one shot along, and the view shows it. The request
 *  the mouse moves follows it, keeping the mouse
 *  moves and recoil added since the tick was sampled: several ticks can be sampled before the first is read back. */
export class RuledPitch {
  /** How far the rules' holds have moved the request. */
  private moved = 0;
  private drawnAt = -Infinity;
  private readonly at = new Float64Array(RULED_KEPT).fill(-1);
  private readonly sentAt = new Float64Array(RULED_KEPT);
  private readonly movedAt = new Float64Array(RULED_KEPT);
  private readonly glide = new TurnLog();
  /** As tick `tick`'s input is made: the pitch it sends. */
  sent(tick: number, pitch: number): void {
    const i = tick % RULED_KEPT;
    this.at[i] = tick;
    this.sentAt[i] = pitch;
    this.movedAt[i] = this.moved;
  }
  /** The view was set outright (a new life, a placing): ticks sent before it, and the glide owed, no longer move it. */
  reset(): void {
    this.at.fill(-1);
    this.moved = 0;
    this.drawnAt = -Infinity;
    this.glide.clear();
  }
  /** The request moved by what the rules held tick `tick` off the pitch it sent (not what they only rounded for the
   *  wire), less what the request was moved by since that tick was sampled. */
  private follow(request: number, tick: number, stored: number): number {
    const i = tick % RULED_KEPT;
    if (this.at[i] !== tick) return request;
    const off = stored - this.sentAt[i],
      to = this.movedAt[i] + (Math.abs(off) > PITCH_STEP ? off : 0),
      by = to - this.moved;
    this.moved = to;
    return request + by;
  }
  /** After tick `tick`: the request follows what the rules stored. */
  tick(request: number, tick: number, stored: number): number {
    const next = this.follow(request, tick, stored);
    this.glide.add(tick, 0, next - request);
    return next;
  }
  /** The glide still to come at moment `m` (in ticks): the camera shows the request less it, so a glide is drawn
   *  smoothly between ticks. What is sent is the request. The moment never goes back: a clock moved back would show
   *  again, as owed, glide already drawn. */
  owed(m: number): number {
    this.drawnAt = Math.max(this.drawnAt, m);
    return this.glide.owed(this.drawnAt)[1];
  }
}
const RULED_KEPT = 128;

/** Lets go of every key a person held (the page lost focus or was hidden: their releases never come). Keys a script
 *  holds are kept: nobody is at them. The keys a life let go are forgotten too, as their release may never
 *  come either: one still held is held again by its repeats once the page has focus. */
export function letGo(
  keys: Set<string>,
  pressed: Set<string>,
  spent: Set<string>,
  scripted: ReadonlySet<string>,
): void {
  for (const k of [...keys]) if (!scripted.has(k)) keys.delete(k);
  for (const k of [...pressed]) if (!scripted.has(k)) pressed.delete(k);
  spent.clear();
}

const ALT = new Set(["AltLeft", "AltRight"]);
/** Whether a key event is kept from the browser: with an Alt key bound (walk), Alt and every chord with it, as the
 *  browser's own Alt shortcuts (Alt+D, Alt+E, Alt+digit) would take the focus mid-move. */
export function altKept(
  binds: Record<string, string>,
  e: { altKey: boolean; code: string; target?: EventTarget | null },
): boolean {
  return !typingIn(e.target) && (e.altKey || ALT.has(e.code)) && Object.values(binds).some((k) => ALT.has(k));
}

const CTRL = new Set(["ControlLeft", "ControlRight"]);
/** Whether a Ctrl key is bound to an action. */
export const ctrlBound = (binds: Record<string, string>): boolean => Object.values(binds).some((k) => CTRL.has(k));
/** Whether a Ctrl key is down: a wheel turn with it is no pinch (wheelGesture). */
export const ctrlHeld = (keys: ReadonlySet<string>): boolean => [...CTRL].some((k) => keys.has(k));
/** As altKept, for a bound Ctrl key: Ctrl+R would reload and Ctrl+F find mid-move. Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+Tab and
 *  Ctrl+F4 are the browser's alone unless the keys are locked (keyboardLock: full screen in Chromium). */
export function ctrlKept(
  binds: Record<string, string>,
  e: { ctrlKey?: boolean; code: string; target?: EventTarget | null },
): boolean {
  return !typingIn(e.target) && (!!e.ctrlKey || CTRL.has(e.code)) && ctrlBound(binds);
}

/** Whether a wheel turn is kept from the browser: in play with a Ctrl key bound, as Ctrl and the wheel zoom the whole
 *  page, and the zoom stays after Ctrl is let go. */
export const wheelKept = (
  ready: boolean,
  menuOpen: boolean,
  binds: Record<string, string>,
  e: { ctrlKey: boolean },
): boolean => ready && !menuOpen && e.ctrlKey && ctrlBound(binds);

/** Where play is for the sight controls; `reflex` when the player's own gun carries a red dot. */
export interface SightPlay {
  ready: boolean;
  menuOpen: boolean;
  aim: Aim;
  reflex: boolean;
}
const inPlay = (s: SightPlay) => s.ready && !s.menuOpen;
/** The mouse's side buttons, 3 and 4 (Mouse 4 and Mouse 5), on which the browser goes back or forward as they are let go. */
export const navButton = (button: number): boolean => button === 3 || button === 4;
/** Whether a press of mouse button `button` is kept from the browser: a side button while a bind holds it. */
export const navKept = (button: number, binds: Record<string, string>): boolean =>
  navButton(button) && Object.values(binds).includes(`Mouse${button}`);
/** Keeps the side buttons from the browser: both while `inPlay`, let go in the menu too if pressed in play, and a bound one always. */
export function keepNav(t: EventTarget, inPlay: () => boolean, binds: () => Record<string, string>): void {
  const fromPlay = new Set<number>();
  // Chromium and Firefox go back on a mouseup nobody cancelled.
  for (const type of ["mousedown", "mouseup"])
    t.addEventListener(
      type,
      (e) => {
        const { button } = e as MouseEvent,
          play = inPlay();
        if (!navButton(button)) return;
        if (play || navKept(button, binds()) || (type === "mouseup" && fromPlay.has(button))) e.preventDefault();
        if (type === "mousedown" && play) fromPlay.add(button);
        else fromPlay.delete(button);
      },
      { capture: true },
    );
}
/** What a wheel turn works through the binds: `taps`, the actions it taps; `brightness`, aimed through a red dot (`sight`),
 *  a turn that taps nothing sets the dot's brightness (sightWheel). */
export function wheelBinds(
  code: string,
  binds: Record<string, string>,
  sight: SightWheelMode = "none",
): { taps: boolean; brightness: boolean } {
  const taps = actionsOn(binds, code).length > 0;
  return { taps, brightness: !taps && sight === "reflex" };
}

type WheelTurn = Pick<WheelEvent, "deltaY" | "deltaX" | "deltaMode" | "timeStamp" | "ctrlKey" | "metaKey">;
/** One step a wheel gesture: 1 up, -1 down, 0 for the rest of a swipe, null for a turn that is none (sideways, a pinch, Cmd). */
export function wheelGesture() {
  let lastTime = -Infinity,
    lastDelta = 0,
    coasting = false;
  return (e: WheelTurn, physicalCtrlDown = false): -1 | 0 | 1 | null => {
    // A browser pinch can set ctrlKey without any real key being down.
    const vertical = Number.isFinite(e.deltaY) && e.deltaY !== 0 && Math.abs(e.deltaX) <= Math.abs(e.deltaY);
    const allowed = vertical && !e.metaKey && (!e.ctrlKey || physicalCtrlDown),
      direction = e.deltaY < 0 ? 1 : -1;
    if (!allowed || e.deltaMode !== 0) {
      lastTime = -Infinity;
      coasting = false;
      return allowed ? direction : null;
    }
    // A detent may be only a few pixels and steps at once; dense pixel events are one swipe, whose decaying tail steps nothing.
    const elapsed = e.timeStamp - lastTime;
    if (elapsed < 0 || elapsed >= 160 || lastDelta * e.deltaY < 0) coasting = false;
    else if (elapsed < 40) coasting = true;
    lastTime = e.timeStamp;
    lastDelta = e.deltaY;
    return coasting ? 0 : direction;
  };
}

/** The sight the wheel works, for sightWheel: a red dot looked through, else none. */
export const sightWheelMode = (s: SightPlay): SightWheelMode =>
  inPlay(s) && s.aim === "aim" && s.reflex ? "reflex" : "none";
/** The red dot's shape step a key asks for: 1 for the next, -1 for the one before, 0 off its binds or with no dot fitted. */
export const reticleKey = (code: string, binds: Record<string, string>, s: SightPlay): 1 | -1 | 0 =>
  !inPlay(s) || !s.reflex || !code
    ? 0
    : bindIs(binds, "reticleNext", code)
      ? 1
      : bindIs(binds, "reticlePrev", code)
        ? -1
        : 0;

/** Whether `t` takes typed text (an input, a text area, an editable element): AltGr, Option and Space there type. */
function typingIn(t: EventTarget | null | undefined): boolean {
  const e = t as { tagName?: string; isContentEditable?: boolean } | null | undefined;
  return !!e && (e.tagName === "INPUT" || e.tagName === "TEXTAREA" || e.isContentEditable === true);
}

/** Whether a key's press and every repeat of it are kept from the browser: Tab moves the page's focus, Space scrolls. Not
 *  while typing in a field. */
export const browserKept = (e: { code: string; target?: EventTarget | null }): boolean =>
  !typingIn(e.target) && /^(Tab|Space)$/.test(e.code);

/** Whether a key down is kept from the browser (altKept, ctrlKept, browserKept, and with the keys `locked` Ctrl+W, Ctrl+T
 *  and Ctrl+N, which the locked browser still acts on unless kept): only in play, ready with the menu closed, so the
 *  browser's own keys (F5, Alt+Left) work while the page loads and after a failed start. */
export const keptFromBrowser = (
  ready: boolean,
  menuOpen: boolean,
  binds: Record<string, string>,
  e: { altKey: boolean; ctrlKey?: boolean; code: string; target?: EventTarget | null },
  locked: boolean,
): boolean =>
  ready &&
  !menuOpen &&
  (altKept(binds, e) ||
    ctrlKept(binds, e) ||
    browserKept(e) ||
    (locked && !!e.ctrlKey && /^Key[WTN]$/.test(e.code) && !typingIn(e.target)));

const MODIFIERS = [
  ["shiftKey", ["ShiftLeft", "ShiftRight"]],
  ["altKey", [...ALT]],
  ["ctrlKey", ["ControlLeft", "ControlRight"]],
  ["metaKey", ["MetaLeft", "MetaRight"]],
] as const;
/** Bound modifier keys that an event's flags show down but that are not held join the held keys (not as presses) and
 *  are returned: a modifier held as the page regains focus is seen only so, as macOS never repeats one. Not the event's
 *  own key, and not one a life let go. */
export function heldModifiers(
  e: ModifierFlags,
  binds: Record<string, string>,
  keys: Set<string>,
  spent: ReadonlySet<string>,
): string[] {
  // AltGr sets both the Alt and Ctrl flags with neither key down.
  if (e.getModifierState?.("AltGraph")) return [];
  const bound = new Set(Object.values(binds)),
    back: string[] = [];
  for (const [flag, codes] of MODIFIERS)
    if (e[flag])
      for (const c of codes)
        if (bound.has(c) && c !== e.code && !keys.has(c) && !spent.has(c)) {
          keys.add(c);
          back.push(c);
        }
  return back;
}

interface ModifierFlags {
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  code?: string;
  getModifierState?: (key: string) => boolean;
}

/** Modifiers held again from an event's flags after a focus loss (heldModifiers). A flag does not say which side is
 *  down, so one held so is let go by a key up of either side, or by a trusted event with its flag off. */
export class FlagHeld {
  private due = false;
  private readonly held = new Set<string>();
  /** The page lost focus: the next trusted event while `focused` reads the flags. */
  lost(): void {
    this.due = true;
    this.held.clear();
  }
  /** `focused`: the page has focus and play has the keys. `back` joined `keys`, `gone` left them. */
  event(
    e: ModifierFlags & { type: string; repeat?: boolean; isTrusted: boolean },
    focused: boolean,
    binds: Record<string, string>,
    keys: Set<string>,
    spent: ReadonlySet<string>,
  ): { back: string[]; gone: string[] } {
    if (e.type === "keydown" && !e.repeat) this.held.delete(e.code ?? "");
    const gone: string[] = [];
    if (!e.isTrusted) return { back: [], gone };
    const up =
      e.type === "keyup"
        ? MODIFIERS.find(([, codes]) => (codes as readonly string[]).includes(e.code ?? ""))?.[0]
        : undefined;
    for (const [flag, codes] of MODIFIERS)
      for (const c of codes)
        if (this.held.has(c) && (!e[flag] || up === flag)) {
          this.held.delete(c);
          keys.delete(c);
          gone.push(c);
        }
    if (!this.due || !focused) return { back: [], gone };
    this.due = false;
    const back = heldModifiers(e, binds, keys, spent);
    for (const c of back) this.held.add(c);
    return { back, gone };
  }
}

/** A key going down joins the held keys. 'press' for a new press, which acts; an auto-repeat only holds its key again, as
 *  a key held while the page regained focus is seen only through its repeats, unless a life let it go (`spent`): 'back'
 *  when that brings it back, null otherwise. */
export function keyDown(
  keys: Set<string>,
  pressed: Set<string>,
  spent: Set<string>,
  code: string,
  repeat: boolean,
): "press" | "back" | null {
  if (repeat) {
    if (spent.has(code) || keys.has(code)) return null;
    keys.add(code);
    return "back";
  }
  spent.delete(code);
  keys.add(code);
  pressed.add(code);
  return "press";
}

/** Keys tapped (pressed and let go) since the last input are held for the next one, so a tap between two inputs still
 *  counts; returns them, to be let go once that input is made. */
export function holdTaps(keys: Set<string>, pressed: Set<string>): string[] {
  const tapped = [...pressed].filter((c) => !keys.has(c));
  for (const c of tapped) keys.add(c);
  pressed.clear();
  return tapped;
}

/** One input's move read with the taps since the last input held (holdTaps), and the stance a hold-stance tap asks for
 *  set; null without taps. `done` lets go of the taps once the input is made and says whether there were any. For an
 *  input the server will not take (`takes` false) the presses since the last read as not made, and wait for the next. */
export function tapMove<M extends { stance: Stance }>(
  keys: Set<string>,
  pressed: Set<string>,
  k: StanceKeys,
  read: () => M,
  takes = true,
): { move: M | null; done: () => boolean } {
  if (!takes) {
    const fresh = [...pressed].filter((c) => keys.delete(c));
    return {
      move: fresh.length ? read() : null,
      done: () => {
        for (const c of fresh) keys.add(c);
        return fresh.length > 0;
      },
    };
  }
  const tapped = holdTaps(keys, pressed);
  const move = tapped.length ? read() : null;
  if (move) move.stance = tappedStance(move.stance, tapped, k);
  return {
    move,
    done: () => {
      for (const c of tapped) keys.delete(c);
      return tapped.length > 0;
    },
  };
}

/** A press of fire: the aim it was made at, what was on screen then (client.ts Seen) and when, ms. */
export interface Press extends Seen {
  yaw: number;
  pitch: number;
  at: number;
}
/** Presses of fire that wait for an input at most: one more before they are sent joins the last. */
const PULLS_KEPT = 2;
/** What an input can carry: `takes` as tapMove's; `kept`: the rules hold the last input's press over to this one
 *  (playerSim.ts pressKept); `auto`: the gun fires for as long as fire is held; `busy`: it cannot fire yet (gunBusy). */
interface Pull {
  takes?: boolean;
  kept?: boolean;
  auto?: boolean;
  busy?: boolean;
}
/** Fire as the inputs carry it, one level a tick: each press goes with its own record, and fire let go and pressed again
 *  between two inputs is sent as let go, then as held. While the gun is busy a press waits until it is as far after the
 *  press before it as it was made: sooner, the gun would spend it on nothing. */
export class Trigger {
  /** Fire as the last input the server takes carried it. */
  private down = false;
  private pulls: Press[] = [];
  /** The press the last input carried, while the rules may still hold it over. */
  private sent: Press | null = null;
  /** When the press last sent was made (Infinity: none was, so the next waits for nothing), and the inputs since it was due. */
  private sentAt = Infinity;
  private since = 0;
  /** A press of a fire key; `held`: another already holds fire, so nothing was let go. */
  press(held: boolean, press: Press): void {
    if (!held && this.pulls.length < PULLS_KEPT) this.pulls.push(press);
  }
  clear(): void {
    this.pulls = [];
    this.sent = null;
    this.sentAt = Infinity;
  }
  /** The next input's fire, and the press it carries (null: the live aim). */
  next(
    held: boolean,
    { takes = true, kept = false, auto = false, busy = false }: Pull = {},
  ): { fire: boolean; press: Press | null } {
    const { sent } = this,
      first = this.pulls[0];
    this.sent = null;
    this.since++;
    if (!first && kept && held && sent) return { fire: true, press: (this.sent = sent) };
    if (!takes) return { fire: held && !first, press: null };
    if (first && !this.down) {
      const over = this.since - (first.at - this.sentAt) / 1000 / TICK;
      // An automatic held down again is a spray: it waits for nothing.
      if (over >= 0 || !busy || (auto && held)) {
        this.pulls.shift();
        this.sent = first;
        this.sentAt = first.at;
        // The part of a tick it waited for its input is kept, or quick presses would each fall further behind.
        this.since = over >= 0 && over < 1 ? over : 0;
      }
    }
    this.down = this.sent !== null || (held && !this.pulls.length);
    return { fire: this.down, press: this.sent };
  }
}

/** Drops the presses of fire that wait for an input, for a player put somewhere else: a tap waiting in `pressed` would
 *  still fire, at the live aim. A `fire` key held stays held. */
export function dropPress(trigger: Trigger, pressed: Set<string>, fire: readonly string[]): void {
  trigger.clear();
  for (const c of fire) pressed.delete(c);
}

/** The crouch keys, first and second (keysOf), and whether they are held or toggled (settings' controls). */
export interface StanceKeys {
  crouch: string[];
  toggleCrouch: boolean;
}
/** The stance keys of `binds` with the controls' toggle. */
export const stanceKeys = (binds: Record<string, string>, c: { toggleCrouch: boolean }): StanceKeys => ({
  crouch: keysOf(binds, "crouch"),
  toggleCrouch: c.toggleCrouch,
});
const anyIn = (codes: readonly string[], held: { has(c: string): boolean } | readonly string[]) =>
  codes.some((c) => ("has" in held ? held.has(c) : held.includes(c)));

/** The stance one input asks for from the stance held and the keys tapped (pressed and let go) since the last input: a
 *  hold-crouch tap between two inputs still asks for its stance in one. */
export const tappedStance = (stance: Stance, tapped: readonly string[], k: StanceKeys): Stance =>
  stance === "stand" && !k.toggleCrouch && anyIn(k.crouch, tapped) ? "crouch" : stance;

/** A held crouch whose key is not down stands: after the keys are let go (focus lost, a death), or when it is switched
 *  from toggle to hold in play. A toggled one is kept. */
export const heldStance = (stance: Stance, held: ReadonlySet<string>, k: StanceKeys): Stance =>
  stance === "crouch" && !k.toggleCrouch && !anyIn(k.crouch, held) ? "stand" : stance;

/** The stance asked on the tick the body starts to swim: a toggled crouch from land is dropped, so only a press made in the
 *  water, or a hold key held down, dives it. */
export const swamStance = (stance: Stance, k: StanceKeys): Stance =>
  stance === "crouch" && k.toggleCrouch ? "stand" : stance;

/** The stance once a stance key is held again without a new press (a repeat or a modifier's flag after the page regained
 *  focus): a hold key puts its stance back, so the keys and the stance agree. */
export const carriedStance = (stance: Stance, code: string, k: StanceKeys): Stance =>
  k.crouch.includes(code) && !k.toggleCrouch && stance === "stand" ? "crouch" : stance;

/** The stance asked when jump is let go in the water: a crouch key still held is asked again, so a tap to rise does not end
 *  a held dive. */
export const surfacedStance = (stance: Stance, held: ReadonlySet<string>, k: StanceKeys): Stance =>
  !k.toggleCrouch && anyIn(k.crouch, held) ? "crouch" : stance;

/** The stance a press of a key or a mouse button (`Mouse<n>`) asks for through the binds. */
export function boundPress(code: string, binds: Record<string, string>, stance: Stance, k: StanceKeys): Stance {
  if (bindIs(binds, "crouch", code)) stance = k.toggleCrouch && stance === "crouch" ? "stand" : "crouch";
  return bindIs(binds, "jump", code) ? "stand" : stance;
}

/** The stance once a key or a mouse button is let go (`held` without it): a held stance follows its key, and jump let go
 *  in the water (`swam`) asks again for a dive still held. */
export function boundRelease(
  code: string,
  binds: Record<string, string>,
  stance: Stance,
  held: ReadonlySet<string>,
  k: StanceKeys,
  swam: boolean,
): Stance {
  if (!code) return stance;
  if (k.crouch.includes(code)) stance = heldStance(stance, held, k);
  return bindIs(binds, "jump", code) && swam ? surfacedStance(stance, held, k) : stance;
}

/** A brush of Cmd (beside Space) up to this long keeps the held keys, ms. */
const CMD_BRUSH = 250;
/** When Cmd lets go of the held keys (metaRelease): a Mac sends no keyup for a key let go under it. A brush, with no
 *  other key pressed, keeps them. Accepted: a key let go inside a brush stays held until it is pressed again. */
export class CmdHeld {
  /** When Cmd went down, ms (event.timeStamp); -Infinity once the keys are let go for another key; null while it is up. */
  private since: number | null = null;
  constructor(private readonly mac: boolean) {}
  /** The page lost focus: Cmd's own release may never arrive. */
  lost(): void {
    this.since = null;
  }
  /** Whether the held keys go now: asked each frame, so a long hold ends while Cmd is still down. */
  over(now: number): boolean {
    return this.since !== null && now - this.since > CMD_BRUSH;
  }
  /** Whether a key event, once the keys have taken it, lets go of the held ones. */
  event(e: { type: string; code: string; metaKey: boolean; repeat: boolean; timeStamp: number }): boolean {
    if (!this.mac) return false;
    const meta = /^Meta/.test(e.code),
      down = e.type === "keydown";
    if (meta && down) this.since ??= e.timeStamp;
    // Another key pressed under Cmd, or a Cmd that went down unseen (before the page had focus), is no brush.
    else if ((e.metaKey || meta) && (this.since === null || (!meta && down && !e.repeat))) this.since = -Infinity;
    const go = (e.metaKey || meta) && this.over(e.timeStamp);
    // With both Cmd keys down, metaKey stays set until the last is up.
    if (!e.metaKey && !(meta && down)) this.since = null;
    return go;
  }
}

/** Lets go of every held key but modifiers, mouse buttons and a script's, and returns the stance then (CmdHeld). One
 *  still down is back by its repeats (keyDown). */
export function metaRelease(
  binds: Record<string, string>,
  stance: Stance,
  keys: Set<string>,
  scripted: ReadonlySet<string>,
  k: StanceKeys,
  swam: boolean,
): Stance {
  for (const c of [...keys]) {
    if (scripted.has(c) || /^(Shift|Alt|Control|Meta|Mouse)/.test(c)) continue;
    keys.delete(c);
    stance = boundRelease(c, binds, stance, keys, k, swam);
  }
  return stance;
}

export const scoreboardHeld = (keys: ReadonlySet<string>, binds: Record<string, string>) =>
  bindHeld(keys, binds, "scoreboard");

/** The client's input state one life must not hand the next. */
export interface LifeInput {
  keys: Set<string>;
  pressed: Set<string>;
  spent: Set<string>;
  latched: Record<string, boolean>;
  stance: Stance;
  yaw: number;
  pitch: number;
}

/** A life ends or begins: every key held but `kept` (the moves, a script's) is let go, so a held trigger, aim or hold-crouch
 *  key acts again only when pressed again; the toggles' latches drop and the stance asked for stands. Placed with a
 *  `facing`, the view turns level along it. The settings (toggle or hold) are not touched. */
export function freshLife(s: LifeInput, kept: ReadonlySet<string>, facing: number | null): void {
  for (const k of [...s.keys])
    if (!kept.has(k)) {
      s.keys.delete(k);
      s.spent.add(k);
    }
  for (const k of [...s.pressed]) if (!kept.has(k)) s.pressed.delete(k);
  for (const a of Object.keys(s.latched)) s.latched[a] = false;
  s.stance = "stand";
  if (facing !== null) {
    s.yaw = facing;
    s.pitch = 0;
  }
}
