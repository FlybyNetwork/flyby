import { NETWORKS } from "@flyby/sdk";
import { contract } from "@stellar/stellar-sdk";
import type { PriceSource } from "./prices.ts";

/** Reflector's prices from outside Stellar, on testnet: https://reflector.network */
const CONTRACT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const DECIMALS = 14;
const ASK_MS = 60_000;
/** It has a new price every five minutes. */
const OLD_MS = 900_000;

/** Its price in its smallest unit, and the Unix second it is from. */
type Answer = { price: bigint; timestamp: bigint } | undefined;

interface Reflector {
  lastprice(args: { asset: { tag: "Other"; values: [string] } }): Promise<contract.AssembledTransaction<Answer>>;
}
let client: Promise<Reflector> | undefined;

async function onStellar(symbol: string): Promise<Answer> {
  const { rpcUrl, passphrase } = NETWORKS.testnet;
  client ??= contract.Client.from({ rpcUrl, networkPassphrase: passphrase, contractId: CONTRACT }).then(
    (found) => found as unknown as Reflector,
  );
  client.catch(() => (client = undefined));
  return (await (await client).lastprice({ asset: { tag: "Other", values: [symbol] } })).result;
}

/** What the Reflector oracle on Stellar says `symbol` is worth in dollars. Too slow to
 * trade on; it is there to catch a live price that is badly wrong. */
export function reflector(symbol: string, ask = onStellar, askMs = ASK_MS): PriceSource {
  let last: { price: number; at: number } | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const look = async () => {
    try {
      const answer = await ask(symbol);
      if (answer && answer.price > 0n) {
        last = { price: Number(answer.price) / 10 ** DECIMALS, at: Number(answer.timestamp) * 1000 };
      }
    } catch {
      // The last answer holds until it is too old.
    }
    if (!stopped) timer = setTimeout(look, askMs);
  };
  void look();
  return {
    latest: () => (last && Date.now() - last.at < OLD_MS ? last : undefined),
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
