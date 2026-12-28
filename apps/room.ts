// Opens the one room of a game whose best players are kept on Stellar: deploys both halves once and lends the
// standings to the session. The half on Stellar only keeps the standings, so every such game deploys the same one.

import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { clientOptions, deploy, engineAddress, type Flyby, lasting, openHub, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { Client as Standings } from "@flyby/sdk/bindings/stellar/standings/index.js";
import { toBase58 } from "@thruputchain/client";
import { sameCode } from "./saved.ts";

export const WASM = new URL("../contracts/stellar/flyby_standings.wasm", import.meta.url);

export interface Room {
  stellar: string;
  engine: string;
  bots: string[];
  funded?: boolean;
  home?: string;
  app?: string;
  /** What it was made from: see `sameCode`. */
  hash?: string;
}

type Start = NonNullable<Parameters<typeof deploy>[3]>;

export async function openRoom(
  flyby: Flyby,
  saved: Room,
  store: () => void,
  report: (event: Record<string, unknown>) => void,
  /** `more`: contracts on Stellar that its page also needs to be the newest. */
  game: { code: URL; more?: URL[]; start: (home: ReturnType<typeof toEngine>) => Start | Promise<Start> },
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
  sameCode(saved, [game.code, ...(game.more ?? [])].map((file) => readFileSync(file)), report);
  if (!saved.home) {
    const wasmHash = await uploadCode(network, owner, readFileSync(WASM));
    const made = await Standings.deploy({ hub, host: owner.publicKey() }, { ...options, wasmHash });
    saved.home = (await made.signAndSend()).result.options.contractId;
    store();
    report({ kind: "deployed", home: saved.home });
  }
  if (!saved.app) {
    const app = await deploy(wallet, readFileSync(game.code), 50n * TOKEN, await game.start(toEngine(saved.home)));
    await lasting(flyby);
    saved.app = toBase58(app);
    store();
    report({ kind: "deployed", app: saved.app });
  }
  // Looked at on every start: if the session was silent for an hour, the room may have been taken home.
  const home = new Standings({ ...options, contractId: saved.home });
  const engine_app = Buffer.from(engineAddress(saved.app));
  const look = () => openHub(network, hub, owner).record({ app: saved.home!, key: Buffer.from("room") });
  let record = await look();
  // It is home already or on its way, and nobody could play for long.
  if (flyby.status.closing && (!record.result || record.result.rollback_from)) return { home: saved.home, app: saved.app, code: saved.hash };
  // It was asked back, and the session lets it go any moment. Until then no other can be opened.
  for (let i = 0; record.result?.rollback_from; i++) {
    if (i > 60) throw new Error("The room is still on its way home");
    await sleep(2000);
    record = await look();
  }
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

/** Asks for the room back from a session that is about to end. Tells whether it still had to be asked. */
export async function closeRoom({ status: { network, hub } }: Pick<Flyby, "status">, { stellar, home }: Room) {
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(stellar, "hex"));
  const { result: record } = await openHub(network, hub, owner).record({ app: home!, key: Buffer.from("room") });
  if (!record || record.rollback_from) return false;
  await (await new Standings({ ...clientOptions(network, owner), contractId: home! }).close()).signAndSend();
  return true;
}
