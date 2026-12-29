import { setTimeout as sleep } from "node:timers/promises";

export interface SaverOptions {
  /** The engine's newest block, which may be one behind what callers have seen. */
  height: () => Promise<bigint>;
  write: (text: string) => Promise<void> | void;
  onError: (error: unknown) => void;
}

/** Writes down what the gateway has done only once the engine can no longer lose it.
 *
 * A kill can undo the engine's newest block. Had we written that a deposit in it was
 * credited, nobody would credit it again. What is not written yet when we stop is found
 * to be done, or done again. */
export function startSaver({ height, write, onError }: SaverOptions) {
  const stop = new AbortController();
  const { signal } = stop;
  let latest: { text: string; beside?: () => () => void } | undefined;
  let held: { text: string; beside?: () => () => void; seen: bigint } | undefined;

  async function step() {
    if (!held) {
      if (latest === undefined) return;
      const next = latest;
      latest = undefined;
      try {
        held = { ...next, seen: (await height()) + 1n };
      } catch (e) {
        latest ??= next;
        throw e;
      }
    }
    if ((await height()) <= held.seen || signal.aborted) return;
    const written = held.beside?.();
    await write(held.text);
    held = undefined;
    written?.();
  }

  const running = (async () => {
    while (!signal.aborted) {
      let wait = 250;
      await step().catch((e) => {
        if (!signal.aborted) onError(e);
        wait = 1000;
      });
      await sleep(wait, undefined, { signal }).catch(() => {});
    }
  })();

  return {
    /** Calls `beside` just before it writes the text, again if that fails, and what it returns once the text is on disk. */
    save: (text: string, beside?: () => () => void) => void (latest = { text, beside }),
    stop: async () => {
      stop.abort();
      await running;
    },
  };
}
