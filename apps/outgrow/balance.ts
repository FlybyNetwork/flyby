// Plays the game by itself and tells whether it is fair: node balance.ts [rounds] [question…]

import { CARELESS, GOOD, NEW, SPARED_MS, type Temper, TEMPERS, think } from "./src/minds.ts";
import { Arena, BEAT_MS, FAR, ROUND_MS, SEATS, side, STAKE, STILL, type Wish } from "./src/rules.ts";

const [rounds = "200", ...asked] = process.argv.slice(2);
const N = Number(rounds);

/** Whoever points anywhere and presses anything. */
type Mind = Temper | "random" | "still";
interface Player { mind: Mind; comes?: number; stake?: number; again?: boolean; isOurs?: boolean }

interface Played {
  /** What each got out with, and what they put in, over all of their lives. */
  got: number[];
  put: number[];
  lives: number[];
  leaders: (number | undefined)[];
  /** Of all the money, what the biggest had, every second. */
  shares: number[];
  leaderEaten: number;
  /** How often the biggest, with three stakes or more, lost half of it to others within ten seconds. */
  falls: number;
  eaten: number;
  /** How many of them our bots had promised to leave alone. */
  broken: number;
  /** What each had half a minute after they first came, in parts of what they came with. */
  grown: number[];
}

/** What the house adds to the ground in a round. */
const HOUSE = Number(process.env.HOUSE ?? 30) * 10_000_000;
const MINUTE = 60_000;
function play(players: Player[], seed: number): Played {
  const arena = new Arena(BigInt(Math.floor(Math.random() * 2 ** 48)) * 2n + BigInt(seed % 2));
  // The house fills up what the last round left.
  arena.pool = HOUSE;
  const wishes: Wish[] = Array.from({ length: SEATS }, () => STILL), looks = Array<number>(SEATS).fill(0);
  const got = players.map(() => 0), put = players.map(() => 0), lives = players.map(() => 0), backAt = players.map((p) => p.comes ?? 0), cameAt = players.map(() => 0);
  const leaders: Played["leaders"] = [], shares: number[] = [];
  const grown = players.map(() => 0);
  let leaderEaten = 0, eaten = 0, broken = 0, falls = 0;
  /** Of the biggest: what others ate of it, and what it had then. */
  let bites: { at: number; part: number; life: string }[] = [];
  for (let now = 0; now < ROUND_MS; now += BEAT_MS) {
    const left = ROUND_MS - now, reach = side(left), worths = arena.worths();
    for (const [n, p] of players.entries()) {
      if (!worths[n]) {
        if (now < backAt[n]! || left < 20_000 || (lives[n] && !p.again)) continue;
        arena.enter(n, reach, p.stake);
        put[n]! += p.stake ?? STAKE;
        lives[n]!++;
        cameAt[n] = now;
        wishes[n] = STILL;
        looks[n] = now;
        continue;
      }
      if (now < looks[n]!) continue;
      const last = wishes[n]!;
      if (p.mind === "still") continue;
      if (p.mind === "random") {
        const angle = Math.random() * 2 * Math.PI, far = FAR * Math.random();
        wishes[n] = { aim: { x: Math.round(Math.cos(angle) * far), y: Math.round(Math.sin(angle) * far) }, splits: last.splits + (Math.random() < 0.04 ? 1 : 0), shots: last.shots + (Math.random() < 0.08 ? 1 : 0), leaves: false };
        looks[n] = now + 300 + Math.random() * 1200;
      } else {
        const spared = p.isOurs ? new Set(players.flatMap((o, i) => (!o.isOurs && now - cameAt[i]! < SPARED_MS ? [i] : []))) : undefined;
        wishes[n] = think(n, { ...arena, side: reach, spared, safe: arena.safe() }, last, p.mind);
        looks[n] = now + p.mind.looks * (0.7 + 0.6 * Math.random());
      }
    }
    for (const [n, p] of players.entries()) if (now === (p.comes ?? 0) + 30_000) grown[n] = lives[n] === 1 ? worths[n]! / (0.8 * STAKE) : 0;
    const top = worths.indexOf(Math.max(...worths));
    const outs = arena.step(wishes, BEAT_MS, reach), life = `${top} ${lives[top]}`;
    // More than it can leak in a step, so somebody ate a piece.
    const lost = 1 - arena.worths()[top]! / worths[top]!;
    if (worths[top]! >= 3 * STAKE && lost > 0.08 && !outs.some((o) => o.seat === top && o.why !== "eaten")) bites.push({ at: now, part: lost, life });
    bites = bites.filter((b) => now - b.at < 10_000);
    if (bites.reduce((sum, b) => (b.life === life ? sum + b.part : sum), 0) > 0.4) (falls++, (bites = []));
    for (const out of outs) {
      if (out.why === "eaten") eaten++;
      if (out.why === "eaten" && players[out.by]!.isOurs && now - cameAt[out.seat]! < SPARED_MS && !players[out.seat]!.isOurs) broken++;
      if (out.why !== "eaten") got[out.seat]! += out.worth;
      else if (out.seat === top) leaderEaten++;
      backAt[out.seat] = now + 2500;
    }
    if (now % 1000) continue;
    const held = arena.worths(), most = Math.max(...held);
    leaders.push(most ? held.indexOf(most) : undefined);
    shares.push(most / arena.money());
  }
  for (const out of arena.finish()) got[out.seat]! += out.worth;
  return { got, put, lives, leaders, shares, leaderEaten, falls, eaten, broken, grown };
}

const percent = (part: number, all: number) => `${Math.round((100 * part) / all)}%`;
const median = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)]!;
const many = (players: () => Player[]) => Array.from({ length: N }, (_, i) => play(players(), i));
const mixed = (n: number): Player[] => Array.from({ length: n }, (_, i) => ({ mind: [GOOD, TEMPERS.shy!, TEMPERS.bold!, CARELESS, TEMPERS.calm!, CARELESS, TEMPERS.bold!, "random" as const][i % 8]!, again: true }));
const best = (all: number[]) => all.indexOf(Math.max(...all));
/** The seconds in one go that somebody had more than `share` of all the money. */
const longest = (shares: number[], share: number) => shares.reduce(([now, most], s) => (s > share ? [now! + 1, Math.max(most!, now! + 1)] : [0, most!]), [0, 0])[1]!;

const questions: Record<string, () => string> = {
  growth: () => ([["good", GOOD], ["a beginner's", NEW], ["careless", CARELESS]] as const).map(([name, mind]) => `after 30 s someone with ${name} play has, of what they came with: ${[0, 60_000, 120_000].map((comes) => {
    const bots = many(() => [{ mind, comes }, ...Array.from({ length: 6 }, (_, i) => ({ mind: Object.values(TEMPERS)[i % 3]!, again: true, isOurs: true }))]).map((r) => r.grown[0]!);
    const full = many(() => [{ mind, comes }, ...mixed(12).slice(1)]).map((r) => r.grown[0]!);
    return `${comes / 1000} s into the round ${median(bots).toFixed(2)} among six bots (${percent(bots.filter((g) => g).length, N)} still there), ${median(full).toFixed(2)} among 11 others (${percent(full.filter((g) => g).length, N)})`;
  }).join("; ")}`).join("\n"),
  skill: () => {
    const won = (a: Mind, b: Mind) => {
      const all = many(() => [{ mind: a }, { mind: b }]);
      return percent(all.filter(({ got }) => got[0]! > got[1]!).length, all.filter(({ got }) => got[0] !== got[1]).length);
    };
    return `alone against each other: good beats random ${won(GOOD, "random")}, careless ${won(GOOD, CARELESS)}, a calm bot ${won(GOOD, TEMPERS.calm!)}`;
  },
  lead: () => [8, 12].map((n) => {
    const all = many(() => mixed(n));
    const changes = all.map(({ leaders }) => leaders.filter((l, i) => i > 10 && l !== leaders[i - 1]).length);
    const last = all.map(({ leaders }) => leaders.at(-1) !== leaders.at(-31));
    const over = all.map(({ shares }) => longest(shares, 0.6));
    return `${n} of mixed skill: the lead changes ${median(changes)} times, at least twice in ${percent(changes.filter((c) => c >= 2).length, N)}, in the last 30 s in ${percent(last.filter(Boolean).length, N)}; more than 60% for 20 s in ${percent(over.filter((s) => s > 20).length, N)}; ${(all.reduce((sum, r) => sum + r.eaten, 0) / N).toFixed(1)} are eaten a round, the leader ${(all.reduce((sum, r) => sum + r.leaderEaten, 0) / N).toFixed(1)} times, and others eat 40% of it within ten seconds ${(all.reduce((sum, r) => sum + r.falls, 0) / N).toFixed(1)} times, at least once in ${percent(all.filter((r) => r.falls).length, N)}; the biggest has ${percent(all.reduce((sum, r) => sum + r.shares.reduce((a, b) => a + b, 0) / r.shares.length, 0), N)} on average`;
  }).join("\n"),
  late: () => [["halfway", 90_000], ["after a minute", MINUTE], ["at once", 0]].map(([name, comes]) => {
    const all = many(() => [{ mind: GOOD, comes: comes as number }, ...mixed(8).slice(1)]);
    const leads = all.filter(({ leaders }) => leaders.slice((comes as number) / 1000, (comes as number) / 1000 + 120).includes(0));
    return `a good player who comes ${name}: ahead of the stake ${percent(all.filter(({ got, put }) => got[0]! > put[0]!).length, N)}, ${(all.reduce((sum, r) => sum + r.got[0]! / r.put[0]!, 0) / N).toFixed(2)} times the stake, is the leader within two minutes ${percent(leads.length, N)}, at the end ${percent(all.filter((r) => best(r.got) === 0).length, N)}`;
  }).join("\n"),
  stakes: () => {
    const all = many(() => [{ mind: TEMPERS.calm!, stake: 2 * STAKE }, { mind: TEMPERS.calm!, stake: STAKE / 5 }, ...Array.from({ length: 6 }, () => ({ mind: TEMPERS.calm! }))]);
    const share = (n: number) => (all.reduce((sum, r) => sum + r.got[n]!, 0) / all.reduce((sum, r) => sum + r.put[n]!, 0)).toFixed(2);
    return `equal minds in one arena get back for each XLM: ${share(0)} with a stake of 10, ${share(2)} with 5, ${share(1)} with 1`;
  },
  lives: () => (["good", "beginner", "careless", "random"] as const).map((name) => {
    const mind = { good: GOOD, beginner: NEW, careless: CARELESS, random: "random" as const }[name];
    const all = many(() => [{ mind }, ...Array.from({ length: 6 }, (_, i) => ({ mind: Object.values(TEMPERS)[i % 3]!, again: true, isOurs: true }))]);
    const ten = Array.from({ length: Math.floor(N / 10) }, (_, i) => all.slice(10 * i, 10 * i + 10).reduce((sum, r) => sum + (r.got[0]! - r.put[0]!) / STAKE, 0) * 5);
    return `a newcomer with ${name} play against six bots, over 10 lives of 5 XLM: ${median(ten).toFixed(1)} XLM in the middle, from ${Math.min(...ten).toFixed(0)} to ${Math.max(...ten).toFixed(0)}; got out with more than the stake in ${percent(all.filter(({ got }) => got[0]! > STAKE).length, N)}, was eaten in ${percent(all.filter(({ got }) => !got[0]).length, N)}, by our bots in the first ${SPARED_MS / 1000} s in ${all.filter((r) => r.broken).length} rounds`;
  }).join("\n"),
};
const start = performance.now();
for (const [name, ask] of Object.entries(questions)) if (!asked.length || asked.includes(name)) console.log(ask());
console.log(`${N} rounds each, ${Math.round((performance.now() - start) / 1000)} s`);
