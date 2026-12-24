import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { type ContractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import type { FixedBytes } from "@thruputchain/client/contract";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { type BridgeEvent, type Progress, startBridge } from "./bridge.ts";
import {
  type Client,
  clientOptions,
  connect,
  deploy,
  engineAddress,
  friendbot,
  fund,
  gas,
  openHub,
  openRpc,
  openWallet,
  refill,
  run,
  type StellarNetwork,
  toEngine,
  TOKEN,
  type Wallet,
} from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { FlybyKeys } from "@flyby/sdk/bindings/flyby_keys.ts";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { engineCode } from "./artifacts.ts";
import { holdFolder, startNode } from "./node.ts";
import { Payments } from "./payments.ts";
import { startSaver } from "./saver.ts";
import { type Owed, startServices } from "./services.ts";
import { startStock } from "./stock.ts";
import { assetContract, hubCalls, uploadCode } from "./stellar.ts";

/** Most of a token the hub will hold for this operator. */
const CAP = 1_000_000n * TOKEN;
/** A test asset of the operator's own, worth nothing. */
const DOLLAR = "TESTUSD";
/** What the faucet keeps, and what it gives each time. */
const STOCK = 1_000_000n * TOKEN;
const GIFT = 1000n * TOKEN;
/** What each of our engine contracts is given to pay for its storage. Strangers can use
 * it up, at about 800 entries a token, and a deposit waits while there is none; this is
 * more than the engine could write between two top-ups. */
const STORAGE = 1_000_000n * TOKEN;

/** In the order `status.feeds` lists them, which apps may rely on. */
const FEEDS = ["BTC/USD", "XLM/USD"] as const;

export interface SessionOptions {
  /** Keys, addresses and the engine's chain live here; reusing it resumes the session. */
  dir: string;
  stellar: StellarNetwork;
  /** An existing hub; without one a new hub is deployed. */
  hub?: string;
  port: number;
  blockMs: number;
  report: (event: BridgeEvent) => void;
  onError: (error: unknown) => void;
  /** The engine stopped by itself, and the session with it. */
  onExit?: (log: string) => void;
}

interface Saved {
  hub: string;
  operator: number;
  port: string;
  feeds: { name: string; engine: string }[];
  tasks: string;
  random: string;
  keys: string;
  tokens: { symbol: string; stellar: string; engine: string }[];
  progress: Progress;
  owed: Owed;
}

/** Starts an engine, sets it up on first use, and links it to Stellar. */
export async function startSession(options: SessionOptions) {
  const { stellar: net } = options;
  // The node runs in this folder, so its paths cannot be relative.
  const dir = resolve(options.dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // First, so that of two started at once only one makes the keys.
  const letGo = holdFolder(dir);
  let keys: Keys;
  let node: Awaited<ReturnType<typeof startNode>>;
  try {
    keys = loadKeys(join(dir, "keys.json"));
    node = await startNode({ ...options, dir, operator: keys.engine });
  } catch (e) {
    letGo();
    throw e;
  }
  try {
    const client = await connect(node.url);
    const wallet = openWallet(client, keys.engine);
    const file = join(dir, "session.json");
    if (!existsSync(file)) save(file, await setUp(options, keys, wallet));
    const saved: Saved = load(file);
    if (options.hub && options.hub !== saved.hub) {
      throw new Error(`${dir} already belongs to hub ${saved.hub}; use another folder`);
    }
    const hub = openHub(net, saved.hub, keys.owner);
    await checkVersion(hub);
    const port = engineAddress(saved.port);
    const feeds = saved.feeds.map((f) => ({ name: f.name, engine: engineAddress(f.engine) }));
    const tokens = saved.tokens.map((t) => ({ ...t, engine: engineAddress(t.engine) }));
    const stellar = openRpc(net);
    const tasks = engineAddress(saved.tasks);
    const random = engineAddress(saved.random);
    const passes = engineAddress(saved.keys);
    const saver = startSaver({
      height: async () => (await client.getChainTip()).blockHeight,
      write: (text) => replace(file, text),
      onError: options.onError,
    });
    const stopServices = await startServices({
      client,
      wallet,
      tasks,
      random,
      ...keys.draws(random),
      blockMs: options.blockMs,
      owed: saved.owed,
      save: (owed) => {
        saved.owed = owed;
        saver.save(toText(saved));
      },
      onError: options.onError,
    });
    // Named after the port: a new session in this folder does not owe what an old one did.
    const payments = new Payments(join(dir, `payments-${saved.port}.db`));
    const stopBridge = startBridge({
      payments,
      stellar,
      calls: hubCalls({ stellar, hub, operator: saved.operator, ...keys }),
      client,
      wallet,
      port,
      tokens,
      progress: saved.progress,
      save: (p: Progress) => {
        saved.progress = p;
        saver.save(toText(saved));
      },
      report: options.report,
    });
    const ours = [port, tasks, random, passes, ...[...feeds, ...tokens].map((c) => c.engine)];
    const accounts = [keys.owner, keys.payer].map((key) => key.publicKey());
    const fill = () => {
      void topUp(client, wallet, ours).catch(options.onError);
      for (const account of accounts) void refill(options.stellar, account).catch(options.onError);
    };
    fill();
    const dollar = tokens.find((t) => t.symbol === DOLLAR)!;
    const dollars = () => balanceOf(client, dollar.engine, wallet.account.address);
    /** The faucet's test dollars come from Stellar like anyone's, so they can go back there. */
    const stock = startStock({
      held: dollars,
      order: async () => {
        const [from, player] = [keys.owner.publicKey(), wallet.account.address];
        const args = { from, operator: saved.operator, token: dollar.stellar, player, amount: STOCK };
        (await (await hub.deposit(args)).signAndSend()).result.unwrap();
      },
      low: STOCK / 2n,
      onError: options.onError,
    });
    const filling = setInterval(fill, 600_000);
    // Whoever asks the faucet first must not find it empty.
    await stock.ready();
    const stop = async () => {
      clearInterval(filling);
      stock.stop();
      await Promise.all([stopBridge(), stopServices(), saver.stop()]);
      payments.close();
      await node.stop();
      letGo();
    };
    return {
      url: node.url,
      client,
      wallet,
      hub,
      operator: saved.operator,
      port,
      feeds,
      tasks,
      random,
      keys: passes,
      tokens,
      giveDollars: (receiver: ContractAddress) =>
        run(wallet, ERC20.v0_1.transfer.invocation(dollar.engine, gas(), { receiver, amount: GIFT })),
      stop,
    };
  } catch (e) {
    await node.stop();
    letGo();
    throw e;
  }
}

async function balanceOf(client: Client, token: ContractAddress, addr: ContractAddress) {
  return (await ERC20.v0_1.getBalanceOf.view({ client, address: token, args: { addr } })).value;
}

/** Everyone's records and timers use up our contracts' storage. */
async function topUp(client: Client, wallet: Wallet, contracts: ContractAddress[]) {
  for (const address of contracts) {
    const { rawBalance } = await client.getBalance({ address });
    if (rawBalance < STORAGE / 2n) await fund(wallet, address, STORAGE - rawBalance);
  }
}

/** A hub that does not number actions would run one again after a crash. */
export async function checkVersion(hub: ReturnType<typeof openHub>) {
  const { contractId } = hub.options;
  try {
    void (await hub.held({ operator: 0, app: contractId })).result;
  } catch (e) {
    if (!String(e).includes("MissingValue")) throw e;
    throw new Error(`${contractId} is not a hub this version can use. Bring everything home with the version that made it, then start in a new folder`, { cause: e });
  }
}

type Keys = ReturnType<typeof loadKeys>;

async function setUp(
  { stellar: net, hub: given }: SessionOptions,
  { owner, payer, signer, draws }: Keys,
  wallet: ReturnType<typeof openWallet>,
): Promise<Saved> {
  await Promise.all([owner, payer].map((k) => friendbot(net, k.publicKey())));
  const { sequence: ledger } = await openRpc(net).getLatestLedger();
  const contractId = given ?? (await deployHub(net, owner));
  const hub = openHub(net, contractId, owner);
  await checkVersion(hub);
  const registered = await hub.register_operator({
    owner: owner.publicKey(),
    signers: [signer.rawPublicKey()],
    threshold: 1,
  });
  const operator = (await registered.signAndSend()).result.unwrap();

  const me = wallet.account.address;
  const port = await deploy(wallet, engineCode("flyby_port"), STORAGE, (at) =>
    FlybyPort.v0_1.initialize.invocation(at, gas(), { operator: me }),
  );
  const tokens: Saved["tokens"] = [];
  for (const [symbol, asset] of [
    ["XLM", Asset.native()],
    [DOLLAR, new Asset(DOLLAR, owner.publicKey())],
  ] as const) {
    const stellar = await assetContract(net, owner, asset);
    const engine = await deploy(wallet, engineCode("flyby_token"), STORAGE, (at) =>
      ERC20.v0_1.initialize.invocation(at, gas(), { administrator: port }),
    );
    tokens.push({ symbol, stellar, engine: toBase58(engine) });
  }
  const feeds: Saved["feeds"] = [];
  for (const name of FEEDS) {
    const feed = await deploy(wallet, engineCode("flyby_feed"), STORAGE, (at) =>
      FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: me }),
    );
    feeds.push({ name, engine: toBase58(feed) });
  }
  const tasks = await deploy(wallet, engineCode("flyby_tasks"), STORAGE);
  const random = await deploy(wallet, engineCode("flyby_random"), STORAGE, (at) =>
    FlybyRandom.v0_1.initialize.invocation(at, gas(), { operator: me, commitment: draws(at).commitment(1n) }),
  );
  const place = new TextEncoder().encode(`operator ${operator} of ${contractId}`);
  const passes = await deploy(wallet, engineCode("flyby_keys"), STORAGE, (at) =>
    FlybyKeys.v0_1.initialize.invocation(at, gas(), { place }),
  );
  for (const { symbol, stellar, engine } of tokens) {
    const added = { stellar: toEngine(stellar), token: engineAddress(engine) };
    await run(wallet, FlybyPort.v0_1.addToken.invocation(port, gas(), added));
    // Opened last: a deposit is accepted only once the engine can credit it.
    const cap = symbol === DOLLAR ? 1000n * STOCK : CAP;
    (await (await hub.set_cap({ operator, token: stellar, cap })).signAndSend()).result.unwrap();
  }
  return {
    hub: contractId,
    operator,
    port: toBase58(port),
    feeds,
    tasks: toBase58(tasks),
    random: toBase58(random),
    keys: toBase58(passes),
    tokens,
    progress: { ledger, block: 0n, bundles: [], offers: [], releases: [], takenBack: [], delegated: 0n },
    owed: { block: "0", tasks: [], requests: [] },
  };
}

export async function deployHub(net: StellarNetwork, owner: Keypair) {
  const wasmHash = await uploadCode(net, owner, "flyby_hub");
  const tx = await Hub.deploy({ ...clientOptions(net, owner), wasmHash });
  return (await tx.signAndSend()).result.options.contractId;
}

function loadKeys(file: string) {
  if (!existsSync(file)) {
    const fresh = () => randomBytes(32).toString("hex");
    save(file, { owner: fresh(), payer: fresh(), signer: fresh(), engine: fresh() });
  }
  const seeds: Record<"owner" | "payer" | "signer" | "engine", string> = load(file);
  const stellar = (seed: string) => Keypair.fromRawEd25519Seed(Buffer.from(seed, "hex"));
  /** Bound to the contract: a new session with old keys must not repeat secrets already told. */
  const draws = (contract: ContractAddress) => {
    const secret = (round: bigint) =>
      createHmac("sha256", Buffer.from(seeds.engine, "hex"))
        .update(`flyby_random/${toBase58(contract)}/${round}`)
        .digest() as Uint8Array as FixedBytes<32>;
    const commitment = (round: bigint) =>
      createHash("sha256").update(secret(round)).digest() as Uint8Array as FixedBytes<32>;
    return { secret, commitment };
  };
  return {
    draws,
    owner: stellar(seeds.owner),
    payer: stellar(seeds.payer),
    signer: stellar(seeds.signer),
    engine: Ed25519Signer.fromSeed(Buffer.from(seeds.engine, "hex")),
  };
}

const toText = (value: unknown) =>
  JSON.stringify(value, function (this: Record<string, unknown>, key, plain) {
    const raw = this[key];
    if (typeof raw === "bigint") return { $n: String(raw) };
    return raw instanceof Uint8Array ? { $b: Buffer.from(raw).toString("base64") } : plain;
  });

const save = (file: string, value: unknown) => replace(file, toText(value));

/** Replaces the file in one step, so a crash leaves the old one or the new one. */
function replace(file: string, text: string) {
  writeFileSync(`${file}.new`, text, { mode: 0o600, flush: true });
  renameSync(`${file}.new`, file);
}

function load(file: string) {
  return JSON.parse(readFileSync(file, "utf8"), (_, v) => {
    if (typeof v?.$n === "string") return BigInt(v.$n);
    return typeof v?.$b === "string" ? Buffer.from(v.$b, "base64") : v;
  });
}
