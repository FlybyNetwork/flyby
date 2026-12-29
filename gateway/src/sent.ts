import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_port.ts";
import { flyby_engine as token_events, thruput_erc20_if } from "@flyby/sdk/bindings/flyby_token.ts";
import { type Client, fromEngine, standIn } from "@flyby/sdk";
import type { CashOut, Queued } from "./stellar.ts";
import { allOf, type EngineEvent, groups, PER_FILTER, readEvents } from "./tail.ts";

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

/** Receivers that are looked up with one question. */
const AT_ONCE = 5;

/** The same with whoever paid them by `pay_out`, for which the exit names only the receiver. The token tells it by the transfer right before.
 * The exits are those of the blocks `from` up to and including `upTo`. */
export async function withPayers(client: Client, tokens: Token[], exits: CashOut[], from: bigint, upTo: bigint) {
  const id = ({ token, player, total }: Pick<CashOut, "token" | "player" | "total">) => `${token} ${toBase58(player as ContractAddress)} ${total}`;
  const receivers = new Map(exits.flatMap(({ player, to }) => {
    const one = standIn(to);
    return Buffer.from(one).equals(player) ? [[toBase58(one), one] as const] : [];
  }));
  const { TransferEvent } = thruput_erc20_if.v0_1.events, { ExitEvent } = token_events.v0_1;
  const payers = new Map<string, Uint8Array>();
  for (const [first, ...rest] of groups([...receivers.values()], AT_ONCE)) {
    const oneOf = [first!, ...rest] as const;
    const wanted = groups(tokens.map((t) => t.engine), PER_FILTER).flatMap((contracts) => [
      TransferEvent.filter({ addresses: contracts, topics: { to: { oneOf } } }),
      ExitEvent.filter({ addresses: contracts, topics: { player: { oneOf } } }),
    ]);
    const last = new Map<string, Uint8Array>();
    // One read stops after some thousands.
    const events: EngineEvent[] = [];
    for (let next = from; next <= upTo; ) {
      const read = await readEvents(client, wanted, next);
      if (read.upTo < next) throw new Error(`The engine is at block ${read.tip}, but was read up to ${upTo}`);
      events.push(...read.events.filter((e) => e.blockHeight <= upTo));
      next = read.upTo + 1n;
    }
    for (const { event } of events) {
      const token = tokens.find((t) => toBase58(t.engine) === toBase58(event.address))!.stellar;
      const transfer = TransferEvent.decode(event), exit = transfer ? null : ExitEvent.decode(event);
      if (transfer) last.set(`${token} ${toBase58(transfer.topics.to)}`, transfer.topics.from);
      const payer = exit && last.get(`${token} ${toBase58(exit.topics.player)}`);
      if (payer) payers.set(id({ token, player: exit.topics.player, total: exit.fields.total }), payer);
    }
  }
  return exits.map((out) => ({ ...out, payer: payers.get(id(out)) }));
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
  const bundle = bundles.get(id) ?? { app, commits: [], actions: [] };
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
