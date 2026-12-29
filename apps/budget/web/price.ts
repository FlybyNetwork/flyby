import { engineAddress, type Flyby } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";

/** An older price isn't sold as the live one. */
const LIVE_NS = 10_000_000_000n;

/** Bitcoin's price on the session as JSON. Throws if there is none from the last seconds. */
export async function livePrice({ client, status }: Pick<Flyby, "client" | "status">) {
  const [{ value: quote }, now] = await Promise.all([
    FlybyFeed.v0_1.quote.view({ client, address: engineAddress(status.feeds[0]!.engine), args: undefined }),
    client.getChainTip().then(({ blockHeight }) => client.getBlockByHeight({ blockHeight: blockHeight - 1n })),
  ]);
  if (!quote?.price || !now || BigInt(now.blockTimepoint) - quote.at > LIVE_NS) throw new Error("The session has no live price");
  return JSON.stringify({ pair: "BTC/USD", price: Number(quote.price) / 1e8, at: new Date(Number(quote.at / 1_000_000n)).toISOString() });
}
