import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_port.ts";
import { flyby_engine as token_events } from "@flyby/sdk/bindings/flyby_token.ts";
import { fromEngine } from "@flyby/sdk";
import type { CashOut, Queued } from "./stellar.ts";
import { allOf, type EngineEvent } from "./tail.ts";

export interface Token {
  stellar: string;
  engine: ContractAddress;
}

/** The events that `sentIn` needs. Anyone can fill a token with transfers for nothing. */
export function toStellar(port: ContractAddress, tokens: Token[], ...more: { signature: Uint8Array }[]) {
  const topic0 = [token_events.v0_1.ExitEvent, ...more].map((e) => e.signature);
  return [{ addresses: [port] }, ...allOf(tokens.map((t) => t.engine)).map((f) => ({ ...f, topics: { topic0 } }))];
}

/** What the port and the tokens sent to Stellar, out of all their events of some blocks. */
export function sentIn(events: EngineEvent[], tokens: Token[]) {
  const bundles = new Map<string, Queued>();
  const parts = new Map<string, Uint8Array[]>();
  const turns = new Map<string, bigint>();
  const exits: CashOut[] = [];
  for (const e of events) {
    const token = tokens.find((t) => toBase58(t.engine) === toBase58(e.event.address));
    if (token) {
      const exit = token_events.v0_1.ExitEvent.decode(e.event);
      if (!exit) continue;
      const { to, total, amount } = exit.fields;
      const { player } = exit.topics;
      exits.push({ token: token.stellar, player, to: fromEngine(to), total, amount });
    } else {
      addToBundle(bundles, parts, turns, e);
    }
  }
  return { bundles: [...bundles.values()], exits };
}

function addToBundle(
  bundles: Map<string, Queued>,
  parts: Map<string, Uint8Array[]>,
  turns: Map<string, bigint>,
  { event, blockHeight, transactionHash }: EngineEvent,
) {
  const { StateEvent, CommitEvent, ActionEvent } = flyby_engine.v0_1;
  const transaction = toBase58(transactionHash);
  const part = StateEvent.decode(event);
  if (part) {
    const id = `${transaction} ${part.topics.delegation}`;
    parts.set(id, [...(parts.get(id) ?? []), part.fields.part]);
    return;
  }
  const commit = CommitEvent.decode(event);
  const action = commit ? null : ActionEvent.decode(event);
  const found = commit ?? action;
  if (!found) return;
  const app = fromEngine(found.fields.app);
  const id = `${transaction} ${app}`;
  const bundle = bundles.get(id) ?? { app, commits: [], actions: [], block: blockHeight };
  bundles.set(id, bundle);
  if (commit) {
    const { key, number, release } = commit.fields;
    const { delegation } = commit.topics;
    const before = `${transaction} ${delegation}`;
    const state = Buffer.concat([...(parts.get(before) ?? []), commit.fields.state]);
    parts.delete(before);
    bundle.commits.push({ key, delegation, number, state, release });
  } else if (action) {
    const { contract, data } = action.fields;
    // Its place on the engine, so that reading it again gives it the same number.
    const inBlock = `${blockHeight} ${app}`;
    const turn = turns.get(inBlock) ?? 0n;
    turns.set(inBlock, turn + 1n);
    const number = (blockHeight << 20n) + turn;
    const { delegation } = action.topics;
    bundle.actions.push({ delegation, number, contract: fromEngine(contract), data });
  }
}
