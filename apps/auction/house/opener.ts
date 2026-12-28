// Opens all bids as soon as bidding is over, on every lot, so that no bidder has to be there. Only the key in its file can read
// them before.

import { bytes32, engineAddress, type Flyby, gas, run } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import nacl from "tweetnacl";
import { load, save } from "../../saved.ts";
import { Auction, auction as events } from "../src/auction.ts";
import { readCopy, sealOf, type Secret } from "../src/seal.ts";

const { sale: saleOf, bidOf, reader, readWith, open, refuse, refund, settle } = Auction.v0_1;
const { BidEvent } = events.v0_1;
/** Between two looks while bids are sealed. */
const LOOK_MS = 1000;
/** And while something is not as it should be yet. */
const SOON_MS = 100;
/** A sale this long past its end has lost its timer. */
const LATE_MS = 5000;

interface Saved {
  key: string;
  /** The block of the first bid that may still be sealed. */
  since: string;
}
interface Sealed {
  bidder: ContractAddress;
  seal: Uint8Array;
  copy: Uint8Array;
  block: bigint;
  /** What is in it, once that was read. None if it could not be. */
  secret?: Secret;
  isRead?: boolean;
}

/** `wallet` is who deployed the contract, which takes a refusal from nobody else. */
export async function startOpener(flyby: Flyby, app: string, wallet: ReturnType<Flyby["wallet"]>, file: string, report: (event: object) => void) {
  const { client } = flyby;
  const at = { client, address: engineAddress(app) };
  const saved = load<Saved>(file, () => ({ key: Buffer.from(nacl.randomBytes(32)).toString("hex"), since: "0" }));
  const key = nacl.box.keyPair.fromSecretKey(Buffer.from(saved.key, "hex"));
  const known = (await reader.view({ ...at, args: undefined })).value;
  if (String(known) !== String(key.publicKey)) await run(wallet, readWith.invocation(at.address, gas(), { reader: bytes32(key.publicKey) }), readWith);

  /** The bids that may still be sealed, by lot and bidder. */
  const lots = new Map<bigint, Map<string, Sealed>>();
  let heard = BigInt(saved.since);

  const about = { event: BidEvent, addresses: [at.address], limit: 200 };
  const bidsFrom = (cursor: string | null) => client.getContractEvents(
    cursor ? { ...about, cursor } : { ...about, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: heard } } },
  );
  /** Takes in the bids since the last time, and gives the block up to which it has them all. */
  async function hear() {
    let cursor: string | null = null;
    let last = heard;
    do {
      const page = await bidsFrom(cursor);
      for (const { blockHeight: block, topics, fields } of page.events) {
        const { auction } = topics;
        if (!lots.has(auction)) lots.set(auction, new Map());
        const [lot, name] = [lots.get(auction)!, toBase58(fields.bidder)];
        // The last block is read twice.
        if (String(lot.get(name)?.seal) !== String(fields.seal)) lot.set(name, { ...fields, block });
      }
      last = page.latestIndexedBlockHeight;
      cursor = page.events.length ? page.nextCursor : null;
    } while (cursor);
    return (heard = last);
  }

  const send = (method: typeof open | typeof refuse | typeof refund | typeof settle, args: object) =>
    run(wallet, method.invocation(at.address, gas(), args as never), method);
  const isSealed = async (auction: bigint, { bidder, seal }: Sealed) =>
    String((await bidOf.view({ ...at, args: { auction, bidder } })).value?.seal) === String(seal);

  /** Does what is due for a lot, and gives in how many milliseconds to look again, or nothing once no bid of it is sealed. */
  async function tend(auction: bigint, bids: Map<string, Sealed>) {
    const { value: sale } = await saleOf.view({ ...at, args: { auction } });
    if (!sale || sale.over) {
      for (const bid of bids.values()) if (await isSealed(auction, bid)) await send(refund, { auction, bidder: bid.bidder });
      return;
    }
    for (const [name, bid] of bids) {
      if (bid.isRead) continue;
      const secret = readCopy(key, bid.copy);
      const isRight = !!secret && secret.amount > 0n && secret.amount <= sale.top && String(await sealOf(auction, bid.bidder, secret)) === String(bid.seal);
      if (isRight) bid.secret = secret;
      // It comes back at once, so that nobody waits for the others and then chooses whether to open theirs.
      else if (await isSealed(auction, bid)) {
        await send(refuse, { auction, bidder: bid.bidder });
        report({ kind: "refused", auction: String(auction), bidder: name });
      }
      bid.isRead = true;
    }
    const left = Number(sale.ends / 1_000_000n) - Date.now();
    if (left > 0) return Math.min(left, LOOK_MS);
    // Anyone can read a call that is refused, so none goes out before the session's own clock says that bidding is over.
    const { blockHeight } = await client.getChainTip();
    const block = await client.getBlockByHeight({ blockHeight: blockHeight - 1n });
    if (!block || BigInt(block.blockTimepoint) < sale.ends) return SOON_MS;
    // Nor before all bids were heard of and read.
    if ((await hear()) < blockHeight - 1n || [...bids.values()].some((bid) => !bid.isRead)) return SOON_MS;
    const sealed = [...bids.values()].filter(({ secret }) => secret).sort((a, b) => Number(a.secret!.amount - b.secret!.amount));
    let why: unknown;
    for (const { bidder, secret } of sealed) {
      const { amount, salt } = secret!;
      // The bidder's own page may have been first.
      await send(open, { auction, bidder, amount, salt: bytes32(salt) }).catch((e) => { why = e; });
    }
    const { value: now } = await saleOf.view({ ...at, args: { auction } });
    if (now && !now.over && Date.now() > Number(now.closes / 1_000_000n) + LATE_MS) await send(settle, { auction });
    if (now?.over) return 0;
    if (why) report({ kind: "retrying", job: `open ${auction}`, why: String(why) });
    return LOOK_MS;
  }

  let [busy, asked, stopped] = [false, false, false];
  let timer: NodeJS.Timeout | undefined;
  async function act() {
    asked = true;
    if (busy) return;
    busy = true;
    clearTimeout(timer);
    let next = Infinity;
    while (asked && !stopped) {
      [asked, next] = [false, Infinity];
      try {
        await hear();
      } catch (e) {
        next = LOOK_MS;
        report({ kind: "retrying", job: "hear", why: String(e) });
      }
      for (const [auction, bids] of [...lots]) {
        try {
          const wait = await tend(auction, bids);
          if (wait === undefined) lots.delete(auction);
          else next = Math.min(next, wait);
        } catch (e) {
          next = Math.min(next, LOOK_MS);
          report({ kind: "retrying", job: `lot ${auction}`, why: e instanceof Error ? e.message : String(e) });
        }
      }
      // A restart reads on from here.
      const first = [...lots.values()].flatMap((bids) => [...bids.values()]).reduce((least, { block }) => (block < least ? block : least), heard);
      if (String(first) !== saved.since) save(file, Object.assign(saved, { since: String(first) }));
    }
    busy = false;
    if (next < Infinity && !stopped) timer = setTimeout(act, next);
  }
  const unfollow = flyby.follow({ contracts: [at.address], connected: act, take: () => void act() });
  return Object.assign(() => {
    stopped = true;
    unfollow();
    clearTimeout(timer);
  }, { act });
}
