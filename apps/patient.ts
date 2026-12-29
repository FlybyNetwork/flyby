import { FaucetEmpty, needsTokens } from "@flyby/sdk";
import { crowdedOut } from "./closing.ts";

const [TRIES, WAIT_S] = [15, 20];

/** Does things side by side. Once one of them failed, the others say nothing more, as that would hide why, and one that waits for the
 * faucet stops. */
export async function together(say: (text: string) => void, ...works: ((say: (text: string) => void) => Promise<unknown>)[]) {
  let isOver = false;
  const told = (text: string) => {
    if (isOver) throw new Error("Nobody waits for this any more");
    say(text);
  };
  try {
    await Promise.all(works.map((work) => work(told)));
  } finally {
    isOver = true;
  }
}

/** When the faucet has something for this network again, if it said that others here had it all. */
export const shareIsBack = (e: unknown) => (e instanceof FaucetEmpty ? /^Too many .*from your network.*Try again in (.*)$/.exec(e.message)?.[1] : undefined);

/** Does what needs something from the test faucet. While that has nothing for this network, it says so and tries again by itself. */
export async function patient<T>(work: () => Promise<T>, say: (text: string) => void): Promise<T> {
  for (let i = 1; ; i++) {
    let why: string;
    try {
      return await work();
    } catch (e) {
      // Nothing was sent: the faucet refused, or an account it gave nothing to cannot send.
      if (!(e instanceof FaucetEmpty || needsTokens(e))) throw e;
      const wait = shareIsBack(e);
      if (i === TRIES && wait) throw e;
      if (i === TRIES) throw crowdedOut(e) ? e : new FaucetEmpty("The test faucet is still empty", { cause: e });
      why = wait ? `Your network has had its share of test money. There is more in ${wait}` : crowdedOut(e) ? "Too many calls come from your network" : "The test faucet is empty right now";
    }
    for (let left = WAIT_S; left > 0; left--) {
      say(`${why}. Trying again in ${left} s`);
      await new Promise((done) => setTimeout(done, 1000));
    }
    say("Asking the test faucet again");
  }
}
