// Puts an app on Stellar and on a session: once per session, and again with --replace when its contracts change.
// Usage, in the app's folder: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { clientOptions, deploy, engineAddress, type Flyby, lasting, openFlyby, openRpc, type run, type StellarNetwork, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { type contract, Keypair, xdr } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { load, save, topUp } from "./saved.ts";
import { isStale } from "./stale.ts";

interface Saved {
  stellar: string;
  engine: string;
  /** Of the contracts that are deployed. */
  hash?: string;
  funded?: boolean;
  home?: string;
  app?: string;
  joined?: boolean;
}

/** What a contract on the session is told about where it runs. */
export interface Place {
  port: ContractAddress;
  tasks: ContractAddress;
  random: ContractAddress;
  /** XLM on the session, and its price. */
  xlm: ContractAddress;
  feed: ContractAddress;
  /** Another of its tokens. */
  token: (symbol: string) => ContractAddress;
  /** The app's contract on Stellar. */
  home: ReturnType<typeof toEngine>;
}

export interface App<Home, More = unknown> {
  /** Its name in contracts/stellar, without the ending, and its file in contracts/engine. */
  stellar: string;
  engine: string;
  Home: {
    new (options: contract.ClientOptions): Home;
    deploy(
      args: { hub: string; owner: string } & More,
      options: ReturnType<typeof clientOptions> & { wasmHash: Uint8Array },
    ): Promise<contract.AssembledTransaction<unknown>>;
  };
  /** What else its contract on Stellar is made with. */
  made?: (network: StellarNetwork, owner: Keypair) => Promise<More>;
  initialize: (at: ContractAddress, place: Place) => Parameters<typeof run>[1];
  /** Whether `join` was done, for one that can be done only once. */
  joined?: (flyby: Flyby, home: string) => Promise<boolean>;
  /** Calls of its contract on the session that bring players' money out. They go on while the session is nearly out of room. */
  waysOut?: { entrypoint: Uint8Array }[];
  /** Other contracts in contracts/stellar whose code the page opens copies of. */
  also?: string[];
  /** Tells the contract on Stellar where its records go. */
  join: (home: Home, session: { operator: number; engine_app: Buffer }) => Promise<contract.AssembledTransaction<unknown>>;
}

const seed = () => randomBytes(32).toString("hex");

const root = new URL("..", import.meta.url);
function fail(why: string): never {
  console.error(why);
  process.exit(1);
}

export async function launch<Home, More>({ stellar, engine, Home, made: madeWith, initialize, joined, waysOut, also = [], join: joinSession }: App<Home, More>) {
  const { values } = parseArgs({
    options: {
      gateway: { type: "string", default: "http://127.0.0.1:8787" },
      dir: { type: "string", default: "data/dev" },
      out: { type: "string", default: "public/app.json" },
      replace: { type: "boolean", default: false },
    },
  });
  const files = [`contracts/engine/${engine}`, `contracts/stellar/${stellar}.wasm`].map((path) => new URL(path, root));
  const name = engine.replace(".rv32a", "");
  const ours = existsSync(new URL(`apps/${name}/contract`, root));
  const build = `Build them first: npm run contracts${ours ? ` -- ${name}` : ""}`;
  if (!files.every((file) => existsSync(file))) fail(`The contracts of ${name} are not built. ${build}`);
  const [code, wasm] = files.map((file) => readFileSync(file)) as [Buffer, Buffer];

  const flyby = await openFlyby(values.gateway, { background: true }).catch((e) => {
    if ((e as { cause?: { code?: string } }).cause?.code !== "ECONNREFUSED") throw e;
    return fail(`No session answers at ${values.gateway}. Start one in another terminal and leave it running: npm start`);
  });
  const { network, hub, operator, port, tasks, random, tokens, feeds } = flyby.status;
  const file = join(values.dir, `app-${port}.json`);
  const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed() }));
  if (ours && isStale(root, name)) {
    const why = `The contracts of ${name} were changed after they were built.`;
    if (values.replace || !saved.app) fail(`${why} ${build}`);
    console.log(`${why} The session goes on with the ones it has.`);
  }
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));

  const hash = createHash("sha256").update(code).update(wasm).digest("hex");
  const old = saved.hash !== hash && saved.app && `${saved.home} on Stellar and ${saved.app} on the session`;
  const stays = !!old && !values.replace;
  if (stays) {
    console.log(`The contracts have changed. Still using ${old}, since they may hold what users left there. Add --replace to deploy the new ones.`);
  } else if (saved.hash !== hash) {
    if (old) console.log(`Replacing ${old}. What users left there stays there.`);
    Object.assign(saved, { hash, home: undefined, app: undefined, joined: undefined });
    save(file, saved);
  }
  if (!saved.app) console.log(`Deploying ${name} to the session and Stellar, which takes about 20 seconds`);
  if (!saved.funded) {
    await flyby.faucet(wallet.account.address, owner.publicKey());
    await lasting(flyby);
    saved.funded = true;
    save(file, saved);
  }
  // Each contract it deploys takes 10 of its tokens along.
  await topUp(flyby, wallet.account.address);
  if (!saved.home) {
    const wasmHash = await uploadCode(network, owner, wasm);
    const made = await Home.deploy({ hub, owner: owner.publicKey(), ...((await madeWith?.(network, owner)) as More) }, { ...clientOptions(network, owner), wasmHash });
    saved.home = ((await made.signAndSend()).result as contract.Client).options.contractId;
    save(file, saved);
  }
  if (!saved.app) {
    const place = {
      port: engineAddress(port),
      tasks: engineAddress(tasks),
      random: engineAddress(random),
      xlm: engineAddress(tokens[0]!.engine),
      feed: engineAddress(feeds[0]!.engine),
      token: (symbol: string) => {
        const found = tokens.find((token) => token.symbol === symbol);
        return found ? engineAddress(found.engine) : fail(`This session has no ${symbol}`);
      },
      home: toEngine(saved.home),
    };
    const app = await deploy(wallet, code, 10n * TOKEN, (at) => initialize(at, place));
    await lasting(flyby);
    saved.app = toBase58(app);
    save(file, saved);
  }
  // One caller can make a contract store about 300 tokens' worth in an hour.
  await topUp(flyby, engineAddress(saved.app), 400n * TOKEN);
  const home = new Home({ ...clientOptions(network, owner), contractId: saved.home });
  if (!(joined ? await joined(flyby, saved.home) : saved.joined)) {
    const tx = await joinSession(home, { operator, engine_app: Buffer.from(engineAddress(saved.app)) });
    // This throws if Stellar took the transaction and it then failed.
    void (await tx.signAndSend()).result;
    saved.joined = true;
    save(file, saved);
  }

  for (const one of also) {
    const wasm = readFileSync(new URL(`contracts/stellar/${one}.wasm`, root));
    const code = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: createHash("sha256").update(wasm).digest() }));
    if (!(await openRpc(network).getLedgerEntries(code)).entries.length) await uploadCode(network, owner, wasm);
  }

  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, JSON.stringify({ network, hub, operator, home: saved.home, app: saved.app, waysOut: waysOut?.map((call) => toBase58(call.entrypoint)), ...(stays && { old: true }) }));
  console.log(`Contracts: ${saved.home} on Stellar, ${saved.app} on the session`);
}
