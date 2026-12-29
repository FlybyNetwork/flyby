// What came to a session while it was off for longer than Stellar's servers keep events, by what the hub itself still says.

import { contract } from "@stellar/stellar-sdk";
import type { ContractAddress } from "@thruputchain/client";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import type { Arrival, Client as Hub, Place } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { type Client, fromEngine } from "@flyby/sdk";
import type { Progress } from "./bridge.ts";
import { lacksCall } from "./stellar.ts";
import { groups } from "./tail.ts";

/** How many are asked about at once. */
const AT_ONCE = 20;
/** Notes for one answer. Stellar limits what a call may read. */
const NOTES = 10;
/** After so many questions it says that it is still at it, as whoever starts it takes a long silence for a fault. */
const SAY_EVERY = 200;
type Read = <T>(ask: () => Promise<{ result: T; simulation?: { latestLedger: number } }>) => Promise<T>;

/** As the hub's events have it. `Gone` is a record that came and that its app has taken back since. */
export type Missed =
  | { name: "Deposited"; data: { arrival: bigint; token: string; player: Uint8Array; amount: bigint } }
  | { name: "Delegated"; data: { arrival: bigint; app: string; key: Uint8Array; engine_app: Uint8Array; state: Uint8Array; data: Uint8Array } }
  | { name: "Gone"; data: { arrival: bigint } }
  | { name: "RolledBack" | "UndelegationRequested"; data: { delegation: bigint; app: string; key: Uint8Array } };

/** Whether Stellar's server found an entry only in its archive, and did not read it there. */
export const isArchived = (e: unknown) => e instanceof contract.AssembledTransaction.Errors.ExpiredState;

/** Its hub is from before hubs kept what arrived. */
export class Unknown extends Error {}

/** What the hub noted of every arrival from this one on, by number. Nothing if the hub is from before it kept notes. */
export async function notedSince(hub: Pick<Hub, "newest" | "arrivals">, operator: number, from: bigint, read: Read = async (ask) => (await ask()).result) {
  const found = new Map<bigint, Arrival>();
  let place: Place | null;
  try {
    place = await read(() => hub.newest({ operator }));
  } catch (e) {
    if (lacksCall(e)) return;
    throw e;
  }
  while (place && place.number >= from) {
    const at: Place = place;
    const notes = await read(async () => {
      const answer = await hub.arrivals({ operator, from: at, most: Math.min(NOTES, Number(at.number - from) + 1) });
      if (!answer.result.length) throw new Error(`Stellar's server does not show arrival ${at.number}`);
      return answer;
    });
    for (const { number, brought } of notes) found.set(number, brought);
    place = notes.at(-1)!.before;
  }
  return found;
}

/** Everything in an order that can be taken in, and the ledger from which events are to be read. */
export async function whatCame(o: {
  hub: Pick<Hub, "operator" | "record" | "newest" | "arrivals">;
  operator: number;
  client: Client;
  port: ContractAddress;
  progress: Pick<Progress, "offers" | "delegated">;
  /** Asks until there is an answer. Each question by itself, as thousands in a row would hardly ever all go well. */
  patiently?: <T>(ask: () => Promise<T>) => Promise<T>;
  say?: (text: string) => void;
}): Promise<{ events: Missed[]; ledger: number }> {
  const { hub, operator, client, port, progress, patiently = (ask) => ask(), say } = o;
  let asked = 0;
  const { arrivals, ledger } = await patiently(async () => {
    const { result, simulation } = await hub.operator({ operator });
    return { arrivals: result.unwrap().arrivals, ledger: simulation!.latestLedger };
  });
  const read: Read = (ask) => patiently(async () => {
    if (++asked % SAY_EVERY === 0) say?.(`Still reading what came while this session was off: ${asked.toLocaleString("en")} questions so far`);
    const { result, simulation } = await ask();
    // One of several servers can be behind the one that was asked first.
    if (simulation!.latestLedger < ledger) throw new Error("Stellar's server is behind");
    return result;
  });
  const next = (await FlybyPort.v0_1.nextArrival.view({ client, address: port })).value;
  // The engine counts a record before its app gets it, so it may have counted some that the folder says nothing of.
  // None came before the last one that the folder has. What is taken in or offered twice does no harm.
  const from = progress.delegated < 1n ? 1n : progress.delegated < next ? progress.delegated : next;
  const noted = await notedSince(hub, operator, from, read);
  if (!noted) {
    const missed = arrivals < next ? "" : `: ${arrivals - next + 1n} deposits and records, from number ${next} on`;
    throw new Unknown(`Its hub is from before hubs kept what came, so nobody can tell what did${missed}, nor what apps took back`);
  }
  const each = async <A, B>(all: A[], ask: (one: A) => Promise<B[]>) => {
    const found: B[] = [];
    for (const some of groups(all, AT_ONCE)) found.push(...(await Promise.all(some.map(ask))).flat());
    return found;
  };
  /** What the hub has under a key, if it is still this delegation. */
  const lent = async (delegation: bigint, app: string, key: Uint8Array) => {
    const record = await read(() => hub.record({ app, key: Buffer.from(key) }));
    return record?.delegation === delegation && record.operator === operator ? record : undefined;
  };

  const had = new Map(await each(count(1n, next - 1n), async (delegation) => {
    const { value } = await FlybyPort.v0_1.delegation.view({ client, address: port, args: { delegation } });
    return value ? [[delegation, { app: fromEngine(value.app), key: value.key }] as const] : [];
  }));
  for (const { arrival, app, key } of progress.offers) had.set(arrival, { app, key });
  // Only the engine lets go of a record, so one of these that is not there any more was taken back.
  const before = await each([...had].sort(([a], [b]) => Number(a - b)), async ([delegation, { app, key }]): Promise<Missed[]> => {
    const record = await lent(delegation, app, key);
    if (record && record.rollback_from === undefined) return [];
    return [{ name: record ? "UndelegationRequested" : "RolledBack", data: { delegation, app, key } }];
  });

  const after = await each(count(from, arrivals), async (arrival): Promise<Missed[]> => {
    const kept = noted.get(arrival);
    if (!kept) throw new Error(`The hub has no note of arrival ${arrival}`);
    if (kept.tag === "Deposit") {
      const [token, player, amount] = kept.values;
      return [{ name: "Deposited", data: { arrival, token, player, amount } }];
    }
    const [app, key, engine_app, , data] = kept.values;
    const record = await lent(arrival, app, key);
    if (!record) return [{ name: "Gone", data: { arrival } }];
    return [
      { name: "Delegated", data: { arrival, app, key, engine_app, state: record.state, data } },
      ...(record.rollback_from === undefined ? [] : [{ name: "UndelegationRequested", data: { delegation: arrival, app, key } } as const]),
    ];
  });
  return { events: [...before, ...after], ledger };
}

const count = (from: bigint, to: bigint) => Array.from({ length: Math.max(0, Number(to - from) + 1) }, (_, i) => from + BigInt(i));
