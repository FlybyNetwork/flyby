// What players call themselves. Each name is signed by the key that plays, and kept beside the session.

import { nameMessage, playerOf } from "@flyby/sdk";
import { isOfOurs, likenesses, tidy, whyNotName } from "./name-rules.ts";
import { fromBase58 } from "@thruputchain/client";
import { isSigned } from "./signature.ts";
import { load, replaceAside, toText } from "./text.ts";

/** The one chosen longest ago makes room. Its player's page brings it again. */
const MOST = 20_000;
/** How far a page's time may be off, as it goes by the gateway's own. A name signed before that is not taken again. */
const OFF_MS = 300_000;

/** A name that is not taken, and why, in a sentence for the player. */
export class NotNamed extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export type Names = ReturnType<typeof startNames>;

export function startNames(file: string, onError: (error: unknown) => void) {
  /** By account, the last changed at the end. */
  let names = new Map<string, { name: string; at: number }>();
  try {
    names = new Map(load(file));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") onError(e);
  }
  let banned = new Set<string>();
  let last: Promise<void> = Promise.resolve();
  let next: Promise<void> | undefined;
  /** Whoever comes while the file is written waits for the next one, which has theirs. */
  const save = () => (next ??= last = last.catch(() => {}).then(() => {
    next = undefined;
    return replaceAside(file, toText([...names]));
  }));
  /** Takes away the names that this holds for. */
  const drop = (isGone: (account: string, name: string) => boolean) => {
    const gone = [...names].filter(([account, { name }]) => name && isGone(account, name));
    for (const [account, { at }] of gone) names.set(account, { name: "", at });
    if (gone.length) save().catch(onError);
  };
  // An earlier version may have let it pass.
  drop((_, name) => isOfOurs(name));
  const isBanned = (account: string, name: string) => banned.has(account) || (!!name && likenesses(name).some((one) => banned.has(one)));

  return {
    /** The names of those who have one. */
    of(accounts: string[]) {
      return Object.fromEntries(accounts.flatMap((account) => {
        const name = names.get(account)?.name;
        return name ? [[account, name]] : [];
      }));
    },

    /** Takes a name that its player signed, and gives it as it is kept. An empty one takes the last away. `tooMany` says
     * why the player may not have another one now, if so. */
    async set({ key, name: given, at, signature }: Record<string, unknown>, tooMany: (account: string) => string | undefined) {
      if (typeof key !== "string" || typeof given !== "string" || given.length > 100 || typeof signature !== "string" || !Number.isSafeInteger(at)) {
        throw new NotNamed(400, "Send key, name, at and signature");
      }
      let signer: Uint8Array, signed: Uint8Array;
      try {
        [signer, signed] = [fromBase58(key, 32), fromBase58(signature, 64)];
      } catch {
        throw new NotNamed(400, "Send key and signature in base58");
      }
      const time = at as number;
      if (!(await isSigned(nameMessage(given, time), signed, signer))) throw new NotNamed(403, "That name is not signed by its player.");
      const account = playerOf(signer);
      const before = names.get(account);
      // One kept from the future was signed while the clock was wrong, and would hold for as long as that was off.
      if (Math.abs(Date.now() - time) > OFF_MS || (before && time <= before.at && before.at <= Date.now() + OFF_MS)) throw new NotNamed(409, "That name is out of date. Try again.");
      const name = tidy(given);
      const why = name && whyNotName(name);
      if (why) throw new NotNamed(422, why);
      if (isBanned(account, name)) throw new NotNamed(422, "That name isn't possible here. Pick another one.");
      if (name !== (before?.name ?? "")) {
        const wait = tooMany(account);
        if (wait) throw new NotNamed(429, wait);
        names.delete(account);
        names.set(account, { name, at: time });
        if (names.size > MOST) names.delete(names.keys().next().value!);
      }
      await save();
      return name;
    },

    /** Takes these names and those of these accounts away, and lets nobody have them, for as long as they are listed. */
    ban(list: string[]) {
      banned = new Set(list.flatMap((one) => [one, ...likenesses(one)]));
      drop(isBanned);
    },

    stop: () => next ?? last.catch(() => {}),
  };
}
