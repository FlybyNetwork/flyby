// Runs an Overgrow room through a public Flyby gateway: deploys the game on
// both sides once and opens its room. After that the game needs no host; this
// only adds a few computer players while a person is playing.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { clientOptions, deploy, engineAddress, type Flyby, gas, lasting, openHub, toEngine, TOKEN } from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { Client as StellarOvergrow } from "@flyby/sdk/bindings/stellar/overgrow/index.js";
import { toBase58 } from "@thruputchain/client";
import { uploadCode } from "../../../gateway/src/stellar.ts";
import { load, sameCode, save } from "../../saved.ts";
import { around, type Board, Gardener, type Players, ROUND, SEED_MS, SIDE, watch } from "../src/garden.ts";
import { Overgrow } from "../src/overgrow.ts";

const CODE = new URL("../../../contracts/engine/overgrow.rv32a", import.meta.url);
const WASM = new URL("../../../contracts/stellar/flyby_overgrow.wasm", import.meta.url);
/** Bots fill the garden up to this many players. */
const COMPANY = 4;

interface Saved {
  stellar: string;
  engine: string;
  bots: string[];
  funded?: boolean;
  home?: string;
  app?: string;
  /** What both were made from. */
  hash?: string;
}

export async function startHost(
  flyby: Flyby,
  file: string,
  report: (event: Record<string, unknown>) => void,
) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Saved>(file, () => ({
    stellar: seed(),
    engine: seed(),
    bots: [seed(), seed(), seed()],
  }));
  const { home, app } = await setUp(flyby, saved, () => save(file, saved), report);

  const bots = saved.bots.map((key) => new Gardener(flyby, app, Buffer.from(key, "hex")));
  const names = bots.map((b) => b.name);
  let players: Players = [];
  const busy = new Set<string>();
  const next = new Map<string, number>();

  /** One attempt at a time for each bot; a refused one is simply made again. */
  async function act(bot: Gardener, work: Promise<unknown>) {
    busy.add(bot.name);
    try {
      await work;
    } catch (e) {
      report({ kind: "retrying", bot: bot.name, why: e instanceof Error ? e.message : String(e) });
    } finally {
      next.set(bot.name, Date.now() + SEED_MS + Math.random() * 1500);
      busy.delete(bot.name);
    }
  }

  function play(board: Board) {
    const people = players.filter((p) => p && !names.includes(p)).length;
    if (!people) return;
    const wanted = Math.max(0, COMPANY - people);
    bots.slice(0, wanted).forEach((bot, i) => {
      if (busy.has(bot.name) || (next.get(bot.name) ?? 0) > Date.now()) return;
      const seat = players.indexOf(bot.name);
      if (seat < 0) {
        const free = players.flatMap((p, n) => (p ? [] : [n]));
        // From the far end, each its own, away from where people sit down.
        const mine = free.at(-1 - i);
        if (mine !== undefined) void act(bot, bot.join(mine));
      } else if (board.step < ROUND - 2) {
        void act(bot, bot.plant(seat, choose(board.cells, seat)));
      }
    });
  }

  const stop = watch(flyby, engineAddress(app), {
    grow: play,
    seats: (now) => {
      players = now;
    },
  });
  return { app, home, bots: names, stop };
}

/** The best of a few random spots: near its own plants, and full of others'. */
function choose(cells: Uint8Array, seat: number) {
  const spot = () => Math.floor(Math.random() * SIDE * SIDE);
  const worth = (cell: number) => {
    const near = around(cell, 2).map((c) => cells[c]);
    const own = near.filter((plant) => plant === seat + 1).length;
    return own > 5 ? near.length - own : 0;
  };
  return Array.from({ length: 12 }, spot).reduce((a, b) => (worth(b) > worth(a) ? b : a));
}

async function setUp(
  flyby: Flyby,
  saved: Saved,
  store: () => void,
  report: (event: Record<string, unknown>) => void,
) {
  const { network, hub, operator, port, tasks, random } = flyby.status;
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));
  const options = clientOptions(network, owner);
  if (!saved.funded) {
    await flyby.faucet(wallet.account.address, owner.publicKey());
    for (const key of saved.bots) {
      await flyby.faucet(flyby.wallet(Buffer.from(key, "hex")).account.address);
    }
    await lasting(flyby);
    saved.funded = true;
    store();
  }
  sameCode(saved, [readFileSync(CODE), readFileSync(WASM)], report);
  if (!saved.home) {
    const wasmHash = await uploadCode(network, owner, "flyby_overgrow");
    const made = await StellarOvergrow.deploy(
      { hub, host: owner.publicKey() },
      { ...options, wasmHash },
    );
    saved.home = (await made.signAndSend()).result.options.contractId;
    store();
    report({ kind: "deployed", home: saved.home });
  }
  if (!saved.app) {
    const config = {
      port: engineAddress(port),
      home: toEngine(saved.home),
      tasks: engineAddress(tasks),
      random: engineAddress(random),
    };
    const app = await deploy(wallet, readFileSync(CODE), 50n * TOKEN, (at) =>
      Overgrow.v0_1.initialize.invocation(at, gas(), { config }),
    );
    await lasting(flyby);
    saved.app = toBase58(app);
    store();
    report({ kind: "deployed", app: saved.app });
  }
  // Looked at on every start: if the session was silent for an hour, the room may have been taken home.
  const home = new StellarOvergrow({ ...options, contractId: saved.home });
  const engine_app = Buffer.from(engineAddress(saved.app));
  const record = await openHub(network, hub, owner).record({ app: saved.home, key: Buffer.from("room") });
  const delegation =
    record.result?.delegation ??
    (await (await home.open({ operator, engine_app })).signAndSend()).result.unwrap();
  const ask = { client: flyby.client, address: engineAddress(port), args: { delegation } };
  for (let i = 0; !(await FlybyPort.v0_1.delegation.view(ask)).value; i++) {
    if (i > 600) throw new Error("The room did not reach the session");
    await sleep(100);
  }
  if (!record.result) report({ kind: "opened", delegation: Number(delegation) });
  return { home: saved.home, app: saved.app };
}
