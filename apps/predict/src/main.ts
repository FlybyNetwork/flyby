import { engineAddress, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { countUp } from "../../arrival.ts";
import { $, buttons, choices, guesses, whyNot } from "../../buttons.ts";
import { sessionClock } from "../../clock.ts";
import { txPage } from "../../explorer.ts";
import { join } from "../../join.ts";
import { lately } from "../../lately.ts";
import { Told, xlm } from "../../money.ts";
import { startMoney } from "../../panel.ts";
import { NotSignedIn, startSignIn } from "../../signin.ts";
import { isSure } from "../../why.ts";
import { away, type Bet, chip, forgotten, gain, lostSight, PAYS, type Price, RUNS_MS, STALE_MS, written } from "./bets.ts";
import { Board, isGone } from "./board.ts";
import { ago, betsOf, readKept, rowsOf } from "./kept.ts";
import { BetEvent, isFrom, LANDS_MS, Player, SettleEvent, START } from "./player.ts";
import { Practice } from "./practice.ts";
import { startSounds } from "./sounds.ts";
import { type Settled, Table } from "./table.ts";

/** Without a price for this long the page says so, and no bet is said to win. */
const SILENT_MS = 3000;
/** So long the line is kept. */
const PAST_MS = 20_000;
/** The session ends a bet by itself. After this long the page asks it to. */
const OVERDUE_MS = 10_000;
/** Without word of its end for this long, the page looks for it. */
const LATE_MS = 1500;
/** What a bet can be, in XLM or points. */
const STAKES = [1, 5, 25];
const MOST = 5;
const NO_PRICE = "No live price right now";
const AWAY_MS = 10_000;
/** So long a round of the earlier contracts took. */
const ROUND_MS = 12_000;
/** So often the page reads the market when nothing happens. */
const LOOKS_MS = 12_000;
/** What failed there is tried again after this long at most, and sooner at first. */
const PAUSE_MS = 600_000;
/** Whoever works on the page has to fill the bank, so a copy names its own command. */
const EMPTY = import.meta.env?.DEV
  ? "The bank is nearly empty, so nothing was bet. This fills it for as long as it runs: npm run house -w @flyby/predict"
  : "Our bank is nearly empty right now, so nothing was bet. Try again later.";
const ONCE = "predict-same-told";

const REFUSED = {
  NotHere: "The market takes no bets right now, so nothing was bet. Try again in a few seconds.",
  NoPrice: "The price was a moment late, so nothing was bet. Press again.",
  TooSmall: "That bet is too small, so nothing was bet.",
  TooLarge: "That's more than our bank takes from one player right now, so nothing was bet. Bet less, or wait for a bet to end.",
  SideFull: "Our bank has as much on that side as it takes, so nothing was bet. Try again in ten seconds, or the other side.",
  TooMany: "You have as many bets open as there can be. Wait for one to end.",
};

const play = startSounds($<HTMLButtonElement>("mute"));
const joined = join();
const table = new Table();
const practice = new Practice();
const inBets = () => table.running.reduce((all, { stake }) => all + stake, 0);
let balance = 0n;
/** What they have to know of earlier rounds before they clear this browser's data, and what of that stays at a log-out. */
let [onEarlier, staysEarlier] = ["", ""];
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "predict",
  name: "Up or down",
  names: false,
  arrival: async () => (await joined, me.arrival($("balance"))),
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  keeps: "Your XLM and your bets are kept by this browser. Withdraw before you clear its data.",
  stays: () => {
    const down = inBets();
    return [down && `${written(down)} XLM in bets`, staysEarlier].filter(Boolean).join(" and ") || undefined;
  },
});
const { flyby, contracts } = await joined;
const me = new Player(flyby, contracts);
const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;
const feed = engineAddress(flyby.status.feeds[0]!.engine);
const guess = guesses();

let stake = 5;
let prices: Price[] = [];
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;
let now: Awaited<ReturnType<Player["look"]>> | undefined;
/** Their first test money is on its way. */
let isBringing = false;
const isIn = () => !!signIn.who;
const age = () => clock.now() - (prices.at(-1)?.at ?? 0);
const isLive = () => age() < SILENT_MS;
const isOn = () => age() <= STALE_MS && (!isIn() || !!now?.is_open);

const { on, say, draw } = buttons(() => ["real", "out"], () => {
  $("real").hidden = isIn();
  $("out").hidden = !isIn();
  $("balance").hidden = false;
  $("unit").textContent = isIn() ? "test XLM" : "points";
  countUp($("has"), isIn() ? balance : (BigInt(Math.round(100 * practice.points)) * TOKEN) / 100n, TOKEN, xlm);
}, REFUSED);

let timer = 0;
/** Says something below the board for as long as it takes to read. What happened while they were away stands longer. */
function notice(text: string, ms = Math.max(3000, text.length * 65)) {
  say(text);
  clearTimeout(timer);
  timer = window.setTimeout(() => { if ($("notice").textContent === text) say(""); }, ms);
}
/** For who cannot see it on the board. */
const heard = (text: string) => { $("said").textContent = text; };

const board = new Board($<HTMLCanvasElement>("chart"));
const press = (up: boolean) => (isIn() ? void send(up) : practise(up));
$("chart").addEventListener("click", (e) => {
  const up = board.clicked(e);
  if (up !== undefined) press(up);
});
$("chart").addEventListener("keydown", (e) => {
  const picked = board.keyed(e);
  if (picked?.isBet) press(picked.up);
  else if (picked && e.key.startsWith("Arrow")) heard(`${picked.up ? "Up" : "Down"} pays ${PAYS} times your bet. Enter bets ${stake}.`);
});

function began(up: boolean, on = stake) {
  play(up ? "up" : "down");
  heard(`${on} on ${up ? "up" : "down"}, for ten seconds.`);
  $("start").hidden = true;
  say("");
  draw();
}
function practise(up: boolean) {
  if (age() > STALE_MS) return notice(isLive() ? REFUSED.NoPrice : `${NO_PRICE}, so nothing was bet.`);
  if (practice.isFull(clock.now())) return notice(REFUSED.TooMany);
  if (practice.bet(up, stake, prices.at(-1)!, clock.now(), performance.now())) return began(up);
  if (!practice.again(STAKES[0]!)) return notice(`You have ${written(practice.points)} points left for a bet.`);
  notice(`You have ${START} new points.`);
  draw();
}

/** Without money and without a bet that may bring some. */
const isPoor = () => !inBets() && (!ready || balance < TOKEN);
/** Why the session would refuse this bet, by what was read last. */
function against(up: boolean, amount: bigint) {
  if (!now!.is_open) return REFUSED.NotHere;
  if (isPoor()) return "";
  if (amount > balance) return `You have ${xlm(balance)} XLM for a bet. ${balance < TOKEN ? "Wait for one to end." : "Bet less."}`;
  const [most, other] = up ? [now!.most_up, now!.most_down] : [now!.most_down, now!.most_up];
  if (amount > most) return most >= TOKEN ? REFUSED.TooLarge : other >= TOKEN ? REFUSED.SideFull : EMPTY;
}

/** Bets once for each press. It is drawn at once, and taken off again if the session refuses. */
async function send(up: boolean) {
  const old = () => (isLive() ? REFUSED.NoPrice : `${NO_PRICE}, so nothing was bet.`);
  if (age() > STALE_MS) return notice(old());
  if (!now) return notice("One moment, the market is still loading. Press again.");
  const [amount, on, pressed] = [BigInt(stake) * TOKEN, stake, performance.now()];
  if (against(up, amount) !== undefined) {
    // No event tells that the bank was filled or the market came back.
    await again().catch((e) => console.warn("Could not read the market:", e));
    if (!isIn()) return;
    const why = against(up, amount);
    if (why !== undefined) return why ? notice(why) : bring();
    if (performance.now() - pressed > STALE_MS) return notice("The session took too long, so nothing was bet. Press again.");
    if (age() > STALE_MS) return notice(old());
  }
  const mark = table.send(up, on, prices.at(-1)!, clock.now()), from = performance.now();
  balance -= amount;
  // Before it is sent, so that a page that starts over still tells how it ended.
  const at = Math.max(Math.round(mark.at), (me.sent.at(-1) ?? 0) + 1);
  me.sent = [...me.sent, at];
  onWay.add(at);
  began(up, on);
  guess.until(async () => {
    const told = await me.bet(up, amount).catch((e) => {
      if (isSure(e) || e instanceof Told) me.sent = me.sent.filter((one) => one !== at);
      else mark.why = "No answer";
      throw e;
    }).finally(() => onWay.delete(at));
    me.sent = me.sent.filter((one) => one !== at);
    answered.add(told.id);
    $("pace").textContent = `Last bet in after ${Math.round(performance.now() - from)} ms`;
    const over = table.taken(mark, told);
    if (!table.isOver(told.id)) me.open = [...me.open, told.id];
    ended(over);
  }, () => {
    balance += amount;
    ended(table.drop(mark));
  }, again).catch((e) => {
    if (mark.state !== "sending") return console.warn("Could not read the market:", e);
    notice(whyNot(e, REFUSED));
    play("back");
  });
}

/** Gets them test money, once. The price will have moved, so they press again. */
async function bring() {
  if (isBringing) return;
  isBringing = true;
  say("Getting your test XLM");
  try {
    await signIn.moneyAgain(say);
    await again();
    notice(ready ? "Your test XLM is here. Press again to bet." : "Your test XLM isn't here yet. Try again in a moment.");
  } catch (e) {
    notice(whyNot(e, REFUSED));
  } finally {
    isBringing = false;
  }
}

function ended(bets: readonly (Bet | undefined)[]) {
  for (const bet of bets) {
    if (!bet) continue;
    // One without an answer that did land is told now, and not again by a page that starts over.
    const { id } = bet, sent = id === undefined || answered.has(id) ? undefined : me.sent.find((at) => !onWay.has(at) && isFrom(at, id));
    if (sent !== undefined) me.sent = me.sent.filter((at) => at !== sent);
    if (id !== undefined && me.sent.length) me.told = [...me.told, id];
    const how = bet.state as "won" | "lost" | "back";
    if (how === "back" && bet.end === undefined) bet.why = "No price";
    else if (how === "back" && !localStorage.getItem(ONCE)) {
      bet.why = "Same price";
      localStorage.setItem(ONCE, "1");
    }
    play(how);
    heard(how === "won" ? `Won ${written(gain(bet.stake))}.` : how === "lost" ? `Lost ${written(bet.stake)}.` : `${bet.why === "No price" ? "There was no price" : "The price is the same"}, so your ${written(bet.stake)} came back.`);
    latest(bet);
  }
  draw();
}
/** Puts how a bet ended below the board. */
function latest(bet: Bet) {
  $("start").hidden = true;
  $("latest").prepend(Object.assign(document.createElement("span"), { className: bet.state, textContent: chip({ ...bet, why: undefined }).text }));
  while ($("latest").children.length > MOST) $("latest").lastElementChild!.remove();
}

async function read() {
  const { mark } = guess, whose = signIn.who;
  const [market, held, approved] = await Promise.all([me.look(), ...(whose ? [me.balance(), me.approved()] as const : [0n, false] as const)]);
  return { mark, whose, market, held, approved };
}
function show({ mark, whose, market, held, approved }: Awaited<ReturnType<typeof read>>) {
  if (guess.isOld(mark) || whose !== signIn.who) return;
  [now, balance, ready] = [market, held, approved && held > 0n];
  if (whose) {
    for (const one of market.bets) table.open(one);
    const open = market.bets.map(({ id }) => id).filter((id) => !table.isOver(id)), gone = [...new Set([...me.open, ...table.running.flatMap(({ id }) => id ?? [])])].filter((id) => !open.includes(id) && !table.isOver(id));
    me.open = [...open, ...gone];
    // One that still runs has no result to look for.
    const isDue = (began: number) => clock.now() > began + RUNS_MS + LATE_MS, sent = me.sent.filter((at) => !onWay.has(at));
    void missed(gone.filter((id) => isDue(Number(id))), sent.filter((at) => isDue(at + LANDS_MS)));
    clearTimeout(looksAgain);
    const next = [...gone.map(Number), ...sent.map((at) => at + LANDS_MS)].filter((began) => !isDue(began));
    if (next.length) looksAgain = window.setTimeout(() => void again(), Math.min(...next) + RUNS_MS + LATE_MS + 100 - clock.now());
  }
  draw();
}

let looksAgain = 0;
/** When the bets were sent that this page still waits for an answer to. */
const onWay = new Set<number>();
/** The bets that were its answers. */
const answered = new Set<bigint>();
let [isLooking, isMore] = [false, false];
/** Finds out how bets ended that the session has no more, if no event told this page, and what became of those without an answer. */
async function missed(ids: bigint[], times: number[]) {
  // Their events may be a moment behind what was read.
  if ((!ids.length && !times.length) || document.hidden) return;
  if (isLooking) {
    isMore = true;
    return;
  }
  isLooking = true;
  try {
    await new Promise((done) => setTimeout(done, 500));
    // Another tab may have told it, which takes it off no other board.
    const isShown = (id: bigint) => table.running.some((bet) => bet.id === id);
    const left = ids.filter((id) => me.open.includes(id) || isShown(id)), sent = times.filter((at) => me.sent.includes(at));
    if (!left.length && !sent.length) return;
    const { settled, isWhole, unknown } = await me.ended(left, sent), unseen: Bet[] = [];
    me.sent = me.sent.filter((at) => !sent.includes(at));
    for (const one of settled) {
      if (table.isOver(one.bet.id)) continue;
      const bet = table.settle(one);
      if (bet) ended([bet]);
      else unseen.push({ ...table.readAs(one) });
    }
    const undone = isWhole ? left.filter((id) => !settled.some(({ bet }) => bet.id === id)) : [];
    for (const id of undone) table.undo(id);
    // The contract has them no more, and neither has what can be looked through. That gets no better.
    const lost = left.filter((id) => !table.isOver(id)).map((id) => table.forget(id)?.stake);
    me.open = me.open.filter((id) => !left.includes(id));
    if (unseen.length && me.sent.length) me.told = [...me.told, ...unseen.map(({ id }) => id!)];
    for (const bet of unseen.toReversed()) latest(bet);
    const news = [unseen.length && away(unseen), undone.length && "The session started over and undid a bet. Its stake is back.", lost.length && forgotten(lost), unknown && lostSight(unknown)].filter(Boolean);
    if (news.length) notice(news.join(" "), AWAY_MS);
    draw();
  } catch (e) {
    console.warn("Could not find how bets ended:", e);
  } finally {
    isLooking = false;
    if (isMore) void again();
    isMore = false;
  }
}

let [collects, pause] = [0, ROUND_MS / 2];
/** What earlier contracts of this page still owe comes by itself. */
async function collectOld() {
  const { came, left, isWaiting, isFailed } = await me.collect();
  clearTimeout(collects);
  pause = isFailed ? Math.min(2 * pause, PAUSE_MS) : ROUND_MS / 2;
  if (isWaiting || isFailed) collects = window.setTimeout(() => void collectOld().catch(console.warn), isWaiting ? ROUND_MS : pause);
  if (came) {
    notice(`${xlm(came)} XLM came in from bets on earlier rounds.`, AWAY_MS);
    await again();
  }
  onEarlier = left ? `${xlm(left)} XLM are still on earlier rounds. If you clear this browser's data, they are lost.`
    : isFailed ? "What you may have on earlier rounds couldn't be read. Don't clear this browser's data yet." : "";
  staysEarlier = [left && `${xlm(left)} XLM on earlier rounds`, isFailed && `what${left ? " else" : ""} you may have on earlier rounds, which couldn't be read,`].filter(Boolean).join(" and ");
}

on("real", "", async () => {
  await signIn.need().catch((e) => {
    if (!(e instanceof NotSignedIn)) throw e;
  });
  return "";
});
const { open } = startMoney({
  flyby, me, signIn, name: "predict", coins: ["XLM"], say: (text) => notice(text, AWAY_MS), changed: () => void again().catch(console.warn), collect: collectOld,
  inPlay: () => [inBets() && `${written(inBets())} XLM are in bets and stay here.`, onEarlier].filter(Boolean).join(" "),
});
$("out").onclick = () => void open();

const showStake = choices($("stakes"), STAKES, stake, String, (one) => { stake = one; });
[...$("stakes").children].forEach((chip, i) => chip.setAttribute("aria-keyshortcuts", String(i + 1)));
addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.repeat || (e.target as Element).closest("input, dialog")) return;
  const one = STAKES[["1", "2", "3"].indexOf(e.key)];
  if (one) showStake((stake = one));
});

let looks = 0;
/** The line from before this page listened. */
async function before(at: number) {
  const look = ++looks, kept = await lately(flyby.client, feed, at, PAST_MS / 1000);
  if (look === looks) prices = [...kept.filter((one) => one.at < prices[0]!.at), ...prices];
}
const { again } = flyby.watch({
  contracts: [engineAddress(contracts.app), feed],
  read,
  show,
  take(events) {
    let isOurs = false;
    for (const e of events) {
      const quote = PriceEvent.decode(e), placed = BetEvent.decode(e), over = SettleEvent.decode(e);
      if (quote) {
        clock.heard(quote.fields.at);
        const at = Number(quote.fields.at / 1_000_000n), price = Number(quote.fields.price) / 1e8;
        if (at - (prices.at(-1)?.at ?? 0) > SILENT_MS) {
          prices = [];
          // The history has one price for each second, and the contract may have started a bet at another.
          ended(practice.missed(performance.now()));
          before(at).catch((e) => console.warn("Could not read the prices before:", e));
        }
        prices = [...prices.filter((one) => one.at > at - PAST_MS), { at, price }];
        $("price").textContent = price.toLocaleString("en", { style: "currency", currency: "USD" });
        continue;
      }
      isOurs = true;
      if (placed && isIn() && me.isMine(placed.topics.player)) table.open(placed.fields.bet);
      if (over && isIn() && me.isMine(over.topics.player)) {
        const bet = table.settle(over.fields as Settled);
        if (!bet) continue;
        me.open = me.open.filter((id) => id !== bet.id);
        ended([bet]);
      }
    }
    return isOurs;
  },
});

/** When this page asked for the end of a bet. */
const asked = new Map<bigint, number[]>();
setInterval(() => {
  if (!isIn()) ended(practice.end(prices, clock.now(), performance.now()));
  for (const { id } of table.overdue(clock.now(), OVERDUE_MS)) {
    if (id === undefined) continue;
    const times = asked.get(id) ?? [];
    if (times.length > 1 || performance.now() - (times[0] ?? -Infinity) < OVERDUE_MS) continue;
    asked.set(id, [...times, performance.now()]);
    me.settle(id).catch(console.warn).finally(() => void again());
  }
}, 50);
requestAnimationFrame(function frame(at) {
  requestAnimationFrame(frame);
  table.bets = table.bets.filter((bet) => !isGone(bet, at));
  practice.bets = practice.bets.filter((bet) => !isGone(bet, at));
  const why = !prices.length ? "" : !isLive() ? `${NO_PRICE}. Your bets go on.` : isIn() && now?.is_open === false ? "The market takes no bets right now." : "";
  if ($("closed").textContent !== why) $("closed").textContent = why;
  board.draw({ now: clock.now(), prices, bets: isIn() ? table.bets : practice.bets, isOn: isOn(), isLive: isLive() });
});
signIn.onChange(() => {
  practice.bets = [];
  void again();
  void collectOld().catch(console.warn);
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) void again(); });
setInterval(() => { if (isIn() && !document.hidden) void again(); }, LOOKS_MS);

/** Reads what Stellar has of the market. It asks Stellar and not the session, which may rest. */
let commit: Awaited<ReturnType<typeof readKept>>["commit"];
let last = -1n;
async function followKept() {
  if (document.hidden) return;
  const page = (tx: string) => (flyby.status.network.passphrase.startsWith("Test") ? txPage(tx) : "");
  const link = (text: string, href: string) => (href ? Object.assign(document.createElement("a"), { href, target: "_blank", textContent: text }) : text);
  try {
    const kept = await readKept(flyby, contracts.home), count = kept.market?.bets ?? 0n;
    // Without word of the commit, the one known may still be the newest.
    commit = kept.commit ?? (count === last ? commit : undefined);
    last = count;
    $("kept").hidden = !kept.market;
    if (kept.market) {
      rowsOf(kept.market).forEach((text, i) => ($("kept").querySelectorAll("dd")[i]!.textContent = text));
      $("rounds").replaceChildren(...betsOf(kept.market).map((text) => Object.assign(document.createElement("li"), { textContent: text })));
    }
    $("saved").replaceChildren(...(kept.market
      ? commit ? [link("Saved", page(commit.tx)), ` ${ago(Date.now() - commit.at.getTime())}`] : ["Saved"]
      : ["Nothing is saved yet. That comes seconds after a bet ends."]));
  } catch (e) {
    console.warn("Could not read Stellar:", e);
    if (last < 0n) $("saved").textContent = "Stellar isn't answering. This page asks again.";
  }
}
setInterval(followKept, 20_000);
void followKept();
// The tool wants an account to ask for, also for a read. This one is all zeros, and nobody's.
$("ask").textContent = `stellar contract invoke --network testnet --source-account GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF --id ${contracts.home} -- market`;
say("");
if (isIn()) void collectOld().catch(console.warn);
