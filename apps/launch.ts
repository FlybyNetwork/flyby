// Puts an app on Stellar and on a session: once per session, and again with --replace when its contracts change.
// Usage, in the app's folder: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]

import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { clientOptions, deploy, engineAddress, type Flyby, lasting, openFlyby, type run, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { type contract, Keypair } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { load, save, topUp } from "./saved.ts";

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
  /** The app's contract on Stellar. */
  home: ReturnType<typeof toEngine>;
}

export interface App<Home> {
  /** Its name in contracts/stellar, without the ending, and its file in contracts/engine. */
  stellar: string;
  engine: string;
  Home: {
    new (options: contract.ClientOptions): Home;
    deploy(
      args: { hub: string; owner: string },
      options: ReturnType<typeof clientOptions> & { wasmHash: Uint8Array },
    ): Promise<contract.AssembledTransaction<unknown>>;
  };
  initialize: (at: ContractAddress, place: Place) => Parameters<typeof run>[1];
  /** Whether `join` was done, for one that can be done only once. */
  joined?: (flyby: Flyby, home: string) => Promise<boolean>;
  /** Calls of its contract on the session that bring players' money out. They go on while the session is nearly out of room. */
  waysOut?: { entrypoint: Uint8Array }[];
  /** Tells the contract on Stellar where its records go. */
  join: (home: Home, session: { operator: number; engine_app: Buffer }) => Promise<contract.AssembledTransaction<unknown>>;
}

const seed = () => randomBytes(32).toString("hex");

const root = new URL("..", import.meta.url);
/** Whether an app's contracts were changed after they were built. Without git there is no telling. */
function isStale(name: string) {
  const ask = (command: string, ...args: string[]) => execFileSync(command, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  try {
    ask("git", "rev-parse", "--git-dir");
    const built = readFileSync(new URL("contracts/sources.txt", root), "utf8").split("\n");
    return ask("sh", "contracts/sources.sh", `apps/${name}/contract`, `apps/${name}/stellar`).trim().split("\n").some((line) => !built.includes(line));
  } catch {
    return false;
  }
}

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}

export async function launch<Home>({ stellar, engine, Home, initialize, joined, waysOut, join: joinSession }: App<Home>) {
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
  const build = `Build them first: npm run contracts -- ${name}`;
  if (!files.every((file) => existsSync(file))) fail(`The contracts of ${name} are not built. ${build}`);
  if (isStale(name)) {
    const why = `The contracts of ${name} were changed after they were built.`;
    if (values.replace) fail(`${why} ${build}`);
    console.log(`${why} Using the ones that were built.`);
  }
  const [code, wasm] = files.map((file) => readFileSync(file)) as [Buffer, Buffer];

  const flyby = await openFlyby(values.gateway, { background: true }).catch((e) => {
    if ((e as { cause?: { code?: string } }).cause?.code !== "ECONNREFUSED") throw e;
    return fail(`No session answers at ${values.gateway}. Start one in another terminal and leave it running: npm start`);
  });
  const { network, hub, operator, port, tasks, random, tokens, feeds } = flyby.status;
  const file = join(values.dir, `app-${port}.json`);
  const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed() }));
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
    const made = await Home.deploy({ hub, owner: owner.publicKey() }, { ...clientOptions(network, owner), wasmHash });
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

  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, JSON.stringify({ hub, operator, home: saved.home, app: saved.app, waysOut: waysOut?.map((call) => toBase58(call.entrypoint)), ...(stays && { old: true }) }));
  console.log(`Contracts: ${saved.home} on Stellar, ${saved.app} on the session`);
}
