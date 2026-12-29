// Runs the shop that budgets buy from. Usage: npm run shop -- [--gateway http://127.0.0.1:8787] [--dir data/dev]
// It sells seconds of Bitcoin's price, for 0.01 XLM each. To sell something else, change `next` in shop.ts.

import { randomBytes } from "node:crypto";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { toBase58 } from "@thruputchain/client";
import { tell } from "../../bring.ts";
import { load } from "../../saved.ts";
import { payments } from "../src/shop.ts";
import { Files, lifeOf, open, Shop, standing } from "./shop.ts";

const PAGE = fileURLToPath(new URL("../public", import.meta.url));
const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/dev" },
    page: { type: "string", default: PAGE },
  },
});
const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));
const flyby = await openFlyby(values.gateway, { background: true });
// Not from the page's file, which more than one setup writes.
const { app } = load<{ app: string }>(join(values.dir, `app-${flyby.status.port}.json`), () => {
  throw new Error(`No budgets in ${values.dir} for this session: run deploy.ts first`);
});
const { key } = load(join(values.dir, `shop-${flyby.status.port}.json`), () => ({ key: randomBytes(32).toString("hex") }));
const address = flyby.wallet(Buffer.from(key, "hex")).account.address;

const { quote, range } = FlybyFeed.v0_1;
const feed = { client: flyby.client, address: engineAddress(flyby.status.feeds[0]!.engine) };
const dollars = (price: bigint) => Number(price) / 1e8;
const files = new Files(values.dir, values.page, values.page === PAGE ? join("../../dist", basename(process.cwd())) : join(values.page, "dist"), app);
const shop = new Shop({
  newest: async () => {
    const now = (await quote.view({ ...feed, args: undefined })).value;
    return now ? Number(now.at / 1_000_000_000n) - 1 : undefined;
  },
  range: async (from, seconds) => {
    const found = (await range.view({ ...feed, args: { from: BigInt(from), seconds: BigInt(seconds) } })).value;
    return found ? { low: dollars(found.low), high: dollars(found.high) } : undefined;
  },
}, files);
// Without a note it is new, or lost it.
const after = files.answered < 0n ? undefined : files.answered;
const gone = (of: string) => (from: bigint, until: bigint) => log({ kind: "unseen", of, from: Number(from), until: Number(until) });
const stop = open(flyby, app, shop, files, payments(flyby.client, engineAddress(app), address, 1000, {
  after, blocks: lifeOf(flyby.status), gone: gone("payments"),
}), standing(flyby, engineAddress(app), address, gone("budgets")), {
  report: log,
  alive: (at) => tell(files.served, files.sign({ app, address: toBase58(address), at })),
});
log({ kind: "ready" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stop();
    process.exit(0);
  });
}
