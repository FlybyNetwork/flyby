import { setTimeout as sleep } from "node:timers/promises";
import { post } from "./post.ts";
import { within } from "./within.ts";

/** What our build of the engine tells by itself (`flyby_next`), so that nothing has to be asked for over and over:
 * each new block once its receipts and events can be read. */
interface Next {
  blockHeight: string;
  transactions: string[];
  /** One for each of them, or null where they are too much for one answer. */
  receipts: unknown[];
}

/** One question is held for this long. */
const HELD_MS = 10_000;
/** A receipt is kept for whoever asks for it a moment after its block. */
const KEEP_MS = 2000;
const METHOD_NOT_FOUND = -32601;

export type News = ReturnType<typeof startNews>;

/** Follows the engine's blocks, and tells `inBlock` which calls are in them. While `on` is false, as with an engine that does not have it, ask as often as you must. */
export function startNews(node: string, onError: (error: unknown) => void, inBlock: (hashes: string[]) => void = () => {}) {
  const stop = new AbortController();
  let on = false;
  let height = -1n;
  /** By hash, oldest first. */
  const receipts = new Map<string, { value: unknown; until: number }>();
  const wanted = new Map<string, Set<(receipt: unknown) => void>>();
  const waiting = new Set<() => void>();

  async function ask(after: bigint | undefined): Promise<Next | undefined> {
    const params = after === undefined ? {} : { after: String(after), waitMs: HELD_MS };
    const { text } = await within(stop.signal, 2 * HELD_MS, (signal) =>
      post(node, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "flyby_next", params }), signal, false));
    const { result, error } = JSON.parse(text);
    if (error?.code === METHOD_NOT_FOUND) return;
    if (error) throw new Error(`The engine tells of no blocks: ${error.message}`);
    // Something else that answers to every name.
    return result?.transactions ? result : undefined;
  }

  function take({ blockHeight, transactions, receipts: ran }: Next) {
    const now = performance.now();
    for (const [hash, { until }] of receipts) {
      if (until > now) break;
      receipts.delete(hash);
    }
    for (const [i, hash] of transactions.entries()) {
      if (ran[i]) receipts.set(hash, { value: ran[i], until: now + KEEP_MS });
      for (const tell of wanted.get(hash) ?? []) tell(ran[i]);
    }
    inBlock(transactions);
    const isNew = BigInt(blockHeight) !== height;
    height = BigInt(blockHeight);
    if (isNew) wake();
  }

  function wake() {
    for (const go of [...waiting]) go();
  }

  const following = (async () => {
    let after: bigint | undefined;
    while (!stop.signal.aborted) {
      try {
        const next = await ask(after);
        if (!next) return void (on = false);
        take(next);
        after = height;
        on = true;
      } catch (e) {
        on = false;
        after = undefined;
        if (stop.signal.aborted) return;
        // From here on they ask by themselves.
        wake();
        onError(e);
        await sleep(1000, undefined, { signal: stop.signal }).catch(() => {});
      }
    }
  })();

  return {
    /** Whether blocks are told of now. */
    isOn: () => on,
    /** The newest block told of. */
    height: () => height,
    /** Resolves once there is a block after `seen`, or after `ms`. */
    after(seen: bigint, ms: number) {
      if (height > seen) return Promise.resolve();
      return new Promise<void>((done) => {
        const go = () => {
          clearTimeout(late);
          waiting.delete(go);
          done();
        };
        const late = setTimeout(go, ms);
        waiting.add(go);
      });
    },
    /** Lets all that wait for a block look again now. */
    wake,
    /** The receipt of a call as soon as it has run, or nothing if that takes longer than `ms`. */
    receipt(hash: string, ms: number) {
      const known = receipts.get(hash);
      if (known) return Promise.resolve(known.value);
      return new Promise<unknown>((done) => {
        const all = wanted.get(hash) ?? new Set();
        const tell = (receipt?: unknown) => {
          clearTimeout(late);
          all.delete(tell);
          if (!all.size && wanted.get(hash) === all) wanted.delete(hash);
          done(receipt);
        };
        const late = setTimeout(tell, ms);
        wanted.set(hash, all.add(tell));
      });
    },
    async stop() {
      stop.abort();
      await following;
      wake();
      for (const all of wanted.values()) for (const tell of [...all]) tell(undefined);
    },
  };
}
