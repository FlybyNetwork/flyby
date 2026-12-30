import type { Client } from "@flyby/sdk";

/** Blocks less far ahead of this clock are nothing to wait for. */
const MOST_MS = 100;
const LOOK_MS = 100;

/** The time of the last block, in milliseconds. */
export async function lastTime(client: Pick<Client, "getChainTip" | "getBlockByHeight">) {
  const { blockHeight } = await client.getChainTip();
  const last = await client.getBlockByHeight({ blockHeight });
  return last ? Number(BigInt(last.blockTimepoint) / 1_000_000n) : undefined;
}

/** The time of blocks never goes back. If this computer's clock is set back, it stands still until the clock is there again: the feeds take
 * no price meanwhile, and no contract can see that the one it has is old. So whoever knows better must not call until then. `read` gives the
 * time of the last block in milliseconds. */
export async function catchUp(read: () => Promise<number | undefined>, onError: (error: unknown) => void) {
  /** No block is from later than this. Not known until the engine has said it once. */
  let last: number | undefined;
  let waits = false, isBusy = false;
  /** Once it waits, it does until the end, as prices are taken again only just before that. */
  const ms = () => {
    const left = (last ?? 0) - Date.now();
    waits = left > (waits ? 0 : MOST_MS);
    return waits ? left : 0;
  };
  const look = async () => {
    if (last !== undefined && !ms()) return void (last = Math.max(last, Date.now()));
    if (isBusy) return;
    isBusy = true;
    try {
      last = (await read()) ?? last;
    } finally {
      isBusy = false;
    }
  };
  await look().catch(onError);
  const looking = setInterval(() => void look().catch(onError), LOOK_MS);
  return {
    /** For how long nobody may call, or 0. */
    ms,
    stop: () => clearInterval(looking),
  };
}
