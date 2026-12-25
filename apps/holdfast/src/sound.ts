// Recordings from CC0 sets for the gun and the steps, and a bell made here.

const FILES = { shot: 4, step: 5, open: 0, load: 0, empty: 0 };
type Name = keyof typeof FILES;

export class Sound {
  #ctx?: AudioContext;
  #out?: GainNode;
  readonly #takes = new Map<Name, AudioBuffer[]>();
  volume = 0.6;

  /** Browsers let a page make noise only after a click. */
  async start() {
    if (this.#ctx) void this.#ctx.resume();
    else {
      this.#ctx = new AudioContext();
      this.#out = this.#ctx.createGain();
      this.#out.gain.value = this.volume;
      this.#out.connect(this.#ctx.destination);
    }
    const ctx = this.#ctx;
    // What did not load is asked for again with the next click.
    const missing = Object.entries(FILES).filter(([name]) => !this.#takes.has(name as Name));
    await Promise.allSettled(missing.map(async ([name, takes]) => {
      const files = takes ? Array.from({ length: takes }, (_, i) => `${name}-${i}`) : [name];
      this.#takes.set(name as Name, await Promise.all(files.map(async (file) =>
        ctx.decodeAudioData(await (await fetch(`/sounds/${file}.m4a`)).arrayBuffer()))));
    }));
  }

  set(volume: number) {
    this.volume = volume;
    if (this.#out) this.#out.gain.value = volume;
  }

  #to(gain: number, side: number) {
    const [ctx, out] = [this.#ctx!, this.#out!];
    const loud = ctx.createGain();
    loud.gain.value = gain;
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-0.9, Math.min(0.9, side));
    loud.connect(pan).connect(out);
    return loud;
  }

  play(name: Name, { gain = 1, side = 0, pitch = 1 } = {}) {
    const takes = this.#takes.get(name);
    if (!this.#ctx || !takes?.length || gain < 0.01) return;
    const source = this.#ctx.createBufferSource();
    source.buffer = takes[Math.floor(Math.random() * takes.length)]!;
    source.playbackRate.value = pitch * (0.96 + Math.random() * 0.08);
    source.connect(this.#to(gain, side));
    source.start();
  }

  /** The shooting gallery's bell. */
  bell(pitch: number, gain = 0.25) {
    if (!this.#ctx) return;
    const now = this.#ctx.currentTime;
    for (const [part, loud, long] of [[1, 1, 0.7], [2.76, 0.5, 0.35], [5.4, 0.25, 0.18]] as const) {
      const tone = this.#ctx.createOscillator();
      tone.frequency.value = pitch * part;
      const level = this.#to(1, 0);
      level.gain.setValueAtTime(gain * loud, now);
      level.gain.exponentialRampToValueAtTime(0.0001, now + long);
      tone.connect(level);
      tone.start();
      tone.stop(now + long);
    }
  }
}
