// Puts best rounds into the table on Stellar, also those of players who have left. Anyone may do that: the contract takes the number
// from the player's own record.

import { clientOptions, type Flyby, friendbot, lateBy, openHub, openRpc, readOptions, refill, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/dice/index.js";
import { Address, Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import { type Signs, silent } from "../../alive.ts";
import { load, save } from "../../saved.ts";
import { send } from "../../send.ts";

const LOOK_MS = 5000;
const PER_PAGE = 200;
/** Ledgers to look back at the first start, about two minutes. */
const BACK = 24;
/** After so many seconds Stellar takes an offer no more. */
const OFFER_S = 30;
const LEAST = 100n * TOKEN;
/** So many players it knows the last offer of. One it has forgotten costs one call more. */
const KNOWN = 10_000;
/** So often it tries for one of them at once, and then once in this long until it is through. */
const TRIES = 5;
const LATER_MS = 60_000;

interface Saved {
  stellar: string;
  /** All commits up to here are done with. */
  cursor?: string;
  /** But for these, whose offers failed. */
  later?: string[];
}

export async function startTable({ status }: Pick<Flyby, "status">, home: string, file: string, report: (event: object) => void, signs: Signs = silent) {
  const saved = load<Saved>(file, () => ({ stellar: Keypair.random().secret() }));
  const { network, hub, operator } = status;
  const key = Keypair.fromSecret(saved.stellar), me = key.publicKey();
  const server = openRpc(network);
  const [mine, open] = [new Home({ ...clientOptions(network, key), contractId: home }), new Home({ ...readOptions(network), contractId: home })];
  const topics = [openHub(network, hub).spec.eventTopicFilter("Committed", { operator, app: home })];
  const asked = { filters: [{ type: "contract" as const, contractIds: [hub], topics }], limit: PER_PAGE };
  await server.getAccount(me).catch(() => friendbot(network, me));

  let { cursor } = saved;
  /** Whose record was committed before the last look. A server that is behind may not have shown it yet, so it is read twice. */
  let before = new Set<string>();
  const offered = new Map<string, number>();

  async function committed() {
    const who = new Set<string>();
    for (;;) {
      const page = await server.getEvents(cursor ? { ...asked, cursor } : { ...asked, startLedger: Math.max(1, (await server.getLatestLedger()).sequence - BACK) });
      for (const { value } of page.events) {
        const { key, released } = scValToNative(value);
        // One that comes home is put into the table on its way.
        if (!released) who.add(Address.fromScVal(xdr.ScVal.fromXdr(key)).toString());
      }
      ({ cursor } = page);
      if (page.events.length < PER_PAGE) return who;
    }
  }

  async function offer(who: string) {
    const { best } = (await open.score({ user: who })).result.unwrap();
    if (best <= (offered.get(who) ?? 0)) return;
    await refill(network, me, LEAST);
    const late = await lateBy(server);
    (await send(await mine.offer({ who }, { timeoutInSeconds: OFFER_S + Math.min(OFFER_S, late) }))).unwrap();
    offered.delete(who);
    offered.set(who, best);
    if (offered.size > KNOWN) offered.delete(offered.keys().next().value!);
    report({ kind: "offered", who, best });
  }

  /** Whom it still has to look at, and how often it may. */
  const due = new Map<string, number>();
  const later = new Set(saved.later);
  let since = performance.now(), kept = since;
  async function look() {
    // What came before this was read by the last look, and is read once more now.
    const twice = cursor;
    const now = await committed().catch((e) => {
      // It was away for longer than Stellar's server remembers.
      if (/ledger range/.test(String(e?.message))) cursor = undefined;
      throw e;
    });
    for (const who of [...before, ...now]) due.set(who, TRIES);
    before = now;
    if (performance.now() - since > LATER_MS) {
      since = performance.now();
      for (const who of later) if (!due.has(who)) due.set(who, 1);
    }
    const isIdle = !due.size;
    // A copy, as one that is put back waits for the next look.
    for (const [who, tries] of [...due]) {
      due.delete(who);
      await offer(who).then(() => later.delete(who), (e) => {
        report({ kind: "warning", who, why: String(e?.message ?? e) });
        if (tries > 1) due.set(who, tries - 1);
        else later.add(who);
        if (later.size > KNOWN) later.delete(later.values().next().value!);
      });
    }
    // Now and then also while nothing happens, or Stellar's server would forget the place.
    if (due.size || !twice || (isIdle && performance.now() - kept < LATER_MS)) return;
    kept = performance.now();
    saved.cursor = twice;
    saved.later = [...later];
    save(file, saved);
  }

  let timer: ReturnType<typeof setTimeout> | undefined, isOver = false;
  const again = () => look().then(() => signs.went("look", true), (e) => {
    signs.went("look", false);
    report({ kind: "warning", why: String(e?.message ?? e) });
  }).finally(() => {
    signs.alive();
    if (!isOver) timer = setTimeout(again, LOOK_MS);
  });
  void again();
  return () => {
    isOver = true;
    clearTimeout(timer);
  };
}
