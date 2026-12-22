import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/martian-mono";
import "./style.css";
import { engineAddress, type Flyby, openFlyby } from "@flyby/sdk";
import { flyby_engine, FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { type Board, Chart, type Mark, payAt, ROWS } from "./chart.ts";
import { COLUMN, COLUMNS, columnAt, XLM } from "./market.ts";
import { Player, STEPS } from "./player.ts";
import { decodeEvent, Tapline } from "./tapline.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const STAKES = [1, 2, 5];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const xlm = (amount: bigint) => Number(amount) / Number(XLM);

const prices: { at: number; price: number }[] = [];
const marks = new Map<string, Mark>();
let board: Board | undefined;
let stake = STAKES[0]!;
let ahead = Number.NEGATIVE_INFINITY;
let player: Player | undefined;
let money = 0n;
let noticeTimer = 0;

/** The engine's clock. Each price says when its block was made, and the one
 * that travelled fastest gives the closest reading. */
const engineNow = () => Date.now() + (Number.isFinite(ahead) ? ahead : 0);

function notice(text: string) {
  $("notice").textContent = text;
  $("notice").classList.add("on");
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => $("notice").classList.remove("on"), 2500);
}

const chart = new Chart($<HTMLCanvasElement>("chart"), tap);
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
  if (!pays || marks.has(key)) return;
  if (money < BigInt(stake) * XLM) return notice("Not enough left for that stake");
  const mark: Mark = { column, row, stake, payout: (stake * pays) / 100, state: "sending" };
  marks.set(key, mark);
  const from = performance.now();
  try {
    await player.tap(column, row, BigInt(stake) * XLM, BigInt(Math.floor(pays * 0.9)));
    $("speed").textContent = `Last tap confirmed in ${Math.round(performance.now() - from)} ms`;
  } catch (e) {
    console.warn(e);
    if (mark.state === "sending") marks.delete(key);
    notice(why(e));
  }
}

function why(e: unknown) {
  const text = e instanceof Error ? e.message : "";
  if (text.includes("OddsMoved")) return "The odds moved first. Your stake is untouched.";
  if (text.includes("ColumnFull") || text.includes("StakeTooLarge")) {
    return "That square is full. Try a smaller stake or another square.";
  }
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
}

async function showBalance() {
  if (!player) return;
  money = await player.balance();
  $("balance").querySelector("b")!.textContent = `${xlm(money).toFixed(2)} XLM`;
  $("cash").hidden = !money;
}

async function begin(flyby: Flyby) {
  const play = $<HTMLButtonElement>("play");
  const steps = $("steps");
  play.disabled = true;
  steps.hidden = false;
  steps.replaceChildren(
    ...STEPS.map((text) => Object.assign(document.createElement("li"), { textContent: text })),
  );
  try {
    const hash = await player!.start((step) => {
      [...steps.children].forEach((li, i) => {
        li.className = i < step ? "" : i === step ? "now" : "todo";
      });
    });
    log("Deposited 100 XLM on Stellar", hash && explorer(flyby, "tx", hash));
    await showBalance();
    $("start").hidden = true;
  } catch (e) {
    console.error(e);
    notice("Setting up did not finish. Press the button to try again.");
  } finally {
    play.disabled = false;
    steps.hidden = true;
  }
}

function explorer({ status }: Flyby, kind: string, id: string) {
  if (!status.network.passphrase.startsWith("Test")) return;
  return `https://stellar.expert/explorer/testnet/${kind}/${id}`;
}

async function open() {
  const [flyby, market] = await Promise.all([
    openFlyby(GATEWAY),
    fetch("/market.json").then((r) => r.json() as Promise<{ app: string }>),
  ]);
  const app = engineAddress(market.app);
  const feed = engineAddress(flyby.status.feeds[0]!.engine);
  const { client } = flyby;
  player = new Player(flyby, app);
  const me = player.address.join();
  await showBalance();
  $("start").hidden = money > 0n;
  $("play").onclick = () => void begin(flyby);
  $("cash").onclick = async () => {
    const button = $<HTMLButtonElement>("cash");
    button.disabled = true;
    try {
      const amount = await player!.cashOut();
      const account = explorer(flyby, "account", player!.stellar.publicKey());
      log(`Sent ${xlm(amount).toFixed(2)} XLM back to Stellar`, account);
      await showBalance();
      $("start").hidden = money > 0n;
    } catch (e) {
      console.error(e);
      notice("The cash-out did not go through. Your balance is untouched.");
    } finally {
      button.disabled = false;
    }
  };

  flyby.follow({
    contracts: [feed, app],
    connected: () => void showBalance(),
    take: (events) => {
      for (const e of events) {
        const quote = flyby_engine.v0_1.PriceEvent.decode(e);
        if (quote) {
          const at = Number(quote.fields.at / 1_000_000n);
          ahead = Math.max(ahead, at - Date.now());
          prices.push({ at, price: Number(quote.fields.price) / 1e8 });
          continue;
        }
        const event = decodeEvent(e);
        if (event?.topics.player.join() !== me) continue;
        const { column, row } = event.fields;
        const key = `${column}/${row}`;
        if (event.name === "TapEvent") {
          const { stake, payout } = event.fields;
          const mark = { column: Number(column), row: Number(row), stake: xlm(stake), payout: xlm(payout) };
          marks.set(key, { ...mark, state: "open" });
        } else {
          const { paid, stake } = event.fields;
          const mark = marks.get(key);
          if (mark) {
            mark.state = paid === 0n ? "lost" : paid === stake ? "back" : "won";
            mark.ended = performance.now();
          }
        }
        void showBalance();
      }
      const last = prices.at(-1);
      if (last) $("price").textContent = `$${last.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    },
  });

  // The contract sells nothing until it has a minute of unbroken prices.
  const whyClosed = async () => {
    const { value } = await FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined });
    const left = value ? Number(value.since) + 60 - Math.floor(engineNow() / 1000) : 60;
    return left > 0 ? `Squares open in ${left} s` : "Paused until the price is steady again";
  };

  let asking = false;
  setInterval(async () => {
    if (asking || document.hidden || !prices.length) return;
    asking = true;
    try {
      const column = columnAt(engineNow()) + 1;
      const row = Math.max(0, chart.bottom);
      const args = { column: BigInt(column), columns: BigInt(COLUMNS), row: BigInt(row), rows: BigInt(ROWS) };
      const { value } = await Tapline.v0_1.board.view({ client, address: app, args });
      board = { column, row, pays: value.map(Number) };
      const text = board.pays.some(Boolean) ? "" : await whyClosed();
      if ($("closed").textContent !== text) $("closed").textContent = text;
    } catch (e) {
      board = undefined;
      console.warn(e);
    } finally {
      asking = false;
    }
  }, 200);
}

open().catch((e) => {
  console.error(e);
  notice("The game is not running right now.");
});
