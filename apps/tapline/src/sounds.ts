export type Sound = "tap" | "refused" | "won" | "lost" | "back" | "cashed";

export interface Note {
  /** Seconds after the event. */
  at: number;
  pitch: number;
  /** Seconds until it has faded. */
  length: number;
  level: number;
}

/** A major pentatonic from 220 Hz: any of its notes sound well together. */
const SCALE = [0, 2, 4, 7, 9];
const pitch = (step: number) => 220 * 2 ** (Math.floor(step / 5) + SCALE[step % 5]! / 12);

/** Notes at once. At a level of 0.07 at most, their sum cannot clip. */
const VOICES = 12;
/** Results leave this many to the next taps. */
const SPARE = 2;

const KEPT = "tapline-sound";

/** What an event sounds like. `times` is what a win paid for each unit staked. */
export function notes(sound: Sound, { row = 0, times = 1 } = {}): Note[] {
  const note = (step: number, at: number, length: number, level: number): Note => ({ at, pitch: pitch(step), length, level });
  switch (sound) {
    case "tap":
      return [note(5 + (row % 5), 0, 0.12, 0.06)];
    case "refused":
      return [note(2, 0, 0.09, 0.05), note(0, 0.08, 0.12, 0.05)];
    case "won": {
      // One more note each time the multiple doubles, from two to six.
      const count = Math.min(6, 2 + Math.floor(Math.log2(Math.max(1, times))));
      return Array.from({ length: count }, (_, i) => note(5 + 2 * i, i * 0.07, i === count - 1 ? 0.45 : 0.2, 0.07));
    }
    case "lost":
      return [note(row % 3, 0, 0.2, 0.03)];
    case "back":
      return [note(5, 0, 0.12, 0.05), note(5, 0.12, 0.18, 0.05)];
    case "cashed":
      return [5, 8, 10].map((step, i) => note(step, i * 0.04, 0.5, 0.06));
  }
}

const icon = (muted: boolean) =>
  `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <path d="M3 9h4l5-4v14l-5-4H3z" fill="currentColor"/><path d="${muted ? "M16 9l6 6M22 9l-6 6" : "M16 9q2 3 0 6M19 6q4 6 0 12"}"/>
  </svg>`;

/** Makes `button` the mute button and returns what plays a sound. */
export function startSounds(button: HTMLButtonElement) {
  let muted = false;
  let context: AudioContext | undefined;
  const ringing = new Set<OscillatorNode>();
  const read = () => {
    try {
      muted = localStorage.getItem(KEPT) === "off";
    } catch {
      // A browser that blocks site data still has sound.
    }
  };
  read();

  const failed = (e: unknown) => console.warn("No sound:", e);

  /** Browsers allow this only while they handle a click or a key. */
  function start() {
    if (muted || !globalThis.AudioContext) return;
    try {
      context ??= new AudioContext();
      if (context.state !== "running") context.resume().catch(failed);
    } catch (e) {
      failed(e);
    }
  }

  function play(sound: Sound, about?: { row?: number; times?: number }) {
    if (muted || !context || document.hidden) return;
    const asked = sound === "tap" || sound === "refused";
    // The first tap may come before the context runs. A result would play late, once it does.
    if (context.state !== "running" && !asked) return;
    const room = Math.max(0, (asked ? VOICES : VOICES - SPARE) - ringing.size);
    for (const { at, pitch, length, level } of notes(sound, about).slice(0, room)) {
      const from = context.currentTime + at;
      const tone = new OscillatorNode(context, { type: "triangle", frequency: pitch });
      const volume = new GainNode(context, { gain: 0 });
      volume.gain.setValueAtTime(0, from);
      volume.gain.linearRampToValueAtTime(level, from + 0.005);
      volume.gain.exponentialRampToValueAtTime(0.0001, from + length);
      tone.connect(volume).connect(context.destination);
      tone.onended = () => ringing.delete(tone);
      ringing.add(tone);
      tone.start(from);
      tone.stop(from + length);
    }
  }

  const show = () => {
    // Not by suspending the context: that takes a while, and keeps what is left of a sound for later.
    if (muted) for (const tone of ringing) tone.stop();
    button.ariaPressed = String(muted);
    button.innerHTML = icon(muted);
  };
  button.onclick = () => {
    muted = !muted;
    try {
      localStorage.setItem(KEPT, muted ? "off" : "on");
    } catch (e) {
      console.warn("The mute is not kept:", e);
    }
    show();
    start();
    play("tap");
  };
  show();
  // Another tab, or the page they come back from, may have changed it.
  for (const news of ["storage", "pageshow"]) {
    addEventListener(news, () => {
      read();
      show();
    });
  }
  // A touch counts as a gesture only when it ends, so not "pointerdown".
  for (const gesture of ["mousedown", "click", "keydown"]) document.addEventListener(gesture, start, true);
  return play;
}
