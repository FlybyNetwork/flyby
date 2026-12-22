// Carries records and tokens between the hub on Stellar and one engine.
//
// Both directions can be stopped and repeated at any point. The engine's port
// takes each arrival once and in order, and the hub takes each commit once and
// pays only what a total adds, so the chains themselves say what is still due.

import { setTimeout as sleep } from "node:timers/promises";
import { type contract, type Keypair, rpc } from "@stellar/stellar-sdk";
import {
  type ContractAddress,
  type Invocation,
  isThruputError,
  toBase58,
} from "@thruputchain/client";
import { FlybyApp } from "@flyby/sdk/bindings/flyby_counter.ts";
import { flyby_engine, FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { flyby_engine as token_events } from "@flyby/sdk/bindings/flyby_token.ts";
import type { Client as Hub, ContractEvent } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { type Client, fromEngine, gas, run, toEngine, type Wallet } from "@flyby/sdk";
import {
  type Bundle,
  type CashOut,
  signBundle,
  signCashOut,
} from "./stellar.ts";

const FEE = { fee: "100000" };

export interface Token {
  stellar: string;
  engine: ContractAddress;
}

/** How far each side has been read. */
export interface Progress {
  /** First Stellar ledger to read when there is no cursor yet. */
  ledger: number;
  cursor?: string;
  /** Next engine block to read. */
  block: bigint;
}

export type BridgeEvent =
  | { kind: "arrived"; arrival: bigint; refused?: string }
  | { kind: "credited"; arrival: bigint; player: string; token: string; amount: bigint }
  | { kind: "committed"; app: string; bundle: Bundle; hash: string; withoutActions: boolean }
  | { kind: "paid"; out: CashOut; hash: string }
  | { kind: "stuck"; what: string; why: string }
  | { kind: "retrying"; what: string; why: string };

export interface BridgeOptions {
  stellar: rpc.Server;
  /** Pays as the operator's owner, which alone may commit. */
  hub: Hub;
  /** Pays for cash-outs, so they do not queue behind commits. */
  payer: Hub;
  signer: Keypair;
  operator: number;
  client: Client;
  wallet: Wallet;
  port: ContractAddress;
  tokens: Token[];
  progress: Progress;
  save: (progress: Progress) => void;
  report: (event: BridgeEvent) => void;
}

/** The chain ran the call and said no; sending it again would not help. */
class Refused extends Error {}

export function startBridge(options: BridgeOptions) {
  const stop = new AbortController();
  const bridge = new Bridge(options);
  const loop = async (what: string, everyMs: number, step: () => Promise<void>) => {
    while (!stop.signal.aborted) {
      try {
        await step();
      } catch (e) {
        options.report({ kind: "retrying", what, why: message(e) });
        await sleep(1000);
      }
      await sleep(everyMs);
    }
  };
  const loops = [
    loop("Stellar to engine", 500, () => bridge.bringIn()),
    loop("engine to Stellar", 100, () => bridge.sendHome()),
  ];
  return async () => {
    stop.abort();
    await Promise.all(loops);
  };
}

class Bridge {
  private readonly o: BridgeOptions;
  private readonly progress: Progress;

  constructor(options: BridgeOptions) {
    this.o = options;
    this.progress = { ...options.progress };
  }

  private advance(change: Partial<Progress>) {
    Object.assign(this.progress, change);
    this.o.save({ ...this.progress });
  }

  // Stellar to engine

  async bringIn() {
    const { stellar, hub, operator } = this.o;
    const topics = ["Delegated", "Deposited", "UndelegationRequested", "RolledBack"].map((name) =>
      hub.spec.eventTopicFilter(name, { operator }),
    );
    const filters: rpc.Api.EventFilter[] = [
      { type: "contract", contractIds: [hub.options.contractId], topics },
    ];
    const { cursor, ledger } = this.progress;
    const page = await stellar.getEvents(
      cursor ? { filters, cursor, limit: 100 } : { filters, startLedger: ledger, limit: 100 },
    );
    for (const { topic, value } of page.events) {
      const event = hub.parseEvent(topic, value);
      if (event) await this.take(event);
    }
    if (page.cursor !== cursor) this.advance({ cursor: page.cursor });
  }

  private async take({ name, data }: ContractEvent) {
    const { port, tokens, report } = this.o;
    if (name === "Delegated") {
      const arrival = data.arrival!;
      const app = toEngine(data.app);
      const [key, state] = [data.key!, data.state!];
      const receive = FlybyPort.v0_1.receive.invocation(port, gas(), {
        arrival,
        engineApp: data.engine_app! as ContractAddress,
        app,
        key,
        state,
        data: data.data!,
      });
      const refuse = FlybyPort.v0_1.refuse.invocation(port, gas(), { arrival, app, key, state });
      await this.arrive(arrival, async () => {
        const refused = await this.call(receive);
        if (refused) await this.must(refuse);
        report({ kind: "arrived", arrival, refused });
      });
    } else if (name === "Deposited") {
      const arrival = data.arrival!;
      const { token, player, amount } = data;
      const credit = FlybyPort.v0_1.credit.invocation(port, gas(), {
        arrival,
        stellar: toEngine(token),
        player: player! as ContractAddress,
        amount: amount!,
      });
      await this.arrive(arrival, async () => {
        if (!tokens.some((t) => t.stellar === token)) throw new Error(`Unknown token ${token}`);
        await this.must(credit);
        report({ kind: "credited", arrival, player: toBase58(player!), token, amount: amount! });
      });
    } else if (name === "UndelegationRequested" || name === "RolledBack") {
      await this.release(data.delegation!);
    }
  }

  /** Runs `step` only when `arrival` is the next one due, and never skips one. */
  private async arrive(arrival: bigint, step: () => Promise<void>) {
    const { client, port } = this.o;
    const due = () => FlybyPort.v0_1.nextArrival.view({ client, address: port });
    let next = await due();
    // A view can be a block behind the arrival just taken.
    for (let i = 0; arrival > next.value && i < 20; i++) {
      await sleep(5);
      next = await due();
    }
    if (arrival < next.value) return;
    if (arrival > next.value) throw new Error(`Arrival ${next.value} is missing`);
    await step();
  }

  private async release(delegation: bigint) {
    const { client, port, report } = this.o;
    const held = await FlybyPort.v0_1.delegation.view({
      client,
      address: port,
      args: { delegation },
    });
    if (!held.value) return;
    const ask = FlybyApp.v0_1.flybyRelease.invocation(held.value.engine_app, gas(), { delegation });
    const refused = await this.call(ask);
    if (refused) report({ kind: "stuck", what: `release of ${delegation}`, why: refused });
  }

  /** Returns why the engine refused the call, or nothing when it went through. */
  private async call(invocation: Invocation) {
    try {
      await run(this.o.wallet, invocation);
    } catch (e) {
      if (isThruputError(e) && e.transaction?.outcome === "failed") return message(e);
      throw e;
    }
  }

  private async must(invocation: Invocation) {
    const refused = await this.call(invocation);
    if (refused) throw new Error(refused);
  }

  // Engine to Stellar

  async sendHome() {
    const { client, port, tokens } = this.o;
    const filters = [port, ...tokens.map((t) => t.engine)].map((a) => ({ addresses: [a] }));
    const bundles = new Map<string, Bundle>();
    const exits = new Map<string, CashOut>();
    let seen: bigint | undefined;
    let cursor: string | null = null;
    // Read to the end first: one transaction's events can span two pages.
    do {
      const page = await client.getEvents(
        cursor
          ? { filters, cursor }
          : {
              filters,
              start: {
                order: "ascending",
                anchor: { kind: "atHeight", blockHeight: this.progress.block },
              },
            },
      );
      for (const { event, transactionHash } of page.events) {
        const from = toBase58(event.address);
        const token = tokens.find((t) => toBase58(t.engine) === from);
        if (token) addExit(exits, token.stellar, event);
        else addToBundle(bundles, toBase58(transactionHash), event);
      }
      seen ??= page.latestIndexedBlockHeight;
      cursor = page.nextCursor;
    } while (cursor);

    await Promise.all([
      inOrder(bundles.values(), (b) => this.commit(b)),
      inOrder(exits.values(), (e) => this.pay(e)),
    ]);
    if (seen >= this.progress.block) this.advance({ block: seen + 1n });
  }

  private async commit(bundle: Bundle) {
    const { hub, operator, signer, report } = this.o;
    const { app, commits } = bundle;
    const first = commits[0];
    if (!first) {
      report({ kind: "stuck", what: `actions of ${app}`, why: "sent without a commit" });
      return;
    }
    const due = async () => {
      const { result: record } = await hub.record({ app, key: first.key });
      return record?.delegation === first.delegation && record.commits < first.number;
    };
    // An action too heavy for Stellar must not hold the state back, so the
    // last try goes without them.
    const tries = [bundle, bundle, { ...bundle, actions: [] }];
    let why = "";
    for (const [i, b] of tries.entries()) {
      if (!(await due())) return;
      try {
        const signatures = signBundle(hub, operator, b, signer);
        const hash = await submit(await hub.commit({ operator, ...b, signatures }, FEE));
        const withoutActions = b.actions.length < bundle.actions.length;
        report({ kind: "committed", app, bundle: b, hash, withoutActions });
        return;
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        why = e.message;
      }
      if (i === 1 && bundle.actions.length === 0) break;
    }
    report({ kind: "stuck", what: `commit ${first.number} of ${app}`, why });
  }

  private async pay(out: CashOut) {
    const { payer, operator, signer, report } = this.o;
    const { token, player, to, total } = out;
    const { result: paid } = await payer.paid({ operator, token, player, to });
    if (paid >= total) return;
    try {
      const signatures = signCashOut(payer, operator, out, signer);
      const hash = await submit(await payer.cash_out({ operator, ...out, signatures }, FEE));
      report({ kind: "paid", out, hash });
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      report({ kind: "stuck", what: `cash-out to ${to}`, why: e.message });
    }
  }
}

type EngineEvent = { topics: Uint8Array[]; data: Uint8Array };

function addToBundle(bundles: Map<string, Bundle>, transaction: string, event: EngineEvent) {
  const commit = flyby_engine.v0_1.CommitEvent.decode(event);
  const action = commit ? null : flyby_engine.v0_1.ActionEvent.decode(event);
  const found = commit ?? action;
  if (!found) return;
  const app = fromEngine(found.fields.app);
  const id = `${transaction} ${app}`;
  const bundle = bundles.get(id) ?? { app, commits: [], actions: [] };
  bundles.set(id, bundle);
  if (commit) {
    const { key, number, state, release } = commit.fields;
    const { delegation } = commit.topics;
    bundle.commits.push({ key, delegation, number, state, release });
  } else if (action) {
    const { contract, data } = action.fields;
    bundle.actions.push({ contract: fromEngine(contract), data });
  }
}

/** Totals only grow, so the last one covers every exit before it. */
function addExit(exits: Map<string, CashOut>, token: string, event: EngineEvent) {
  const exit = token_events.v0_1.ExitEvent.decode(event);
  if (!exit) return;
  const { player } = exit.topics;
  const to = fromEngine(exit.fields.to);
  const id = `${token} ${toBase58(player)} ${to}`;
  const before = exits.get(id)?.total ?? 0n;
  const total = exit.fields.total > before ? exit.fields.total : before;
  exits.set(id, { token, player, to, total });
}

async function inOrder<T>(items: Iterable<T>, step: (item: T) => Promise<void>) {
  for (const item of items) await step(item);
}

/** Signs, sends and waits; returns the transaction hash. */
async function submit<T>(tx: contract.AssembledTransaction<T>) {
  if (tx.simulation && rpc.Api.isSimulationError(tx.simulation)) {
    throw new Refused(tx.simulation.error);
  }
  const sent = await tx.signAndSend();
  const { getTransactionResponse: done, sendTransactionResponse } = sent;
  if (done?.status === rpc.Api.GetTransactionStatus.FAILED) {
    throw new Refused(`Transaction ${done.txHash} failed`);
  }
  if (done?.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`Transaction ${sendTransactionResponse?.hash} is not confirmed`);
  }
  return done.txHash;
}

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
