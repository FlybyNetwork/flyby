import { type Flyby, fromEngine, openRpc, readOptions } from "@flyby/sdk";
import { Client as Home, type Totals } from "@flyby/sdk/bindings/stellar/tapline/index.js";
import { type ContractAddress, isThruputError } from "@thruputchain/client";
import { past } from "../../past.ts";
import { healthOf } from "./proof.ts";
import { Tapline, tapline } from "./tapline.ts";
import { type Verdict, verdictOf } from "./verdict.ts";

type Session = Pick<Flyby, "client" | "record" | "status">;

/** What the contract on Stellar calls its record. */
const RECORD = new TextEncoder().encode("totals");
/** Before a contract that refused is asked again. */
const AGAIN_MS = 6000;

/** The contract on Stellar that a market writes its totals to. The market says it itself, so a page made before there
 * was one finds it too. A market from before there were totals has none, and does not know the question. */
export async function homeOf({ client }: Pick<Flyby, "client">, app: ContractAddress) {
  const book = await Tapline.v0_1.book.view({ client, address: app, args: undefined }).catch((e) => {
    if (!isThruputError(e, "contractViewFailed")) throw e;
  });
  return book?.value ? fromEngine(book.value.home) : undefined;
}

/** Whether Stellar's contract would take what the market says of itself now. Without an answer it's taken to: a slow Stellar stops no board. */
export async function allows(flyby: Session, home: string, app: ContractAddress, contract: Pick<Home, "flyby_check"> = new Home({ ...readOptions(flyby.status.network), contractId: home })) {
  const held = await flyby.record(home, RECORD);
  if (!held) return true;
  const { taps, staked, paid, held: has, owed, since } = (await Tapline.v0_1.totals.view({ client: flyby.client, address: app, args: undefined })).value;
  const state = new Uint8Array(152), numbers = new DataView(state.buffer);
  [taps, staked, paid, has, owed].forEach((sum, i) => {
    numbers.setBigInt64(i * 16, sum >> 64n);
    numbers.setBigUint64(i * 16 + 8, BigInt.asUintN(64, sum));
  });
  numbers.setBigUint64(80, since);
  // It's about the sums, so there are no prices in it since the last ones.
  if (held.state.length === state.length) for (const at of [88, 96]) state.set(held.state.subarray(96, 104), at);
  return contract.flyby_check({ key: RECORD, old: held.state, new: state }).then(({ result }) => result.isOk(), () => true);
}

/** What Stellar made of a market's reports. One that breaks a rule never lands, and nothing there tells of it, so the contract is
 * asked too. Its rules go by the moment, so only a second refusal some seconds later counts. */
export async function answerOf(flyby: Session, home: string, app: ContractAddress, last?: Verdict, hear = () => verdictOf(flyby.status, home, last), ask = () => allows(flyby, home, app), wait = AGAIN_MS): Promise<Verdict> {
  const verdict = await hear();
  if (verdict.ok === false || (await ask())) return verdict;
  await new Promise((done) => setTimeout(done, wait));
  return (await ask()) ? verdict : { ...verdict, ok: false };
}

/** What Stellar says of a market: its totals, whether it refused newer ones (undefined if that could not be read), whether its record is lent, and the time there in seconds. */
export async function readTotals(flyby: Session, home: string, app: ContractAddress) {
  const contract = new Home({ ...readOptions(flyby.status.network), contractId: home });
  const [totals, record, { now }, isRefused] = await Promise.all([
    contract.totals().then(({ result }) => result), flyby.record(home, RECORD), healthOf(openRpc(flyby.status.network)),
    answerOf(flyby, home, app).then(({ ok }) => ok === false, (e) => void console.warn(e)),
  ]);
  return { totals: totals ?? undefined, isRefused, isLent: !!record, now };
}

/** Stellar's latest answer to a market's reports. With the `last` one it reads only what came since. */
export async function answerTo(flyby: Session, app: ContractAddress, last?: Verdict): Promise<Verdict> {
  const home = await homeOf(flyby, app);
  return home ? answerOf(flyby, home, app, last) : {};
}

/** Whether Stellar refused a market's latest totals. Our keeper opens no columns then. */
export const isRefused = async (flyby: Session, app: ContractAddress) => (await answerTo(flyby, app)).ok === false;

/** Reports go out about once a minute. */
const OLD_SECONDS = 300;
/** The taps that the market itself has settled. Without its answer the page goes by Stellar alone. */
const settledBy = ({ client }: Session, app: ContractAddress) =>
  Tapline.v0_1.totals.view({ client, address: app, args: undefined }).then(({ value }) => value.taps, () => undefined);

/** When the market settled the first of its latest `count` taps, in seconds. A stake that only came back is none of them. */
async function settledAt({ client }: Session, app: ContractAddress, count: number) {
  const { SettleEvent } = tapline.v0_1;
  let isCut = false, isGone = false;
  const blocks = await past(client, [SettleEvent.filter({ addresses: [app] })], (event, block) => (SettleEvent.decode(event)?.fields.counted ? { block } : undefined), (seen) => seen.length >= count, 5, () => (isCut = true), undefined, () => (isGone = true));
  // So many since then, or its block is gone: it was long ago.
  if (isCut || (isGone && blocks.length < count)) return 0;
  const first = blocks[Math.min(count, blocks.length) - 1];
  const block = first && (await client.getBlockByHeight({ blockHeight: first.block }));
  return block ? Number(BigInt(block.blockTimepoint) / 1_000_000_000n) : undefined;
}

/** Stellar refuses totals that break a rule, and has older ones then. Of a tap that was only just settled it can't know yet. */
async function whyOld(session: Session, app: ContractAddress, { taps, until }: Totals, now: number, settled = taps) {
  if (settled <= taps || now - Number(until) < OLD_SECONDS) return;
  const at = await settledAt(session, app, Number(settled - taps)).catch(() => undefined);
  if (at === undefined || now - at < OLD_SECONDS) return;
  const since = new Date(Number(until) * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return `these are from ${since}. Stellar has taken over none since, and the session says that it settled ${(settled - taps).toLocaleString("en-US")} more.`;
}

/** What a page can show of a board's totals: them, or why not. */
export async function look(session: Promise<Session>, app: ContractAddress | undefined, read = readTotals): Promise<{ home?: string; totals?: Totals; note?: string }> {
  if (!app) return { note: "this page doesn't know where that board is." };
  let flyby: Session;
  let home: string | undefined;
  try {
    flyby = await session;
    home = await homeOf(flyby, app);
  } catch {
    return { note: "the session didn't answer, and it knows where the totals are. Load the page again to retry." };
  }
  if (!home) return { note: "no contract on Stellar. A market that is just made gets one within minutes, and one from before there were totals goes on without." };
  try {
    const [{ totals, isRefused, isLent, now }, settled] = await Promise.all([read(flyby, home, app), settledBy(flyby, app)]);
    if (totals && totals.until === undefined) return { home, note: "its contract on Stellar is an older one, which this page can't read." };
    if (isRefused) return { home, totals, note: `Stellar refused a report of this board's totals${totals ? "" : " and has none yet"}. No new squares open on this board until it accepts a later one.` };
    const unknown = isRefused === undefined ? "Stellar didn't say whether it refused any later totals. Load the page again to retry." : undefined;
    if (totals && isLent) return { home, totals, note: (await whyOld(flyby, app, totals, now, settled)) ?? unknown };
    if (totals) return { home, totals, note: unknown ?? "the session doesn't have the record at the moment, so these are the last totals from before." };
    if (unknown) return { home, note: `nothing is written yet, and ${unknown}` };
    return { home, note: isLent ? "nothing is written yet. The first totals follow within minutes." : "its contract is on Stellar, but the session doesn't have the record yet. The first totals follow once it does." };
  } catch {
    return { home, note: "Stellar didn't answer. Load the page again to retry." };
  }
}

const time = (seconds: bigint) => new Date(Number(seconds) * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const dollars = (units: bigint) => (Number(units) / 1e7).toLocaleString("en-US", { style: "currency", currency: "USD" });

/** The totals as the page's table shows them, from top to bottom. */
export const rowsOf = ({ taps, staked, paid, held, owed, since, until, compared }: Totals) => [
  taps.toLocaleString("en-US"),
  dollars(staked),
  dollars(paid),
  staked ? (Number((paid * 10_000n) / staked) / 100).toFixed(2) : "–",
  dollars(held),
  dollars(owed),
  time(since),
  time(until),
  compared ? time(compared) : "–",
];
