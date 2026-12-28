import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { FaucetEmpty, type Flyby, TOKEN } from "@flyby/sdk";
import { rpc } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { buttonOf, dialog, Element, leave, press, says, tell } from "./pretend.page.ts";
import { patient } from "./patient.ts";
import { address, localStorage, session } from "./pretend.ts";
import { Told } from "./money.ts";

const local = { rpcUrl: "", passphrase: "Standalone Network ; February 2017", friendbot: "" };
const none = () => {};
/** Whatever can go on without time has. Locks are granted outside this thread, so asking after them waits for that too. */
const settled = async () => {
  for (let i = 0; i < 3; i++) {
    await navigator.locks.query();
    await new Promise(setImmediate);
  }
};
/** Time goes on, half a second at a time. `each` is done after each second. */
async function pass(seconds: number, each: (second: number) => unknown = none) {
  for (let i = 1; i <= seconds * 2; i++) {
    mock.timers.tick(500);
    await settled();
    if (i % 2 === 0) await each(i / 2);
  }
}

const NEVER = Infinity;
type Answer = "yes" | "lost" | "502" | "429" | "none";
/** A session whose faucet gives 100 XLM so many seconds after it is asked, whatever it answers. */
function slowSession(answers: Answer, after: number) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_800_000_000_000 });
  const made = session();
  mock.method(rpc.Server.prototype, "getAccount", async () => ({}));
  const it = { ...made, gave: 0, answers, after, balance: () => made.balances[toBase58(address(8))]! / TOKEN };
  made.flyby.faucet = async (_engine, _stellar, _tokens, amount) => {
    if (!amount) return false;
    if (it.answers === "429") throw new FaucetEmpty("Too many faucet requests; try again later");
    if (it.answers === "none") return false;
    it.gave++;
    if (it.after < NEVER) setTimeout(() => { made.balances[toBase58(address(8))]! += BigInt(amount) * TOKEN; }, it.after * 1000);
    if (it.answers === "lost") throw new TypeError("Failed to fetch");
    if (it.answers === "502") throw new Error("The faucet refused: The session did not answer");
    return true;
  };
  return it;
}

let pages = 0;
/** Opens the page, for whoever is signed in already if somebody is. */
async function open(flyby: Flyby) {
  const at = `?gift=${++pages}`;
  const account = (await import(`./account.ts${at}`)) as typeof import("./account.ts");
  const module = mock.module("./account.ts", { namedExports: { ...account } });
  const { startSignIn } = (await import(`./signin.ts${at}`)) as typeof import("./signin.ts");
  module.restore();
  const beside = new Element();
  const signIn = startSignIn({
    app: "app", name: "App", line: "", network: async () => local, button: new Element() as never, arrival: async () => me.arrival(beside as never),
  });
  const me = new account.Account(flyby, address(1), { name: "app", start: 100n * TOKEN, spends: [] });
  await settled();
  return { signIn, me, Account: account.Account, beside, sign: () => beside.all.map(({ textContent }) => textContent).join("") };
}
/** So that the next page finds somebody signed in. */
const signedIn = async () => {
  const { testAccount } = await import("./wallet.ts");
  localStorage.setItem("flyby-signed-in", JSON.stringify({ address: testAccount().publicKey(), how: "wallet", id: "test-account" }));
};
afterEach(async () => {
  leave();
  // What is still waited for ends here, and not in the next test.
  for (let i = 0; i < 4; i++) {
    mock.timers.tick(20_000_000);
    await settled();
  }
  mock.timers.reset();
  for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  sessionStorage.removeItem("app-arriving");
});

const ways = {
  /** Comes signed in and moves about, and opens the page again now and then. */
  greet: async ({ flyby }: ReturnType<typeof slowSession>) => {
    await signedIn();
    await open(flyby);
    await pass(150, async (second) => {
      tell("pointermove");
      if (![4, 20, 40].includes(second)) return;
      leave();
      await open(flyby);
    });
  },
  /** Asks by itself, as some apps do, and begins anew whenever it fails. */
  patient: async ({ flyby }: ReturnType<typeof slowSession>) => {
    await signedIn();
    const { me } = await open(flyby);
    let isBusy = false;
    await pass(150, () => {
      if (isBusy) return;
      isBusy = true;
      patient(() => me.start(none, none), none).catch(none).finally(() => { isBusy = false; });
    });
  },
  /** Signs in, and presses whatever there is to press, in the dialog and then on the page. */
  button: async ({ flyby }: ReturnType<typeof slowSession>) => {
    const { signIn } = await open(flyby);
    void signIn.need().catch(none);
    await press("Use a Test Account");
    await pass(150, async (second) => {
      if (second === 15 && dialog()) await press("Close");
      if (dialog() && buttonOf("Try again")) await press("Try again");
      if (second > 15 && second < 100) void signIn.moneyAgain().catch(none);
    });
  },
};
for (const [way, go] of Object.entries(ways)) {
  for (const answer of ["yes", "lost", "502"] as const) {
    for (const after of [7, 12, 25, 60]) {
      test(`${way}: a gift that comes after ${after} s stays the only one, if the answer was ${answer}`, async () => {
        const it = slowSession(answer, after);
        await go(it);
        assert.deepEqual([it.gave, it.asked.deposits.length, it.balance()], [1, 0, 100n]);
      });
    }
  }
}

for (const answer of ["429", "none"] as const) {
  test(`a clear refusal (${answer}) leaves it to Stellar at once, and once`, async () => {
    const it = slowSession(answer, 0);
    await signedIn();
    const { me } = await open(it.flyby);
    const start = me.start(none, none);
    await pass(5);
    await start;
    assert.deepEqual([it.gave, it.asked.deposits.length, it.balance()], [0, 1, 100n]);
  });
}

test("one that never comes is said to be late, and nothing asks again but a new press", async () => {
  const it = slowSession("lost", NEVER);
  await signedIn();
  const { signIn, sign } = await open(it.flyby);
  await pass(110, () => tell("pointermove"));
  // Pressed before it was late, so it is not meant for that.
  const early = assert.rejects(signIn.moneyAgain(), Told);
  await pass(60, () => tell("pointermove"));
  await early;
  assert.deepEqual([it.gave, sign()], [1, "Not here yet"]);
  leave();
  const { signIn: next, sign: beside } = await open(it.flyby);
  await pass(20, () => tell("pointermove"));
  assert.deepEqual([it.gave, beside()], [1, "Not here yet"]);
  Object.assign(it, { answers: "yes", after: 1 });
  await assert.rejects(next.money(), Told);
  assert.equal(it.gave, 1, "nor a page that asks unpressed");
  const pressed = next.moneyAgain();
  await pass(3);
  await pressed;
  assert.deepEqual([it.gave, it.asked.deposits.length, it.balance(), beside()], [2, 0, 100n, ""]);
});

test("in the dialog, Try again asks once more after two minutes", async () => {
  const it = slowSession("yes", NEVER);
  const { signIn } = await open(it.flyby);
  const need = signIn.need();
  await press("Use a Test Account");
  await pass(15);
  assert.ok(says(/takes longer than usual/));
  await pass(110);
  assert.ok(says(/hasn't come in two minutes/));
  assert.equal(it.gave, 1);
  it.after = 1;
  await press("Try again");
  await pass(5);
  await need;
  assert.deepEqual([it.gave, it.balance()], [2, 100n]);
});

test("a press in two tabs asks once more, not twice", async () => {
  const it = slowSession("yes", NEVER);
  await signedIn();
  const tabs = [await open(it.flyby), await open(it.flyby)];
  const press = () => tabs.map(({ me }) => me.start(none, none, undefined, none, { isPressed: true }).catch(none));
  press();
  await pass(130);
  assert.equal(it.gave, 1, "the second waited for the first, and was pressed before it was late");
  press();
  await pass(10);
  assert.equal(it.gave, 2);
});

test("known limit: a gift that comes after it was asked for once more makes two", async () => {
  const it = slowSession("lost", 140);
  await signedIn();
  const { signIn } = await open(it.flyby);
  void signIn.moneyAgain().catch(none);
  await pass(125);
  it.after = 30;
  void signIn.moneyAgain().catch(none);
  await pass(60);
  assert.deepEqual([it.gave, it.asked.deposits.length, it.balance()], [2, 0, 200n]);
});

test("a clock that was set back does not keep anyone waiting for longer", async () => {
  const it = slowSession("yes", 1);
  await signedIn();
  const { signIn, me } = await open(it.flyby);
  localStorage.setItem(`app-xlm-coming-hub-1-${toBase58(me.address)}`, String(Date.now() + 3_600_000));
  await assert.rejects(me.start(none, none), Told);
  const pressed = signIn.moneyAgain();
  await pass(3);
  await pressed;
  assert.deepEqual([it.gave, it.balance()], [1, 100n]);
});

test("who has less than an app needs gets more once they ask, and others keep what they have", async () => {
  const it = slowSession("yes", 4);
  const coin = toBase58(address(8));
  await signedIn();
  const { me, Account } = await open(it.flyby);
  it.balances[coin] = 3n * TOKEN;
  await me.start(none, none);
  assert.deepEqual([it.gave, it.balance()], [0, 3n]);
  const player = () => new Account(it.flyby, address(1), { name: "dear", start: 100n * TOKEN, least: 5n * TOKEN, spends: [] });
  let isDone = false;
  const start = player().start(none, none).then(() => { isDone = true; });
  await pass(2);
  // Looking at what is there does not forget that more is on its way.
  assert.equal(await player().arrival({} as HTMLElement).isHere(), false);
  assert.ok(localStorage.getItem(`dear-xlm-coming-hub-1-${toBase58(me.address)}`));
  const next = player().start(none, none);
  await pass(1);
  assert.equal(isDone, false);
  await pass(4);
  await Promise.all([start, next]);
  assert.deepEqual([it.gave, it.asked.deposits.length, it.balance()], [1, 0, 103n]);
  it.answers = "none";
  it.balances[coin] = 3n * TOKEN;
  await player().start(none, none);
  assert.deepEqual([it.asked.deposits.length, it.balance()], [1, 103n], "also from Stellar");
});

test("money that came while nobody looked leaves nothing behind that holds up the next", async () => {
  const it = slowSession("lost", 5);
  await signedIn();
  const { me } = await open(it.flyby);
  // They had some before, so a later visit takes nothing for the first.
  localStorage.setItem(`app-given-hub-1-${toBase58(me.address)}`, "yes");
  const start = me.start(none, none);
  await pass(1);
  const mark = `app-xlm-coming-hub-1-${toBase58(me.address)}`;
  assert.ok(localStorage.getItem(mark));
  it.balances[toBase58(address(8))] = 100n * TOKEN;
  const { me: later } = await open(it.flyby);
  assert.equal(await later.balance(), 100n * TOKEN);
  assert.equal(localStorage.getItem(mark), null);
  await pass(5);
  await start;
});

test("what is said while it takes longer reads as the countdown does, without a full stop", async () => {
  const it = slowSession("yes", 15);
  await signedIn();
  const { signIn } = await open(it.flyby);
  const said: string[] = [];
  const money = signIn.money((text) => said.push(text));
  await pass(18);
  await money;
  assert.deepEqual(said, ["Your test XLM takes longer than usual, up to two minutes"]);
});
