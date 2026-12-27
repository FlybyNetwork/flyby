import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/martian-mono";
import "./style.css";
import { addressOf, engineAddress, type Flyby, needsMemo, NotTaken, openFlyby, refusal, TOKEN } from "@flyby/sdk";
import { flyby_engine, FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { choices } from "../../buttons.ts";
import { clockGap } from "../../clock.ts";
import { lately } from "../../lately.ts";
import { crowdedOut, silent, whenClosing } from "../../closing.ts";
import { whenMoved } from "../../moved.ts";
import { xlm } from "../../money.ts";
import { Breaks } from "./breaks.ts";
import { passkey } from "../../passkey.ts";
import { isTrusting, trust } from "../../trust.ts";
import { connect, WalletError } from "../../wallet.ts";
import { type Board, Chart, type Mark, PAST, payAt, ROWS } from "./chart.ts";
import { COLUMN, COLUMNS, columnAt, DOLLAR, exactly, inUnits, marketIn, PAIRS, remember, STAKES } from "./market.ts";
import { FASTEST, whyUnsold } from "./odds.ts";
import { Player } from "./player.ts";
import { missedWins } from "./wins.ts";
import { startSounds } from "./sounds.ts";
import { Tapline } from "./tapline.ts";
import { decodeTap, undone } from "./taps.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const WALLET_LOOK = {
  background: "#f3f0e6",
  "background-secondary": "#e6e1d1",
  "foreground-strong": "#1a2b34",
  foreground: "#1a2b34",
  "foreground-secondary": "#4c5a61",
  primary: "#1a2b34",
  "primary-foreground": "#f3f0e6",
  border: "#1a2b34",
  "border-radius": "0",
  "font-family": '"Bricolage Grotesque Variable", sans-serif',
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const units = (amount: bigint) => Number(amount) / Number(DOLLAR);
/** Rounded down: nobody is shown more than they have. */
const dollars = (amount: bigint) =>
  `$${(Number(amount / (DOLLAR / 100n)) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const pair = new URLSearchParams(location.search).has("xlm") ? PAIRS.xlm : PAIRS.btc;
const otherPair = pair === PAIRS.btc ? PAIRS.xlm : PAIRS.btc;

const prices: { at: number; price: number }[] = [];
const marks = new Map<string, Mark>();
const settled = new Set<string>();
let board: Board | undefined;
/** The other board is a page of its own, and a tap there costs what was picked here. */
const STAKE = "tapline-stake";
let stake = 1;
function readStake() {
  try {
    stake = STAKES.find((one) => String(one) === localStorage.getItem(STAKE)) ?? stake;
  } catch {
    // A browser that blocks site data is told so once the session is opened.
  }
}
readStake();
const named = (dollars: number) => `$${dollars < 1 ? dollars.toFixed(2) : dollars}`;
let ahead = Number.NEGATIVE_INFINITY;
let player: Player | undefined;
let wins: ReturnType<typeof missedWins> | undefined;
/** Undefined until it is read for the first time. */
let money: bigint | undefined;
/** What is left from when the game was played in XLM. */
let oldMoney = 0n;
/** Someone who has won, or seen a few taps end, may want to know how to cash out. */
let hasWon = false;
let cashingOut = false;
let noticeTimer = 0;

/** The engine's clock. Each price says when its block was made, and the one
 * that travelled fastest gives the closest reading. */
const engineNow = () => Date.now() + (Number.isFinite(ahead) ? ahead : 0);

function notice(text: string) {
  $("notice").textContent = text;
  $("notice").classList.toggle("on", !!text);
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => $("notice").classList.remove("on"), Math.max(2500, text.length * 60));
}

const say = (text: string) => {
  $("said").textContent = text;
};

const play = startSounds($<HTMLButtonElement>("mute"));
const chart = new Chart($<HTMLCanvasElement>("chart"), pair, tap);
$("chart").addEventListener("keydown", (e) => {
  if (e.key.startsWith("Arrow") || chart.moved()) say(chart.describe(board));
});
requestAnimationFrame(function frame() {
  const now = engineNow();
  const oldest = now - 30_000;
  while (prices.length && prices[0]!.at < oldest) prices.shift();
  for (const [key, mark] of marks) {
    if (mark.ended && performance.now() - mark.ended > 3000) marks.delete(key);
  }
  chart.draw({ now, prices, board, marks: marks.values(), marked: (c, r) => marks.has(`${c}/${r}`) });
  requestAnimationFrame(frame);
});

for (const link of $("pairs").querySelectorAll("a")) if (link.search === (pair === PAIRS.xlm ? "?xlm" : "")) link.ariaCurrent = "page";
if (pair !== PAIRS.btc) {
  document.title = document.title.replace("Tapline", `Tapline ${pair.name}`);
  $("chart").ariaLabel = $("chart").ariaLabel!.replace("Bitcoin", pair.name);
  $("line").textContent = `The line is ${pair.name}'s price, live.`;
  $("square").textContent = `Each square is five seconds and ${pair.square} of ${pair.name}'s price.`;
  $("keeps").textContent = "In a short test the pool kept about 12 of every 100 staked, three times what it keeps on Bitcoin's.";
  // Who has played before does not see that.
  $("terms").prepend("These squares pay less than Bitcoin's. ");
}
const showStake = choices($("stakes"), STAKES, stake, named, (dollars) => {
  stake = dollars;
  try {
    localStorage.setItem(STAKE, String(dollars));
  } catch {}
});
// Another tab, or the page they come back from, may have changed it.
for (const news of ["storage", "pageshow"]) {
  addEventListener(news, () => {
    readStake();
    showStake(stake);
  });
}

const breaks = new Breaks();
/** Someone who has tapped needs no telling how. */
const TAPPED = "tapline-tapped";
/** They may have money from before that nothing on this page tells of. */
let isBack = false;
function tapped() {
  if ($("start").hidden) return;
  $("start").hidden = true;
  localStorage.setItem(TAPPED, "yes");
}

async function tap(column: number, row: number) {
  const key = `${column}/${row}`;
  const pays = payAt(board, column, row);
  if (!player || marks.has(key)) return;
  if (!pays) {
    play("refused");
    if (board?.pays.some(Boolean)) notice("Tap a square with a number in it.");
    // Of a short break the page does not say so by itself.
    else if (breaks.why && !$("closed").textContent) notice(breaks.why);
    return;
  }
  const cost = inUnits(stake);
  // One who has less than any stake gets new dollars.
  if (money !== undefined && money < cost && money >= inUnits(Math.min(...STAKES))) {
    play("refused");
    return notice("Not enough left for that stake.");
  }
  const mark: Mark = { column, row, stake, payout: units((cost * BigInt(pays)) / 100n), state: "sending" };
  marks.set(key, mark);
  play("tap", { row });
  // The stake is gone at once, and comes back if the tap is not taken.
  if (money !== undefined && money >= cost) {
    money -= cost;
    showMoney();
  }
  tapped();
  let ready = false;
  try {
    if (await player.ready()) notice("Here are 1,000 more test dollars.");
    ready = true;
    const from = performance.now();
    await player.tap(column, row, cost, BigInt(Math.floor(pays * 0.9)));
    landed.add(mark);
    $("speed").textContent = `Last tap confirmed in ${Math.round(performance.now() - from)} ms`;
  } catch (e) {
    console.warn(e);
    if (marks.get(key) === mark) marks.delete(key);
    notice(ready ? why(e) : whyNotReady(e));
    if (!ready || refusal(e) || e instanceof NotTaken) play("refused");
    if (ready && !refusal(e)) resync().catch(console.warn);
    // Also if what else was missed cannot be read: the stake is off the balance.
    void showBalance();
  }
}

function whyNotReady(e: unknown) {
  if (crowdedOut(e)) return "Too many calls from your network just now, so nothing was staked. Wait a few seconds, then tap again.";
  if (!(e instanceof NotTaken)) return "The game did not answer, so nothing was staked. Tap again.";
  if (e.message.startsWith("Too many")) return "Too many people behind your network's address have just started. Tap again in a minute.";
  return `${e.message}.`;
}

function why(e: unknown) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (!refusal(e)) return "No answer to that tap. If it landed, it will show on the board.";
  const text = e instanceof Error ? e.message : "";
  if (text.includes("OddsMoved")) return "The odds moved first. Your stake is untouched.";
  if (text.includes("ColumnFull") || text.includes("StakeTooLarge")) {
    return `The pool cannot cover that much on that square. Try ${stake > Math.min(...STAKES) ? "a smaller stake or " : ""}another square.`;
  }
  if (text.includes("ColumnClosed")) return "That square closed first. Your stake is untouched.";
  if (text.includes("NotOnSale")) return "That square is no longer for sale. Your stake is untouched.";
  if (text.includes("AlreadyTapped")) return "You already have a bet on that square.";
  if (text.includes("Paused")) return "Paused until the price is steady again.";
  return "That tap did not go through. Your stake is untouched.";
}

function log(text: string, link?: string) {
  const item = document.createElement("li");
  const inner = link ? Object.assign(document.createElement("a"), { href: link, target: "_blank" }) : item;
  inner.textContent = text;
  if (inner !== item) item.append(inner);
  $("log").prepend(item);
  while ($("log").children.length > 3) $("log").lastChild!.remove();
  return inner;
}

const short = (account: string) => `${account.slice(0, 4)}…${account.slice(-4)}`;

let balanceReads = 0;
/** Taps that were answered. The event that opens the square may come later. */
const landed = new WeakSet<Mark>();
/** The account the cash-out button names. */
let cashTo: string | undefined;
/** Keeps asking until it knows, or until a later call does. */
async function showBalance() {
  const read = ++balanceReads;
  let answer: Awaited<ReturnType<Player["funds"]>> | undefined;
  while (!answer) {
    try {
      answer = await player!.funds();
    } catch (e) {
      console.warn(e);
      await new Promise((done) => setTimeout(done, 1000));
    }
    if (read !== balanceReads) return;
  }
  // Taps on their way are not in it yet.
  const sending = [...marks.values()].filter((mark) => mark.state === "sending" && !landed.has(mark)).reduce((sum, { stake }) => sum + inUnits(stake), 0n);
  money = answer.held > sending ? answer.held - sending : 0n;
  showMoney(!answer.held && !answer.may);
}

/** `none`: before a first tap there is nothing to tell yet. */
function showMoney(none = false) {
  $("balance").querySelector("b")!.textContent = none ? "–" : dollars(money!);
  showCash();
}

/** What a square paid, on its way into the balance. */
function showPaid(paid: bigint) {
  if (money === undefined) return;
  money += paid;
  showMoney();
  const up = Object.assign(document.createElement("i"), { textContent: `+$${exactly(units(paid))}`, ariaHidden: "true" });
  up.onanimationend = () => up.remove();
  $("balance").append(up);
}

/** The way out: the button in the header, and what it opens. */
function showCash() {
  // Less than a cent would read as nothing.
  const some = money !== undefined && money >= DOLLAR / 100n;
  $("cash").hidden = !oldMoney && !(some && (isBack || settled.size));
  if ($("cash").hidden && !cashingOut) $("out").hidden = true;
  $("sum").textContent = some ? `Cash out ${dollars(money!)}` : "Cash out";
  cashTo = player!.payee;
  $("again").hidden = !some || !cashTo;
  if (cashTo) $("again").textContent = `Send it to ${short(cashTo)}`;
  $("new").hidden = !some;
  $("old").hidden = !oldMoney;
  $("old").textContent = `Send back ${xlm(oldMoney)} XLM from before`;
}

/** XLM from when the game was played in that. Bets of then may still be settled, which this page hears nothing of. */
async function readOld() {
  oldMoney = await player!.balance();
  showCash();
}

/** `live` is an event as it happens; one read back later makes no sound. */
function take(event: ReturnType<typeof decodeTap>, live = false) {
  if (!event) return;
  const { column, row, stake } = event.fields;
  const key = `${column}/${row}`;
  const mark = marks.get(key);
  if (event.name === "SettleEvent") {
    const { paid } = event.fields;
    settled.add(key);
    // It ended while the other board was open, or none.
    if (!mark) wins!.add(pair.name, [event]);
    if (!mark || mark.ended) return;
    mark.state = paid === 0n ? "lost" : paid === stake ? "back" : "won";
    mark.ended = performance.now();
    const isFirst = live && paid > stake && !hasWon && !player!.payee && !document.hidden;
    if (isFirst) wins!.shown(pair.name, event);
    // Whoever looks sees it on the board, unless this is late news of a square that has left it. A page that stood still
    // hears old prices first, so what time it is shows a moment later.
    else if (paid) setTimeout(() => {
      const hasLeft = engineNow() / 1000 > (Number(column) + 2) * COLUMN;
      if (hasLeft || document.hidden) wins!.add(pair.name, [event]);
      else wins!.shown(pair.name, event);
    }, 1000);
    if (paid > stake) hasWon = true;
    if (isFirst) notice(`You won! $${exactly(units(paid))} is yours. "Cash out" sends your balance to an account of your own.`);
    if (live && paid) showPaid(paid);
    if (live) play(mark.state, { row: mark.row, times: Number(paid) / Number(stake) });
    say({ won: "Touched. You were paid ", lost: "Missed. You lost ", back: "Refunded " }[mark.state] + `$${exactly(units(paid || stake))}.`);
  } else if (!settled.has(key)) {
    const payout = units(event.fields.payout);
    // The odds may have moved a little on the way, so only this figure is the bet.
    if (mark?.state !== "open") say(`${named(units(stake))} placed. It pays $${exactly(payout)} if the line touches it in the next ${Math.max(1, (Number(column) + 1) * COLUMN - Math.floor(engineNow() / 1000))} seconds.`);
    marks.set(key, { column: Number(column), row: Number(row), stake: units(stake), payout, state: "open", opened: performance.now() });
  }
}

/** Reads what the stream may have missed: the balance and this player's bets. */
async function resync() {
  void showBalance();
  if (!cashingOut) readOld().catch(console.warn);
  if (!localStorage.getItem(TAPPED)) return;
  const asked = performance.now();
  const { taps, settlements, isWhole } = await player!.history();
  for (const event of settlements) take(event);
  for (const event of taps) take(event);
  const gone = isWhole ? undone(marks, taps, asked) : [];
  for (const key of gone) marks.delete(key);
  if (gone.length) notice("The session restarted and undid your last tap. You have your stake back.");
  void showBalance();
}

/** Where money can go: an account behind a passkey, one in a wallet, or one whose key this page has. */
type How = "passkey" | "wallet" | "test";

/** An account of the player's own that can be paid the game's dollars. */
async function accountOf({ status: { network } }: Flyby, how: How) {
  if (how === "passkey") {
    step("Making an account that only you can spend from, with a passkey");
    return (await passkey(network, "Tapline", 100n * TOKEN)).address;
  }
  if (how === "wallet") step("Pick your wallet");
  const owner = how === "wallet" ? await connect(WALLET_LOOK) : player!.own;
  const account = addressOf(owner);
  step(`Looking up ${short(account)}`);
  if (await needsMemo(network, account)) throw new NotTaken("That address needs a memo, which a cash-out cannot carry. Use an account of your own, not an exchange's");
  await trust(network, owner, player!.token, () => step("Approve one thing in your wallet: that your account may hold TESTUSD, the test dollar"));
  return account;
}

function step(text: string) {
  $("step").textContent = text;
}

/** Sends the dollars to an account, or the old XLM back to where it came from. Taps go on meanwhile. */
async function cashOut(flyby: Flyby, how?: How | "old") {
  if (cashingOut) return;
  cashingOut = true;
  const buttons = [...$("out").querySelectorAll<HTMLButtonElement>("button:not(#stay)")];
  for (const button of buttons) button.disabled = true;
  let to = how === "old" ? player!.account : cashTo;
  let sending = false;
  try {
    if (how && how !== "old") {
      player!.payee = to = await accountOf(flyby, how);
      // They went back to playing meanwhile.
      if ($("out").hidden) throw new NotTaken(`Your account ${short(to)} is ready, and nothing was sent. "Cash out" sends to it`);
      // Taps went on meanwhile.
      if (!(await player!.funds()).held) throw new NotTaken("Your account is ready, but there is nothing to send right now");
    }
    if (!how && !(await isTrusting(flyby.status.network, to!, player!.token))) {
      player!.payee = undefined;
      throw new NotTaken(`${short(to!)} does not hold test dollars any more, so nothing was sent. Pick where they go again`);
    }
    sending = true;
    step(`Sending it to ${short(to!)}`);
    let line: Node | undefined;
    const paid = () => {
      if (line) line.textContent = `${sum} is on Stellar`;
    };
    const amount = await (how === "old" ? player!.cashOut(to!, paid) : player!.cashOutDollars(to!, paid));
    const sum = how === "old" ? `${xlm(amount)} XLM` : dollars(amount);
    if (how === "old") oldMoney = 0n;
    play("cashed");
    line = log(`${sum} on its way to ${short(to!)}`, explorer(flyby, to!.startsWith("C") ? "contract" : "account", to!));
    $("out").hidden = true;
  } catch (e) {
    console.error(e);
    notice(sending ? whyNotSent(e, how) : whyNoAccount(e, how));
  } finally {
    cashingOut = false;
    step("");
    for (const button of buttons) button.disabled = false;
    resync().catch(console.warn);
  }
}

function whyNotSent(e: unknown, how?: string) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (refusal(e)) return "The cash-out was refused. Your balance is untouched.";
  if (how === "old") return "No answer to that. If it went through, its button goes away in a moment.";
  return "No answer to the cash-out. Your balance will show whether it went through.";
}

function whyNoAccount(e: unknown, how?: string) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (e instanceof WalletError) return how === "passkey" ? "You did not confirm it on your device, so nothing was sent." : "You did not approve it in a wallet, so nothing was sent.";
  if (String(e).includes("did not sign this transaction")) {
    return "Your wallet signed for another account or network, so nothing was sent. Set it to testnet and the account you chose.";
  }
  return "Your account is not ready yet, and nothing was sent. Try again.";
}

const onTestnet = ({ status }: Flyby) => status.network.passphrase.startsWith("Test");

function explorer(flyby: Flyby, kind: string, id: string) {
  if (!onTestnet(flyby)) return;
  return `https://stellar.expert/explorer/testnet/${kind}/${id}`;
}

const DOWN = "The game is not running right now";
const SILENT = silent(undefined, DOWN);
const OFFLINE = "You are offline. The board comes back with your connection.";
const NO_PRICE = "No live price right now";
const LATE = "Short break: the price is late. Your squares stay.";
const RACING = "Short break: the price moves too fast. Your squares stay.";
/** Why nobody can tap, if so. */
function closed(why: string) {
  const text = breaks.show(why, performance.now(), why === LATE || why === RACING);
  if ($("closed").textContent !== text) $("closed").textContent = text;
  $("meanwhile").hidden = why !== SILENT && why !== NO_PRICE && !why.startsWith("Too many calls");
}

// From the start: a page from before a new session must not go on with it.
// Bitcoin's is made anew with every session, XLM's may not be.
for (const file of new Set([PAIRS.btc.file, pair.file])) whenMoved(`/${file}`, () => location.reload());

async function open() {
  const market = await marketIn(pair.file);
  if (!market) {
    // XLM has none here, and Bitcoin's goes on.
    if (pair === PAIRS.xlm) location.replace("/");
    throw new Error(`There is no market in ${pair.file}`);
  }
  // Deposits go to the hub this page was made for, whatever answers at the gateway's address.
  const flyby = await openFlyby(GATEWAY, { expect: market });
  const app = engineAddress(market.app);
  const feed = engineAddress(flyby.status.feeds.find(({ name }) => name === pair.feed)!.engine);
  const { client } = flyby;
  // Bets on the other board go on, and are paid into the same balance.
  const other = await marketIn(otherPair.file);
  $("pairs").hidden = !other;
  const elsewhere = other && new Player(flyby, engineAddress(other.app));
  wins = missedWins(
    localStorage,
    ({ paid, squares }) => notice(`You got $${exactly(units(paid))} back from ${squares > 1 ? `${squares} squares` : "a square"} you were not looking at.`),
    () => !document.hidden,
  );
  document.addEventListener("visibilitychange", wins.show);
  /** What the stream missed of the other board, as each is a page of its own and a square may win while one makes way
   * for the other. Who never tapped has no bets there. */
  const missed = async () => {
    if (!elsewhere || !localStorage.getItem(TAPPED)) return;
    wins!.add(otherPair.name, (await elsewhere.history()).settlements);
  };
  player = new Player(flyby, app);
  whenClosing(flyby);
  const me = player.address.join();
  $("start").hidden = isBack = !!localStorage.getItem(TAPPED);
  void showBalance();
  setInterval(() => void (document.hidden || readOld().catch(console.warn)), 15_000);
  // A page that nobody is at asks for no dollars. One who moves the pointer or presses a key has them before the first tap.
  const early = () => {
    if (document.hidden) return;
    removeEventListener("pointermove", early);
    removeEventListener("keydown", early);
    document.removeEventListener("visibilitychange", early);
    player!.ready().then(showBalance, console.warn);
  };
  addEventListener("pointermove", early);
  addEventListener("keydown", early);
  // A finger gives no sign before it taps, so there someone who stays is enough.
  if (matchMedia("(pointer: coarse)").matches) {
    setTimeout(early, 1000);
    document.addEventListener("visibilitychange", early);
  }
  closed("");
  $("none").hidden = $("passkey").hidden = !onTestnet(flyby) || !("PublicKeyCredential" in window);
  $("connect").hidden = !onTestnet(flyby);
  $("test").hidden = onTestnet(flyby);
  $("cash").onclick = () => {
    $("out").hidden = !$("out").hidden;
    if (!$("out").hidden) $("out").querySelector<HTMLElement>("button:not([hidden]):not(:disabled)")?.focus();
  };
  $("stay").onclick = () => {
    $("out").hidden = true;
    $("cash").focus();
  };
  $("out").onkeydown = (e) => {
    if (e.key === "Escape") $("stay").click();
  };
  $("again").onclick = () => void cashOut(flyby);
  $("passkey").onclick = () => void cashOut(flyby, "passkey");
  $("connect").onclick = () => void cashOut(flyby, "wallet");
  $("test").onclick = () => void cashOut(flyby, "test");
  $("old").onclick = () => void cashOut(flyby, "old");

  /** The line from before this page listened. */
  const before = async (at: number) => {
    const kept = await lately(client, feed, at, PAST).catch(() => []);
    prices.unshift(...kept.filter((p) => p.at < (prices[0]?.at ?? 0)));
  };
  let heard = performance.now();
  flyby.follow({
    contracts: [feed, app, ...(other ? [engineAddress(other.app)] : [])],
    connected: () => Promise.all([resync(), missed()]),
    take: (events) => {
      let mine = false;
      for (const e of events) {
        const quote = flyby_engine.v0_1.PriceEvent.decode(e);
        if (quote) {
          const at = Number(quote.fields.at / 1_000_000n);
          ahead = clockGap(ahead, at - Date.now());
          heard = performance.now();
          // The board goes by what the chart shows, which is after the next frame.
          if (!prices.length) {
            requestAnimationFrame(() => void ask());
            void before(at);
          }
          remember(prices, at, Number(quote.fields.price) / 1e8);
          continue;
        }
        const event = decodeTap(e);
        if (event?.topics.player.join() !== me) continue;
        if (e.contract === other?.app) {
          if (event.name === "SettleEvent") {
            const { paid, stake } = event.fields;
            if (paid) play(paid > stake ? "won" : "back", { row: 0, times: Number(paid) / Number(stake) });
            wins!.add(otherPair.name, [event]);
          }
          player!.changed(BigInt(e.block));
          mine = true;
          continue;
        }
        take(event, true);
        player!.changed(BigInt(e.block));
        mine = true;
      }
      if (mine) void showBalance();
      const last = prices.at(-1);
      if (last) $("price").textContent = `$${last.price.toLocaleString("en-US", { minimumFractionDigits: pair.digits, maximumFractionDigits: pair.digits })}`;
    },
  });

  // The contract sells nothing until it has a minute of unbroken prices.
  const whyClosed = async () => {
    const { value } = await FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined });
    if (performance.now() - heard > 3000) return NO_PRICE;
    const left = value ? Number(value.since) + 60 - Math.floor(engineNow() / 1000) : 60;
    if (left > 0) return `Squares open in ${left} s`;
    // It takes no taps on a price older than half a second.
    const late = engineNow() - Number(value!.at / 1_000_000n) > 500;
    if (late) return LATE;
    const racing = [value!.fast, value!.slow].some((level) => level > BigInt(FASTEST) * pair.row);
    if (racing) return RACING;
    // The first column that still takes taps.
    const next = columnAt(engineNow() + Number(pair.lead) * 1000) + 1;
    const unsold = whyUnsold(next, engineNow());
    if (unsold) return unsold;
    // The keeper opens each column well before, unless the contract says that the pool loses too fast.
    const { value: room } = await Tapline.v0_1.room.view({ client, address: app, args: { column: BigInt(next) } });
    return room === null ? "No new squares for now: the pool lost too much lately, or its keeper is away" : "No square is open right now";
  };

  let asking = false;
  let answered = 0;
  let failed: unknown;
  const ask = async () => {
    $("of").textContent = `${pair.name} ${$("price").textContent && performance.now() - heard > 3000 ? "was" : "now"}`;
    // The first price takes a moment. After that, no price is something to say.
    if (document.hidden || (!prices.length && performance.now() - heard < 3000)) {
      answered = performance.now();
      return;
    }
    // A stuck session may leave a question open for a minute.
    if (performance.now() - answered > 3000) {
      board = undefined;
      closed(navigator.onLine ? silent(failed, DOWN) : OFFLINE);
    }
    if (asking) return;
    asking = true;
    try {
      const column = columnAt(engineNow()) + 1;
      const row = Math.max(0, chart.bottom);
      const args = { column: BigInt(column), columns: BigInt(COLUMNS), row: BigInt(row), rows: BigInt(ROWS) };
      const { value } = await Tapline.v0_1.board.view({ client, address: app, args });
      board = { column, row, pays: value.map(Number) };
      closed(prices.length && board.pays.some(Boolean) ? "" : await whyClosed());
      answered = performance.now();
      failed = undefined;
    } catch (e) {
      failed = e;
      console.warn(e);
    } finally {
      asking = false;
    }
  };
  setInterval(ask, 200);
}

let failure: unknown;
while (!(await open().then(() => true, (e) => (failure = e, console.warn(e))))) {
  closed(failure instanceof DOMException && failure.name === "SecurityError"
    ? "Your browser blocks this site from storing your key, so you cannot play. Allow site data and reload."
    : silent(failure, DOWN));
  await new Promise((done) => setTimeout(done, 3000));
}
