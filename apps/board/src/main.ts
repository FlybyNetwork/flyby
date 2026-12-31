import { engineAddress, gas, needsTokens, readOptions, run, until } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/board/index.js";
import { $, able, whyNot } from "../../buttons.ts";
import { join } from "../../join.ts";
import { keysFor, recordOf } from "../../lent.ts";
import { fund } from "../../storage.ts";
import { Board } from "./board.ts";

/** So many presses of a visitor may be under way. A press doesn't wait for the answer to the one before. */
const AT_ONCE = 5;
/** How long to wait before Stellar is asked for the board once more. */
const AGAIN_MS = 3000;
const KEY = new TextEncoder().encode("board");
const SIDES = ["red", "blue"] as const;

type View = NonNullable<Awaited<ReturnType<typeof read>>>;
const say = (text: string) => { $("notice").textContent = text; };

const { flyby, contracts } = await join();
const app = engineAddress(contracts.app);
const onStellar = new Home({ ...readOptions(flyby.status.network), contractId: contracts.home });

/** The number of the lock, once Stellar has said it. Each lock has a new one. */
let delegation: bigint | undefined;
let view: View | null = null;
/** When the round ends, by this page's own clock. */
let ends = 0;
let sent = 0;
let isLooking = false;
const GONE = "The board isn't on the session now. This page goes on once it's back.";
/** Why there is no board, as far as Stellar has said. */
let why = GONE;
/** How many rounds have ended here, and how many of them Stellar has. */
let [rounds, saved] = [0, -1];
let isSaving = false;

async function read() {
  if (delegation === undefined) return null;
  return (await Board.v0_1.board.view({ client: flyby.client, address: app, args: { delegation } })).value;
}

const watch = flyby.watch({ contracts: [app], read, show });

function show(now: View | null) {
  const before = view;
  view = now;
  for (const side of SIDES) able($(side), !!now);
  ends = now?.ms_left ? performance.now() + Number(now.ms_left) : 0;
  clock();
  if (!now) {
    for (const id of ["round", "reds", "blues", "won"]) $(id).textContent = "–";
    return void look(delegation === undefined && !before ? 0 : AGAIN_MS);
  }
  $("lead").textContent = String(now.lead);
  $("round").textContent = String(now.round);
  $("reds").textContent = String(now.red);
  $("blues").textContent = String(now.blue);
  $("won").textContent = `Red ${now.red_rounds}, Blue ${now.blue_rounds}`;
  const ahead = Math.max(-1, Math.min(1, Number(now.blue - now.red) / Number(now.lead)));
  $("mark").style.left = `${50 + 50 * ahead}%`;
  if (!before) say("Press for a side. A round starts with its first press.");
  else if (now.round > before.round + 1n) say("");
  else if (now.round > before.round) say(`${now.red_rounds > before.red_rounds ? "Red won" : now.blue_rounds > before.blue_rounds ? "Blue won" : "Nobody won"} round ${now.round - 1n}.`);
  if (now.round !== before?.round) void save(Number(now.round) - 1);
}

/** Asks Stellar for the board, which it does until the session has it. A board that went home and came back has another number. */
async function look(wait: number) {
  if (isLooking) return;
  isLooking = true;
  if (wait) {
    say(why);
    await new Promise((done) => setTimeout(done, wait));
  }
  try {
    const lock = view ? undefined : await recordOf(contracts, contracts.home, KEY);
    const isHere = lock?.operator === flyby.status.operator;
    why = lock && !isHere ? "Another session has the board now. This page goes on once it's back here." : GONE;
    if (lock && isHere) delegation = lock.delegation;
    // Once the lock is gone, no round of this session is on its way any more.
    if (!view) void save(lock && isHere ? rounds : 0);
  } catch (e) {
    console.warn(e);
    why = "Stellar doesn't answer. This page keeps trying.";
  }
  isLooking = false;
  // It may have come while this waited.
  if (view) return;
  if (delegation === undefined) void look(AGAIN_MS);
  else void watch.again();
}

/** Shows what Stellar has, until it has all rounds that ended here. */
async function save(ended: number) {
  rounds = ended;
  if (isSaving) return;
  isSaving = true;
  await until(AGAIN_MS, async () => {
    const { red, blue, even } = (await onStellar.rounds()).result.unwrap();
    saved = red + blue + even;
    $("saved").textContent = `Red ${red}, Blue ${blue}${saved < rounds ? `. Round ${rounds} isn't there yet` : ""}`;
    return saved >= rounds;
  }).catch(console.warn);
  isSaving = false;
  // It gives up after a while, and another round may have ended meanwhile.
  if (saved < rounds) void save(rounds);
}

/** What the last press that failed was told. */
let trouble = "";
let wallet: Promise<ReturnType<typeof flyby.wallet>> | undefined;
let funded: Promise<void> | undefined;
/** Kept in this browser. Only who presses needs one, and the faucet's tokens for calls. */
async function ready() {
  // Once for all presses, also while the browser has no room for the keys yet.
  const player = await (wallet ??= keysFor(contracts.home, (why) => say(trouble = why)).then(({ player }) => flyby.wallet(player)));
  const used = funded ??= fund(flyby, player.account.address).catch((e) => {
    funded = undefined;
    throw e;
  });
  await used;
  return { player, used };
}

async function press(blue: boolean) {
  if (!view || delegation === undefined || sent >= AT_ONCE) return;
  sent++;
  let used: typeof funded;
  try {
    const its = await ready();
    used = its.used;
    // Only now, as the faucet may take a while the first time, and a press for a round that has ended counts for nothing.
    if (!view) return;
    await run(its.player, Board.v0_1.press.invocation(app, gas(), { delegation, round: view.round, blue }));
    if ($("notice").textContent === trouble) say("");
  } catch (e) {
    // The next press gets more, unless one is at it already.
    if (needsTokens(e) && funded === used) funded = undefined;
    say(trouble = whyNot(e));
  } finally {
    sent--;
    void watch.again();
  }
}
for (const side of SIDES) $(side).addEventListener("click", () => void press(side === "blue"));

function clock() {
  const left = Math.ceil((ends - performance.now()) / 1000);
  $("time").textContent = left > 0 ? `ends in ${left} s` : "";
}
setInterval(clock, 200);
