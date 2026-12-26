// Opens the one room of a game whose best players are kept on Stellar: deploys both halves once and lends the
// standings to the session. The half on Stellar only keeps the standings, so every such game deploys the same one.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { clientOptions, deploy, engineAddress, type Flyby, lasting, openHub, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { Client as Standings } from "@flyby/sdk/bindings/stellar/overgrow/index.js";
import { toBase58 } from "@thruputchain/client";
import { sameCode } from "./saved.ts";

const WASM = new URL("../contracts/stellar/flyby_overgrow.wasm", import.meta.url);

export interface Room {
  stellar: string;
  engine: string;
  bots: string[];
  funded?: boolean;
  home?: string;
  app?: string;
  /** What both were made from. */
  hash?: string;
  /** What the game's own contract was made from. */
  contract?: string;
}

type Start = NonNullable<Parameters<typeof deploy>[3]>;

export async function openRoom(
  flyby: Flyby,
  saved: Room,
  store: () => void,
  report: (event: Record<string, unknown>) => void,
  game: { code: URL; start: (home: ReturnType<typeof toEngine>) => Start },
) {
  const { network, hub, operator, port } = flyby.status;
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
  const contract = createHash("sha256").update(readFileSync(game.code)).digest("hex");
  // `refuses`: the game's own contract is another one, not just the one that keeps the standings.
  sameCode(saved, [readFileSync(game.code), readFileSync(WASM)], (event) => report({ ...event, refuses: saved.contract !== contract }));
  if (!saved.home) {
    const wasmHash = await uploadCode(network, owner, readFileSync(WASM));
    const made = await Standings.deploy({ hub, host: owner.publicKey() }, { ...options, wasmHash });
    saved.home = (await made.signAndSend()).result.options.contractId;
    store();
    report({ kind: "deployed", home: saved.home });
  }
  if (!saved.app) {
    const app = await deploy(wallet, readFileSync(game.code), 50n * TOKEN, game.start(toEngine(saved.home)));
    await lasting(flyby);
    saved.contract = contract;
    saved.app = toBase58(app);
    store();
    report({ kind: "deployed", app: saved.app });
  }
  // Looked at on every start: if the session was silent for an hour, the room may have been taken home.
  const home = new Standings({ ...options, contractId: saved.home });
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
  return { home: saved.home, app: saved.app, code: saved.hash };
}
