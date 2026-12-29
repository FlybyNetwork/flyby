import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { Address, authorizeInvocation, Keypair, nativeToScVal, Operation, Account as Source, StrKey, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { Buyer, NotPaid, Owed, type Signed } from "./buyer.ts";
import { Chain, contractAt, feeBump, memory, NET, TOKEN_AT } from "./chain.ts";
import { type Kept, Till } from "./till.ts";
import { type Asked, pack, type Payment, PAYMENT_ID, readTransfer, type Settled, unpack } from "./x402.ts";

const BUDGET = contractAt(1);
const PRICE = 100_000n;
const agent = Keypair.random();
const shopKey = Keypair.random();
const payTo = Keypair.random().publicKey();

let chain: Chain;
beforeEach(() => {
  chain = new Chain();
  chain.open(BUDGET, { agent, to: [payTo], atOnce: 10n * PRICE, total: 100n * PRICE });
  mock.method(Date, "now", () => chain.ms);
  // Waiting moves the chain's clock and nothing else. The timers of `fetch` have names, and stay.
  const real = setTimeout;
  mock.method(globalThis, "setTimeout", (done: () => void, ms: number, ...more: unknown[]) => {
    if (done.name) return real(done, ms, ...(more as []));
    chain.ms += ms;
    setImmediate(done);
  });
});
afterEach(() => mock.restoreAll());

const servers: { close(): unknown; closeAllConnections(): void }[] = [];
after(() => servers.forEach((server) => (server.closeAllConnections(), server.close())));

async function serve(listener: RequestListener) {
  const server = createServer((request, response) => handle(request, response));
  let handle = listener;
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/price`, use: (next: RequestListener) => void (handle = next) };
}

/** A shop that sells one answer after the other, and what it keeps. */
async function open({ amount = PRICE, to = payTo, kept = memory<any>() as Kept, work = undefined as (() => Promise<string>) | undefined } = {}) {
  const made = { answers: 0 };
  const place = await serve(() => {});
  const start = (price = amount) => {
    const goods = [{ url: place.url, amount: price, about: "A price", work: work ?? (async () => `answer ${++made.answers}`) }];
    const till = new Till(NET, { key: shopKey, to, asset: TOKEN_AT, goods, kept }, chain.server()).listener();
    place.use(till);
    return till;
  };
  return { ...place, start, till: start(), kept };
}

const buyer = (kept = memory<Signed>(), behind = 0) => new Buyer(NET, BUDGET, agent, kept, chain.server(behind));
const get = (url: string, payment?: Payment) => fetch(url, { headers: payment ? { "payment-signature": pack(payment) } : {} });
const settledOf = (response: Response) => unpack(response.headers.get("payment-response")!) as Settled;

/** What a buyer sends, without sending it. */
async function signed(url: string, change: { amount?: bigint; to?: string; asset?: string; ledgers?: number; subs?: boolean; twice?: boolean; source?: string; key?: Keypair; from?: string } = {}) {
  const asked = unpack((await get(url)).headers.get("payment-required")!) as Asked;
  const offer = asked.accepts[0]!;
  const { amount = PRICE, to = payTo, asset = TOKEN_AT, ledgers = 12, key = agent, from = BUDGET } = change;
  const args = new xdr.InvokeContractArgs({
    contractAddress: Address.fromString(asset).toScAddress(), functionName: "transfer",
    args: [Address.fromString(from).toScVal(), Address.fromString(to).toScVal(), nativeToScVal(amount, { type: "i128" })],
  });
  const fn = xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(args);
  const sub = new xdr.SorobanAuthorizedInvocation({ function: fn, subInvocations: [] });
  const entry = await authorizeInvocation({
    signer: async (_, payload) => ({ signatureScVal: xdr.ScVal.scvBytes(key.sign(payload)) }), validUntilLedgerSeq: chain.ledger + ledgers,
    invocation: new xdr.SorobanAuthorizedInvocation({ function: fn, subInvocations: change.subs ? [sub] : [] }), networkPassphrase: NET.passphrase, publicKey: from,
  });
  const call = Operation.invokeHostFunction({ func: xdr.HostFunction.hostFunctionTypeInvokeContract(args), auth: [entry] });
  const tx = new TransactionBuilder(new Source(change.source ?? Keypair.random().publicKey(), "0"), { fee: "100", networkPassphrase: NET.passphrase }).addOperation(call);
  if (change.twice) tx.addOperation(call);
  return { x402Version: 2, accepted: offer, payload: { transaction: tx.setTimeout(0).build().toXdr() } } satisfies Payment as Payment;
}
const named = (payment: Payment, id: string): Payment => ({ ...payment, extensions: { [PAYMENT_ID]: { info: { required: false, id } } } });

test("a program pays a shop that answers 402 and gets its answer for one payment", async () => {
  const shop = await open(), kept = memory<Signed>();
  const { answer, transaction, amount } = await buyer(kept).buy(shop.url, PRICE);
  assert.equal(answer.toString(), "answer 2");
  assert.equal(amount, PRICE);
  const [paid, ...more] = chain.paid();
  assert.deepEqual([paid!.hash, paid!.to, paid!.amount, more.length], [transaction, payTo, PRICE, 0]);
  assert.equal(kept.all().length, 0);
});

test("what costs nothing is had without paying", async () => {
  const { url } = await serve((_, response) => void response.end("free"));
  assert.deepEqual(await buyer().buy(url, PRICE), { answer: Buffer.from("free"), amount: 0n });
});

test("a program signs nothing for a shop that wants what it may not pay", async () => {
  const good = { scheme: "exact", network: "stellar:testnet", amount: String(PRICE), asset: TOKEN_AT, payTo, maxTimeoutSeconds: 60, extra: { areFeesSponsored: true } };
  const cases: [object, RegExp, number?][] = [
    [{ ...good, amount: String(PRICE + 1n) }, /asks for 100001, and you pay 100000 at the most/],
    [{ ...good, payTo: shopKey.publicKey() }, /wants it paid to G/],
    [{ ...good, asset: contractAt(8) }, /another token/],
    [{ ...good, scheme: "upto" }, /takes no payment/],
    [{ ...good, network: "stellar:pubnet" }, /takes no payment/],
    [{ ...good, extra: {} }, /takes no payment/],
    [{ ...good, amount: "-1" }, /can't be read/],
    [{ ...good, amount: 1 }, /can't be read/],
    [{ ...good, maxTimeoutSeconds: 0 }, /can't be read/],
    [good, /version 2/, 1],
  ];
  for (const [offer, why, x402Version = 2] of cases) {
    let asked = 0;
    const kept = memory<Signed>();
    const { url } = await serve((request, response) => {
      asked++;
      assert.equal(request.headers["payment-signature"], undefined);
      response.writeHead(402, { "payment-required": pack({ x402Version, resource: { url: "" }, accepts: [offer] } as Asked) }).end();
    });
    await assert.rejects(buyer(kept).buy(url, PRICE), (e: Error) => e instanceof NotPaid && why.test(e.message), JSON.stringify(offer));
    assert.deepEqual([asked, kept.all().length], [1, 0]);
  }
});

test("a shop that then asks for more than it said gets nothing", async () => {
  const shop = await open();
  await buyer().buy(shop.url, PRICE);
  shop.start(2n * PRICE);
  await assert.rejects(buyer().buy(shop.url, PRICE), /asks for 200000/);
  // Nor by raising it between its offer and the payment.
  shop.start();
  const raise = (request: any, response: any) => (request.headers["payment-signature"] ? shop.start(2n * PRICE) : shop.start())(request, response);
  shop.use(raise);
  const late = shop.start();
  shop.use((request, response) => (request.headers["payment-signature"] ? raise(request, response) : late(request, response)));
  await assert.rejects(buyer().buy(shop.url, PRICE), NotPaid);
  assert.equal(chain.paid().length, 1);
});

test("the budget's limits hold for two payments at once", async () => {
  chain.open(BUDGET, { agent, to: [payTo], atOnce: PRICE, total: 100n * PRICE });
  const shop = await open();
  const program = buyer();
  const all = await Promise.allSettled([program.buy(shop.url, PRICE), program.buy(shop.url, PRICE)]);
  assert.deepEqual(all.map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
  assert.ok(all.some((one) => one.status === "rejected" && one.reason instanceof NotPaid));
  assert.equal(chain.paid().length, 1);
  await assert.rejects(program.buy(shop.url, PRICE), /more than the budget allows at once/);
});

test("two at once within the limits are two payments with an answer each", async () => {
  const shop = await open();
  const program = buyer();
  const all = await Promise.all([program.buy(shop.url, PRICE), program.buy(shop.url, PRICE)]);
  assert.equal(new Set(all.map(({ answer }) => answer.toString())).size, 2);
  assert.equal(new Set(all.map(({ transaction }) => transaction)).size, 2);
  assert.equal(chain.paid().length, 2);
});

test("an answer that is lost on its way is had again without paying again", async () => {
  const shop = await open();
  let lost = 0;
  shop.use((request, response) => {
    if (request.headers["payment-signature"] && lost < 3) {
      const end = response.end.bind(response);
      response.end = ((body: string) => (lost++ < 3 ? (response.destroy(), response) : end(body))) as never;
    }
    void shop.till(request, response);
  });
  const { answer, transaction } = await buyer().buy(shop.url, PRICE);
  assert.equal(lost, 3);
  assert.equal(answer.toString(), "answer 2");
  assert.deepEqual(chain.paid().map(({ hash }) => hash), [transaction]);
});

test("a program that stopped before its answer came gets it when it's started again", async () => {
  const shop = await open(), kept = memory<Signed>();
  const { payment } = await lose(shop, kept);
  await get(shop.url, payment);
  const { answer } = await buyer(kept).buy(shop.url, PRICE);
  assert.equal(answer.toString(), "answer 2");
  assert.deepEqual([chain.paid().length, kept.all().length], [1, 0]);
});

/** Leaves a program as if it stopped right after it had kept its payment. */
async function lose(shop: { url: string }, kept: ReturnType<typeof memory<Signed>>) {
  const stop = new Error("Stopped");
  const { add } = kept;
  await assert.rejects(new Buyer(NET, BUDGET, agent, { ...kept, add: (one) => { add(one); throw stop; } }, chain.server()).buy(shop.url, PRICE), stop);
  return kept.all()[0]!;
}

test("a shop that stopped between sending a payment and answering knows it when it's started again", async () => {
  const shop = await open();
  const kept = shop.kept;
  const { set } = kept;
  // It stops once the payment is kept, right after it was sent.
  const server = chain.server();
  const dying = new Till(NET, {
    key: shopKey, to: payTo, asset: TOKEN_AT, kept: { ...kept, set },
    goods: [{ url: shop.url, amount: PRICE, about: "A price", work: async () => "the first answer" }],
  }, { ...server, sendTransaction: async (tx: Transaction) => { await server.sendTransaction(tx); shop.start(); return new Promise(() => {}); } } as never).listener();
  shop.use(dying);
  let asked = 0;
  mock.method(AbortSignal, "timeout", () => {
    const one = new AbortController();
    // Only the first payment's request is given up on.
    if (++asked === 2) setTimeoutReal(() => one.abort(new Error("It took too long")), 200);
    return one.signal;
  });
  const { answer } = await buyer().buy(shop.url, PRICE);
  assert.equal(answer.toString(), "the first answer");
  assert.equal(chain.paid().length, 1);
});
const setTimeoutReal = globalThis.setTimeout;

test("a shop that takes the money and gives no answer isn't paid again, by a new program either", async () => {
  const shop = await open(), kept = memory<Signed>();
  shop.use((request, response) => {
    const payment = request.headers["payment-signature"];
    if (!payment) return void shop.till(request, response);
    settleAlone(unpack(String(payment)) as Payment);
    response.writeHead(500).end();
  });
  for (let time = 0; time < 2; time++) {
    await assert.rejects(buyer(kept).buy(shop.url, PRICE), (e: Error) => e instanceof Owed && e.message.includes(chain.paid()[0]!.hash));
  }
  assert.deepEqual([chain.paid().length, kept.all().length], [1, 1]);
});

/** Sends a payment as its shop would, once. */
let alone = new Set<string>();
function settleAlone({ payload: { transaction } }: Payment, wrap = (tx: Transaction): Parameters<Chain["send"]>[0] => tx) {
  if (alone.has(transaction)) return;
  alone.add(transaction);
  const { call } = readTransfer(transaction, NET);
  const tx = new TransactionBuilder(new Source(shopKey.publicKey(), String(chain.numberOf(shopKey.publicKey()))), { fee: "100", networkPassphrase: NET.passphrase })
    .addOperation(Operation.invokeHostFunction({ func: call.func, auth: call.auth })).setTimeout(0).build();
  chain.send(wrap(tx));
}

test("a payment that lands with its fee paid by another account counts as paid", async () => {
  const shop = await open();
  shop.use((request, response) => {
    const payment = request.headers["payment-signature"];
    if (!payment) return void shop.till(request, response);
    settleAlone(unpack(String(payment)) as Payment, (tx) => feeBump(tx, shopKey));
    response.writeHead(402, { "payment-response": pack({ success: false, errorReason: "nothing_paid", transaction: "", network: "stellar:testnet" }) }).end();
  });
  await assert.rejects(buyer().buy(shop.url, PRICE), Owed);
  assert.equal(chain.paid().length, 1);
});

test("a Stellar server that is behind doesn't make a paid payment look unpaid", async () => {
  const shop = await open();
  shop.use((request, response) => {
    const payment = request.headers["payment-signature"];
    if (!payment) return void shop.till(request, response);
    const given = unpack(String(payment)) as Payment;
    // Among the last ledgers that take it.
    if (chain.ledger >= readTransfer(given.payload.transaction, NET).until - 2) settleAlone(given);
    response.writeHead(500).end();
  });
  const good = chain.server(), late = chain.server(4);
  const program = new Buyer(NET, BUDGET, agent, memory<Signed>(), { ...good, getEvents: late.getEvents, getTransaction: late.getTransaction } as never);
  await assert.rejects(program.buy(shop.url, PRICE), Owed);
  assert.equal(chain.paid().length, 1);
});

test("a payment that its shop never sent is dropped once it can't land, and only then is another one signed", async () => {
  const shop = await open(), kept = memory<Signed>();
  const seen = new Set<string>();
  shop.use((request, response) => {
    const payment = request.headers["payment-signature"];
    if (!payment) return void shop.till(request, response);
    seen.add((unpack(String(payment)) as Payment).payload.transaction);
    response.writeHead(503).end();
  });
  const start = chain.ledger;
  await assert.rejects(buyer(kept).buy(shop.url, PRICE), (e: Error) => e instanceof NotPaid && /Nothing was paid.*503/.test(e.message));
  assert.ok(chain.ledger > start + 12);
  assert.deepEqual([seen.size, kept.all().length, chain.paid().length], [1, 0, 0]);
  shop.start();
  await buyer(kept).buy(shop.url, PRICE);
  assert.equal(chain.paid().length, 1);
});

test("a payment isn't sent on to another address", async () => {
  let other = 0;
  const elsewhere = await serve((_, response) => { other++; response.end("gotcha"); });
  const shop = await open();
  shop.use((request, response) => {
    if (!request.headers["payment-signature"]) return void shop.till(request, response);
    response.writeHead(302, { location: elsewhere.url }).end();
  });
  await assert.rejects(buyer().buy(shop.url, PRICE), NotPaid);
  assert.equal(other, 0);
});

test("a payment buys one answer, and only for whoever knows its identifier", async () => {
  const shop = await open();
  const payment = await signed(shop.url), id = "pay_0123456789abcdef";
  const first = await get(shop.url, named(payment, id));
  assert.equal(first.status, 200);
  const answer = await first.text();
  const { transaction, payer } = settledOf(first);
  assert.deepEqual([transaction, payer], [chain.paid()[0]!.hash, BUDGET]);
  const again = await get(shop.url, named(payment, id));
  assert.deepEqual([again.status, await again.text()], [200, answer]);
  // Anyone can read the payment itself on Stellar.
  for (const other of [payment, named(payment, "pay_somebody_else_1")]) {
    const refused = await get(shop.url, other);
    assert.deepEqual([refused.status, settledOf(refused).success], [402, false]);
  }
  const clash = await get(shop.url, named(await signed(shop.url), id));
  assert.equal(clash.status, 409);
  assert.equal(chain.paid().length, 1);
});

test("the same payment sent many times at once is one sale", async () => {
  const shop = await open();
  const payment = named(await signed(shop.url), "pay_0123456789abcdef");
  const all = await Promise.all(Array.from({ length: 5 }, () => get(shop.url, payment).then((response) => response.text())));
  assert.equal(new Set(all).size, 1);
  assert.match(all[0]!, /^answer/);
  assert.equal(chain.paid().length, 1);
});

test("a client that knows no identifiers can pay too", async () => {
  const shop = await open();
  assert.equal((await get(shop.url, await signed(shop.url))).status, 200);
});

test("a shop refuses every payment that isn't what it asked for", async () => {
  const shop = await open();
  const cases: [string, Parameters<typeof signed>[1]][] = [
    ["wrong_amount", { amount: PRICE - 1n }],
    ["wrong_recipient", { to: shopKey.publicKey() }],
    ["wrong_asset", { asset: contractAt(8) }],
    ["has_subinvocations", { subs: true }],
    ["wrong_operation", { twice: true }],
    ["unsafe_tx_or_op_source", { source: shopKey.publicKey() }],
    ["facilitator_is_payer", { from: shopKey.publicKey() }],
    ["signature_expiration_too_far", { ledgers: 40 }],
    ["simulation_failed", { key: Keypair.random() }],
  ];
  for (const [what, change] of cases) {
    const response = await get(shop.url, await signed(shop.url, change));
    assert.ok(response.status === 402 || response.status === 400, what);
    assert.match(settledOf(response).errorReason!, new RegExp(what));
  }
  const cheap = await signed(shop.url);
  cheap.accepted = { ...cheap.accepted, amount: "1" };
  assert.equal(settledOf(await get(shop.url, cheap)).errorReason, "invalid_payment_requirements");
  for (const header of ["x", pack(null as never), pack(1 as never)]) {
    assert.equal((await fetch(shop.url, { headers: { "payment-signature": header } })).status, 400);
  }
  chain.fee = 50_000;
  assert.match(settledOf(await get(shop.url, await signed(shop.url))).errorReason!, /fee_exceeds/);
  assert.equal(chain.paid().length, 0);
});

test("a shop with nothing to give asks for no money and takes none", async () => {
  let isEmpty = true;
  const shop = await open({ work: async () => { if (isEmpty) throw new Error("No price"); return "a price"; } });
  mock.method(console, "warn", () => {});
  assert.equal((await get(shop.url)).status, 500);
  isEmpty = false;
  const payment = await signed(shop.url);
  isEmpty = true;
  assert.equal((await get(shop.url, payment)).status, 500);
  assert.equal(chain.paid().length, 0);
  isEmpty = false;
  assert.equal((await get(shop.url, payment)).status, 200);
});

test("the shop's own account can't also be the one that is paid", () => {
  assert.throws(() => new Till(NET, { key: shopKey, to: shopKey.publicKey(), asset: TOKEN_AT, goods: [], kept: memory<any>() }, chain.server()));
  assert.ok(StrKey.isValidContract(BUDGET));
});
