import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/martian-mono";
import "./style.css";
import { type ContractSigner, engineAddress, type Flyby, NotTaken, openFlyby, refusal, type StellarSigner } from "@flyby/sdk";
import { flyby_engine, FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { type How, TooLittle } from "../../account.ts";
import { clockGap } from "../../clock.ts";
import { whenClosing } from "../../closing.ts";
import { whenMoved } from "../../moved.ts";
import { passkey } from "../../passkey.ts";
import { connect, WalletError } from "../../wallet.ts";
import { type Board, Chart, type Mark, payAt, ROWS } from "./chart.ts";
import { COLUMN, COLUMNS, columnAt, remember, ROW, XLM } from "./market.ts";
import { FASTEST, whyUnsold } from "./odds.ts";
import { Player, steps as setUp } from "./player.ts";
import { startSounds } from "./sounds.ts";
import { Tapline } from "./tapline.ts";
import { decodeTap, undone } from "./taps.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const STAKES = [1, 2, 5];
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
const xlm = (amount: bigint) => Number(amount) / Number(XLM);

const prices: { at: number; price: number }[] = [];
const marks = new Map<string, Mark>();
const settled = new Set<string>();
let board: Board | undefined;
let stake = STAKES[0]!;
let ahead = Number.NEGATIVE_INFINITY;
let player: Player | undefined;
let money = 0n;
let settingUp = false;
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
const chart = new Chart($<HTMLCanvasElement>("chart"), tap);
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

for (const amount of STAKES) {
  const button = document.createElement("button");
  button.type = "button";
  button.role = "radio";
  button.textContent = `${amount} XLM`;
  button.ariaChecked = String(amount === stake);
  button.onclick = () => {
    stake = amount;
    for (const b of $("stakes").children) b.ariaChecked = String(b === button);
  };
  $("stakes").append(button);
}

async function tap(column: number, row: number) {
  if (!player || !money) return;
  const key = `${column}/${row}`;
  const pays = payAt(board, column, row);
  if (marks.has(key)) return;
  if (!pays) return play("refused");
  if (money < BigInt(stake) * XLM) {
    play("refused");
    return notice("Not enough left for that stake");
  }
  const mark: Mark = { column, row, stake, payout: (stake * pays) / 100, state: "sending" };
  marks.set(key, mark);
  play("tap", { row });
  const from = performance.now();
  try {
    await player.tap(column, row, BigInt(stake) * XLM, BigInt(Math.floor(pays * 0.9)));
    $("speed").textContent = `Last tap confirmed in ${Math.round(performance.now() - from)} ms`;
  } catch (e) {
    console.warn(e);
    if (marks.get(key) === mark) marks.delete(key);
    notice(why(e));
    if (refusal(e) || e instanceof NotTaken) play("refused");
    if (!refusal(e)) resync().catch(console.warn);
  }
}

function why(e: unknown) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (!refusal(e)) return "No answer to that tap. If it landed, it will show on the board.";
  const text = e instanceof Error ? e.message : "";
  if (text.includes("OddsMoved")) return "The odds moved first. Your stake is untouched.";
  if (text.includes("ColumnFull") || text.includes("StakeTooLarge")) {
    return `The pool cannot cover that much on that square. Try ${stake > Math.min(...STAKES) ? "a smaller stake or " : ""}another square.`;
  }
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
/** The account the cash-out button names. */
let cashTo = "";
/** Keeps asking until it knows, or until a later call does. */
async function showBalance() {
  const read = ++balanceReads;
  let answer: [bigint, bigint] | undefined;
  while (!answer) {
    try {
      answer = await Promise.all([player!.balance(), player!.allowed()]);
    } catch (e) {
      console.warn(e);
      await new Promise((done) => setTimeout(done, 1000));
    }
    if (read !== balanceReads) return;
  }
  const [now, allowed] = answer;
  money = now;
  $("balance").querySelector("b")!.textContent = `${xlm(money).toFixed(2)} XLM`;
  $("cash").hidden = !money;
  cashTo = player!.account;
  $("cash").textContent = player!.chosen ? `Cash out to ${short(cashTo)}` : "Cash out";
  const waiting = [...marks.values()].some((m) => !m.ended);
  if (!settingUp) $("start").hidden = waiting || (money >= XLM && allowed >= BigInt(Math.max(...STAKES)) * XLM);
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
    if (!mark || mark.ended) return;
    mark.state = paid === 0n ? "lost" : paid === stake ? "back" : "won";
    mark.ended = performance.now();
    if (live) play(mark.state, { row: mark.row, times: Number(paid) / Number(stake) });
    say({ won: "Touched. You were paid ", lost: "Missed. You lost ", back: "Refunded " }[mark.state] + `${xlm(paid || stake).toFixed(2)} XLM.`);
  } else if (!settled.has(key)) {
    const payout = xlm(event.fields.payout);
    // The odds may have moved a little on the way, so only this figure is the bet.
    if (mark?.state !== "open") say(`${xlm(stake)} XLM placed. It pays ${payout.toFixed(2)} if the line touches it.`);
    marks.set(key, { column: Number(column), row: Number(row), stake: xlm(stake), payout, state: "open", opened: performance.now() });
  }
}

/** Reads what the stream may have missed: the balance and this player's bets. */
async function resync() {
  const asked = performance.now();
  const [taps, settlements] = await player!.history();
  for (const event of settlements!) take(event);
  for (const event of taps!) take(event);
  const gone = undone(marks, taps!, asked);
  for (const key of gone) marks.delete(key);
  if (gone.length) notice("The session restarted and undid your last tap. You have your stake back.");
  void showBalance();
}

async function begin(flyby: Flyby, how: How) {
  const buttons = [$<HTMLButtonElement>("play"), $<HTMLButtonElement>("passkey"), $<HTMLButtonElement>("connect")];
  const steps = $("steps");
  for (const button of buttons) button.disabled = true;
  const at = (step: number) => [...steps.children].forEach((li, i) => {
    li.className = i < step ? "" : i === step ? "now" : "todo";
  });
  const showSteps = () => {
    settingUp = true;
    notice("");
    steps.hidden = false;
    steps.replaceChildren(
      ...setUp(how).map((text) => Object.assign(document.createElement("li"), { textContent: text })),
    );
    at(0);
  };
  let wallet: StellarSigner | ContractSigner | undefined;
  try {
    if (how === "wallet") wallet = await connect(WALLET_LOOK);
    if (how === "passkey") {
      showSteps();
      wallet = await passkey(flyby.status.network, "Tapline", 100n * XLM);
    }
  } catch (e) {
    console.warn(e);
    notice(
      how === "wallet"
        ? e instanceof WalletError ? "No wallet connected." : "The wallet list did not load. Try again."
        : e instanceof WalletError ? "No passkey was used, so nothing was sent." : "Your account is not ready yet. Press the button to try again.",
    );
    settingUp = false;
    steps.hidden = true;
    for (const button of buttons) button.disabled = false;
    return;
  }
  showSteps();
  try {
    await player!.start(
      at,
      (hash) => log("Deposited 100 XLM on Stellar", explorer(flyby, "tx", hash)),
      wallet,
    );
    settingUp = false;
    await showBalance();
    $("chart").focus();
  } catch (e) {
    console.error(e);
    notice(whyNot(e));
  } finally {
    settingUp = false;
    for (const button of buttons) button.disabled = false;
    steps.hidden = true;
    void showBalance();
  }
}

function whyNot(e: unknown) {
  const text = String(e);
  if (e instanceof NotTaken) return `${e.message}.`;
  if (e instanceof TooLittle) return "That account has too little test XLM for a deposit of 100. Add some, or play with test money.";
  if (e instanceof WalletError) return "You did not approve the deposit, so nothing was sent.";
  if (text.includes("did not sign this transaction")) {
    return "Your wallet signed for another account or network, so nothing was sent. Set it to testnet and the account you chose.";
  }
  if (text.includes("OverCap")) {
    return "This session holds all the XLM it may, so it cannot take your deposit. The practice board on the front page still works.";
  }
  return "Setting up did not finish. Press the button to try again.";
}

const onTestnet = ({ status }: Flyby) => status.network.passphrase.startsWith("Test");

function explorer(flyby: Flyby, kind: string, id: string) {
  if (!onTestnet(flyby)) return;
  return `https://stellar.expert/explorer/testnet/${kind}/${id}`;
}

const SILENT = "The game is not running right now. Trying again.";
const NO_PRICE = "No live price right now";
/** Why nobody can tap, if so. */
function closed(why: string) {
  if ($("closed").textContent !== why) $("closed").textContent = why;
  $("meanwhile").hidden = why !== SILENT && why !== NO_PRICE;
}

// From the start: a page from before a new session must not go on with it.
whenMoved("/market.json", () => location.reload());

async function open() {
  const market = await fetch("/market.json").then((r) => r.json() as Promise<{ hub: string; operator: number; app: string }>);
  // Deposits go to the hub this page was made for, whatever answers at the gateway's address.
  const flyby = await openFlyby(GATEWAY, { expect: market });
  const app = engineAddress(market.app);
  const feed = engineAddress(flyby.status.feeds[0]!.engine);
  const { client } = flyby;
  player = new Player(flyby, app);
  whenClosing(flyby);
  const me = player.address.join();
  void showBalance();
  $("play").onclick = () => void begin(flyby, "test");
  $<HTMLButtonElement>("play").disabled = false;
  $("connect").onclick = () => void begin(flyby, "wallet");
  $("connect").hidden = !onTestnet(flyby);
  $("passkey").onclick = () => void begin(flyby, "passkey");
  $("passkey").hidden = !onTestnet(flyby) || !("PublicKeyCredential" in window);
  $("closed").textContent = "";
  $("cash").onclick = async () => {
    const button = $<HTMLButtonElement>("cash");
    button.disabled = true;
    try {
      const to = cashTo;
      const account = explorer(flyby, "account", to);
      let line: Node | undefined;
      const amount = await player!.cashOut(to, () => {
        if (line) line.textContent = `${xlm(amount).toFixed(2)} XLM back on Stellar`;
      });
      play("cashed");
      line = log(`${xlm(amount).toFixed(2)} XLM on its way back to Stellar`, account);
      await showBalance();
    } catch (e) {
      console.error(e);
      notice(
        e instanceof NotTaken ? `${e.message}.` : refusal(e)
          ? "The cash-out was refused. Your balance is untouched."
          : "No answer to the cash-out. Your balance will show whether it went through.",
      );
      resync().catch(console.warn);
    } finally {
      button.disabled = false;
    }
  };

  let heard = performance.now();
  flyby.follow({
    contracts: [feed, app],
    connected: resync,
    take: (events) => {
      let mine = false;
      for (const e of events) {
        const quote = flyby_engine.v0_1.PriceEvent.decode(e);
        if (quote) {
          const at = Number(quote.fields.at / 1_000_000n);
          ahead = clockGap(ahead, at - Date.now());
          heard = performance.now();
          remember(prices, at, Number(quote.fields.price) / 1e8);
          continue;
        }
        const event = decodeTap(e);
        if (event?.topics.player.join() !== me) continue;
        take(event, true);
        player!.changed(BigInt(e.block));
        mine = true;
      }
      if (mine) void showBalance();
      const last = prices.at(-1);
      if (last) $("price").textContent = `$${last.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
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
    if (late) return "Paused while prices arrive late";
    const racing = [value!.fast, value!.slow].some((level) => level > BigInt(FASTEST) * ROW);
    if (racing) return "Paused while the price moves this fast";
    return whyUnsold(columnAt(engineNow()) + 1, engineNow()) ?? "No squares are on sale right now";
  };

  let asking = false;
  let answered = 0;
  setInterval(async () => {
    // The first price takes a moment. After that, no price is something to say.
    if (document.hidden || (!prices.length && performance.now() - heard < 3000)) {
      answered = performance.now();
      return;
    }
    // A stuck session may leave a question open for a minute.
    if (performance.now() - answered > 3000) {
      board = undefined;
      closed(SILENT);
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
    } catch (e) {
      console.warn(e);
    } finally {
      asking = false;
    }
  }, 200);
}

let failure: unknown;
while (!(await open().then(() => true, (e) => (failure = e, console.warn(e))))) {
  closed(failure instanceof DOMException && failure.name === "SecurityError"
    ? "Your browser blocks this site from storing your key, so you cannot play. Allow site data and reload."
    : SILENT);
  await new Promise((done) => setTimeout(done, 3000));
}
