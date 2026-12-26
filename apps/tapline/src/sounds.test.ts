import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { localStorage } from "../../pretend.ts";
import { notes, type Sound, startSounds } from "./sounds.ts";

let contexts: Context[] = [];
let tones: Tone[] = [];
let windows: (() => void)[] = [];
let gestures: Record<string, () => void> = {};
const page = {
  hidden: false,
  addEventListener: (name: string, heard: () => void) => (gestures[name] = heard),
};

class Context {
  state = "suspended";
  currentTime = 0;
  constructor() {
    contexts.push(this);
  }
  async resume() {
    this.state = "running";
  }
}
class Tone {
  onended = () => {};
  pitch: number;
  stops = 0;
  constructor(_: Context, { frequency }: { frequency: number }) {
    this.pitch = frequency;
    tones.push(this);
  }
  connect = (to: unknown) => to;
  start() {}
  stop() {
    this.stops++;
  }
}
class Volume {
  gain = { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
  connect() {}
}

beforeEach(() => {
  [contexts, tones, gestures, windows] = [[], [], {}, []];
  page.hidden = false;
  localStorage.removeItem("tapline-sound");
  Object.assign(globalThis, { document: page, localStorage, addEventListener: (_: string, heard: () => void) => windows.push(heard), AudioContext: Context, OscillatorNode: Tone, GainNode: Volume });
});

const open = () => {
  const button = {} as HTMLButtonElement;
  return { button, play: startSounds(button), press: () => button.onclick!({} as PointerEvent) };
};
const all: Sound[] = ["tap", "refused", "won", "lost", "back", "cashed"];

test("a win gets richer with its multiple, up to a limit", () => {
  const sizes = [1.05, 2, 4, 8, 16, 25, 1000].map((times) => notes("won", { times }).length);
  assert.deepEqual(sizes, [2, 3, 4, 5, 6, 6, 6]);
});

test("every sound is short, quiet and in the one key", () => {
  for (const sound of all) {
    for (let row = 12_000; row < 12_010; row++) {
      for (const { at, length, level, pitch } of notes(sound, { row, times: 25 })) {
        assert.ok(at + length <= 0.85 && level <= 0.07, sound);
        const above = Math.round(12 * Math.log2(pitch / 220)) % 12;
        assert.ok([0, 2, 4, 7, 9].includes(above), `${sound} at ${pitch} Hz`);
      }
    }
  }
});

test("a tap varies with its row, and a miss is the quietest", () => {
  assert.equal(new Set([0, 1, 2, 3, 4].map((row) => notes("tap", { row })[0]!.pitch)).size, 5);
  const loudest = (sound: Sound) => Math.max(...notes(sound).map(({ level }) => level));
  for (const sound of all) if (sound !== "lost") assert.ok(loudest("lost") < loudest(sound), sound);
});

test("nothing sounds before the first gesture, and the first tap does", () => {
  const { play } = open();
  play("won");
  assert.equal(contexts.length, 0);
  gestures.click!();
  play("tap");
  assert.equal(tones.length, 1);
  gestures.keydown!();
  assert.equal(contexts.length, 1);
});

test("a result does not wait for a context that is not running", () => {
  const { play } = open();
  gestures.click!();
  contexts[0]!.state = "interrupted";
  play("won");
  assert.equal(tones.length, 0);
  gestures.click!();
  play("won");
  assert.ok(tones.length);
});

test("a hidden tab is silent", () => {
  const { play } = open();
  gestures.click!();
  page.hidden = true;
  for (const sound of all) play(sound);
  assert.equal(tones.length, 0);
});

test("many results at once are limited and leave room for a tap", () => {
  const { play } = open();
  gestures.click!();
  for (let i = 0; i < 50; i++) play("lost", { row: i });
  assert.equal(tones.length, 10);
  play("tap");
  assert.equal(tones.length, 11);
  for (const tone of tones) tone.onended();
  play("lost");
  assert.equal(tones.length, 12);
});

test("sound is on until muted, and the mute is remembered", () => {
  const first = open();
  assert.equal(first.button.ariaPressed, "false");
  gestures.click!();
  first.press();
  assert.equal(first.button.ariaPressed, "true");
  first.play("tap");
  assert.equal(tones.length, 0);

  const second = open();
  assert.equal(second.button.ariaPressed, "true");
  gestures.click!();
  second.play("tap");
  assert.equal(tones.length, 0);
  second.press();
  assert.equal(open().button.ariaPressed, "false");
  assert.equal(tones.length, 1, "switching it on lets you hear it");
});

test("muting ends what rings, and none of it comes back", () => {
  const { play, press } = open();
  gestures.click!();
  play("won", { times: 16 });
  assert.deepEqual(tones.map((t) => t.stops), Array(6).fill(1));
  press();
  assert.deepEqual(tones.map((t) => t.stops), Array(6).fill(2));
  for (const tone of tones) tone.onended();
  press();
  assert.equal(tones.length, 7);
  assert.equal(contexts[0]!.state, "running");
});

test("a mute set in another tab, or before coming back, holds here", () => {
  const { button, play } = open();
  gestures.click!();
  localStorage.setItem("tapline-sound", "off");
  for (const heard of windows) heard();
  assert.equal(button.ariaPressed, "true");
  play("tap");
  assert.equal(tones.length, 0);
});

test("a win among many misses is still heard", () => {
  const { play } = open();
  gestures.click!();
  for (let i = 0; i < 7; i++) play("lost", { row: i });
  play("won", { times: 16 });
  assert.equal(tones.length, 10);
});

test("a browser without Web Audio or site data stays silent and throws nothing", (t) => {
  t.mock.method(console, "warn", () => {});
  const blocked = () => {
    throw new DOMException("blocked", "SecurityError");
  };
  Object.assign(globalThis, { AudioContext: undefined, localStorage: { getItem: blocked, setItem: blocked } });
  const { button, play, press } = open();
  gestures.click!();
  for (const sound of all) play(sound);
  press();
  assert.equal(button.ariaPressed, "true");
  press();
  assert.equal(button.ariaPressed, "false");
});
