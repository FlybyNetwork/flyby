// What came to a session while it was off for longer than Stellar's servers keep events, by what the hub itself still says.

import type { ContractAddress } from "@thruputchain/client";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import type { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { type Client, fromEngine } from "@flyby/sdk";
import type { Progress } from "./bridge.ts";
import { lacksCall } from "./stellar.ts";
import { groups } from "./tail.ts";

/** How many are asked about at once. */
const AT_ONCE = 20;

/** As the hub's events have it. `Gone` is a record that came and that its app has taken back since. */
export type Missed =
  | { name: "Deposited"; data: { arrival: bigint; token: string; player: Uint8Array; amount: bigint } }
  | { name: "Delegated"; data: { arrival: bigint; app: string; key: Uint8Array; engine_app: Uint8Array; state: Uint8Array; data: Uint8Array } }
  | { name: "Gone"; data: { arrival: bigint } }
  | { name: "RolledBack" | "UndelegationRequested"; data: { delegation: bigint; app: string; key: Uint8Array } };

/** Its hub is from before hubs kept what arrived. */
export class Unknown extends Error {}

/** Everything of the time before `ledger`, in an order that can be taken in. Events are to be read from there on. */
export async function whatCame(o: {
  hub: Pick<Hub, "operator" | "record" | "arrival" | "taken_back">;
  operator: number;
  client: Client;
  port: ContractAddress;
  progress: Pick<Progress, "offers" | "bundles" | "missedFrom">;
}): Promise<{ events: Missed[]; ledger: number; from: bigint }> {
  const { hub, operator, client, port, progress } = o;
  const first = await hub.operator({ operator });
  const { arrivals } = first.result.unwrap();
  const ledger = first.simulation!.latestLedger;
  /** One of several servers can be behind the one that was asked first. */
  const read = async <T>(ask: Promise<{ result: T; simulation?: { latestLedger: number } }>) => {
    const { result, simulation } = await ask;
    if (simulation!.latestLedger < ledger) throw new Error("Stellar's server is behind");
    return result;
  };
  const from = progress.missedFrom ?? (await FlybyPort.v0_1.nextArrival.view({ client, address: port })).value;
  const count = (from: bigint, to: bigint) => Array.from({ length: Math.max(0, Number(to - from) + 1) }, (_, i) => from + BigInt(i));
  const each = async <A, B>(all: A[], ask: (one: A) => Promise<B[]>) => {
    const found: B[] = [];
    for (const some of groups(all, AT_ONCE)) found.push(...(await Promise.all(some.map(ask))).flat());
    return found;
  };

  /** Those that the session has, is still to offer to an app, or has given back in a commit that waits. */
  const had = new Map<bigint, { app: string; key: Uint8Array }>();
  await each(count(1n, from - 1n), async (delegation) => {
    const { value } = await FlybyPort.v0_1.delegation.view({ client, address: port, args: { delegation } });
    if (value) had.set(delegation, { app: fromEngine(value.app), key: value.key });
    return [];
  });
  for (const { arrival, app, key } of progress.offers) had.set(arrival, { app, key });
  for (const { app, commits } of progress.bundles) for (const { delegation, key } of commits) had.set(delegation, { app, key });

  const before = await each([...had], async ([delegation, { app, key }]): Promise<Missed[]> => {
    const record = await read(hub.record({ app, key: Buffer.from(key) }));
    const data = { delegation, app, key };
    if (record?.delegation === delegation && record.operator === operator) {
      return record.rollback_from === undefined ? [] : [{ name: "UndelegationRequested", data }];
    }
    const isTaken = await read(hub.taken_back({ operator, delegation })).catch((e) => {
      if (!lacksCall(e)) throw e;
      // Dropping an action that had its turn does no harm, and running one for a record that was taken back does.
      return true;
    });
    return isTaken ? [{ name: "RolledBack", data }] : [];
  });

  const after = await each(count(from, arrivals), async (arrival): Promise<Missed[]> => {
    const kept = await read(hub.arrival({ operator, number: arrival })).catch((e) => {
      if (!lacksCall(e)) throw e;
    });
    if (!kept) {
      throw new Unknown(`${arrivals - from + 1n} deposits and records came while it was off, from number ${from} on, and its hub is from before hubs kept what they were`);
    }
    if (kept.tag === "Deposit") {
      const [token, player, amount] = kept.values;
      return [{ name: "Deposited", data: { arrival, token, player, amount } }];
    }
    const [app, key, engine_app, , data] = kept.values;
    const record = await read(hub.record({ app, key: Buffer.from(key) }));
    if (record?.delegation !== arrival || record.operator !== operator) return [{ name: "Gone", data: { arrival } }];
    return [
      { name: "Delegated", data: { arrival, app, key, engine_app, state: record.state, data } },
      ...(record.rollback_from === undefined ? [] : [{ name: "UndelegationRequested", data: { delegation: arrival, app, key } } as const]),
    ];
  });
  return { events: [...before, ...after], ledger, from };
}
