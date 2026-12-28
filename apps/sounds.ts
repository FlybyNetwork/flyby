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
export const pitch = (step: number) => 220 * 2 ** (Math.floor(step / 5) + SCALE[step % 5]! / 12);

/** The note that many steps up. */
export const note = (step: number, at: number, length: number, level: number): Note => ({ at, pitch: pitch(step), length, level });

/** Notes at once. At a level of 0.07 at most, their sum cannot clip. */
const VOICES = 12;
/** Results leave this many to the next taps. */
const SPARE = 2;

const icon = (muted: boolean) =>
  `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <path d="M3 9h4l5-4v14l-5-4H3z" fill="currentColor"/><path d="${muted ? "M16 9l6 6M22 9l-6 6" : "M16 9q2 3 0 6M19 6q4 6 0 12"}"/>
  </svg>`;

/** Makes `button` the mute button and returns what plays a sound. `kept` is where a mute is remembered, and `asked`
 * are the sounds that answer a press. `press` is the one of them that tells that sound is on again. */
export function startSounds<Sound extends string, About>(
  button: HTMLButtonElement,
  { kept, asked, press, notes }: { kept: string; asked: NoInfer<Sound>[]; press: NoInfer<Sound>; notes: (sound: Sound, about?: About) => Note[] },
) {
  let muted = false;
  let context: AudioContext | undefined;
  const ringing = new Set<OscillatorNode>();
  const read = () => {
    try {
      muted = localStorage.getItem(kept) === "off";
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

  function play(sound: Sound, about?: About) {
    if (muted || !context || document.hidden) return;
    const answers = asked.includes(sound);
    // The first tap may come before the context runs. A result would play late, once it does.
    if (context.state !== "running" && !answers) return;
    const room = Math.max(0, (answers ? VOICES : VOICES - SPARE) - ringing.size);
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
      localStorage.setItem(kept, muted ? "off" : "on");
    } catch (e) {
      console.warn("The mute is not kept:", e);
    }
    show();
    start();
    play(press);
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
