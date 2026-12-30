// Checks a public deployment from outside. The names are the ones in compose.yaml:
// VITE_FLYBY=https://… VITE_TAPLINE=… VITE_GATEWAY=… and so on for each app node live/check.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { lives, moves } from "./moves.ts";

const { VITE_FLYBY, VITE_TAPLINE, VITE_GATEWAY } = process.env;
const apps = ["OUTGROW", "EXCHANGE", "DICE", "AUCTION", "PREDICT", "BUDGET", "STREAM", "ROULETTE", "COINFLIP", "HOLDFAST"].map((name) => {
  const at = process.env[`VITE_${name}`];
  assert(at, `VITE_${name} is not set`);
  return `${at}/`;
});
const get = async (url: string) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  assert.equal(response.status, 200, url);
  return response;
};

const pages = [
  ...["/", "/docs/", "/docs/first-app/", "/docs/council/", "/apps/", "/use/", "/use/exchange/", "/status/", "/explorer/", "/security/", "/security/limits/", "/leave/", "/skill.md"].map((p) => VITE_FLYBY + p),
  ...["/", "/about/", "/odds/", "/fair-play/"].map((p) => VITE_TAPLINE + p),
  ...apps,
  ...["OUTGROW", "EXCHANGE", "HOLDFAST"].map((name) => `${process.env[`VITE_${name}`]}/about/`),
];
for (const page of pages) {
  const answer = await get(page);
  const rules = answer.headers.get("content-security-policy") ?? "";
  assert.match(rules, /^default-src 'self'; script-src 'self'.*; connect-src 'self' .*; img-src 'self' .*data:( blob:)?; .*frame-ancestors 'none'$/, page);
  assert.doesNotMatch(rules, / (\*|https?:|wss?:)(?=[ ;])/, `${page} may load from anywhere`);
  const text = await answer.text();
  const own = /docs|skill/.test(page) || !/(localhost|127\.0\.0\.1):(51[78]\d|8787)/.test(text);
  assert(own, `${page} names a development address`);
  const image = text.match(/og:image" content="([^"]+)"/)?.[1];
  if (!page.endsWith(".md")) {
    assert(image, `${page} has no preview picture`);
    assert.match((await get(image)).headers.get("content-type")!, /^image/, image);
  }
  console.log("ok", page);
}

// Agents find the guide from the bare address, whoever they say they are.
const guide = await (await get(`${VITE_FLYBY}/skill.md`)).text();
assert.match(guide, /git clone https:/, "skill.md does not say where the code is");
const asked = async (path: string, headers: Record<string, string>) => {
  const answer = await fetch(VITE_FLYBY + path, { headers, signal: AbortSignal.timeout(20_000) });
  assert.equal(answer.status, 200, `${path} for ${JSON.stringify(headers)}`);
  return await answer.text();
};
for (const agent of ["curl/8.7.1", "python-requests/2.32", "Claude-User/1.0", "ClaudeBot/1.0", "ChatGPT-User/1.0", "GPTBot/1.2", "PerplexityBot/1.0", "Google-Extended", "node"])
  for (const path of ["/", "/llms.txt", "/agents.txt", "/skill.md"]) assert.match(await asked(path, { "user-agent": agent }), /skill\.md|name: flyby/, `${path} for ${agent}`);
assert.match(await asked("/", { accept: "text/markdown, text/html, */*" }), /^# Flyby\n/);
const { skills } = JSON.parse(await asked("/.well-known/agent-skills/index.json", {})) as { skills: { url: string; digest: string }[] };
assert.equal(skills[0]!.digest, `sha256:${createHash("sha256").update(guide).digest("hex")}`);
console.log("ok, agents find the guide");

// Projects name each file that sdk/release.ts ever made, and it leaves them in site/data. Another checkout doesn't know them.
const kept = new URL("../site/data/", import.meta.url);
const released = existsSync(kept) ? readdirSync(kept).filter((name) => /^flyby-sdk-\w+\.tgz$/.test(name)) : [];
for (const name of released) {
  const served = Buffer.from(await (await get(`${VITE_FLYBY}/${name}`)).arrayBuffer());
  assert(served.equals(readFileSync(new URL(name, kept))), `${name} is not the one in site/data`);
}
// It's made by hand, so a new build could go on with the last one's.
const file = await fetch(`${VITE_FLYBY}/flyby-sdk.tgz`, { signal: AbortSignal.timeout(20_000) });
if (file.status === 404 && !released.length) console.log("no", "SDK to install, and none in site/data here: node sdk/release.ts makes it");
else if (!existsSync(new URL("../sdk/pack.ts", import.meta.url))) console.log("no", "comparison of the SDK to install, outside the repository");
else {
  assert.equal(file.status, 200, file.url);
  const { isOurs, revOf } = await import("../sdk/pack.ts");
  const { fileOf } = await import("../sdk/src/project.ts");
  const newest = Buffer.from(await file.arrayBuffer());
  assert(isOurs(newest), "The SDK to install is another build's. Make it again with node sdk/release.ts, and put both files in the server's site/data and dist/site");
  const stays = `${VITE_FLYBY}/${fileOf(revOf(newest))}`;
  assert(newest.equals(Buffer.from(await (await get(stays)).arrayBuffer())), `${stays} differs from the newest`);
  console.log("ok", file.url, `and ${released.length} that stay`);
}

type Status = { block: number; cashOuts: { waiting: number; seconds: number; failed: number; noTrustline?: number; tooLittle?: number; fullOrFrozen?: number; held?: boolean }; hub: string; freeGb: number; memory?: number; link: { seconds: number; heard: number; read?: number; index?: number; results?: { failing?: number }; newKeys?: number }; council?: { threshold: number; members: { url: string }[] } };
const height = async () => (await (await get(`${VITE_GATEWAY}/status`)).json()) as Status;
const first = await height();
await sleep(3000);
const { block, hub, cashOuts, freeGb, memory = 0, link, council } = await height();
assert(block > first.block, "The session makes no blocks");
assert(freeGb >= 10, `Only ${freeGb} GB of disk left`);
assert(memory <= 0.35, `${Math.round(memory * 100)}% of the engine's memory is in use`);
assert(link.seconds < 120 && link.heard < 60 && (link.read ?? 0) < 60, `The link to Stellar is stuck: ${JSON.stringify(link)}`);
assert(!link.index, `The engine's index of events is ${link.index} seconds behind, so nobody hears of new commits and cash-outs`);
assert((link.results?.failing ?? 0) < 300, `No results have reached Stellar for ${link.results?.failing} seconds. If somebody asks for a sign of life, the operator can be closed after a day of that`);
assert(link.newKeys === undefined, `Other keys were announced on the hub to sign for this operator, from ledger ${link.newKeys}`);
assert(!cashOuts.held, "Payouts are held: the hub's books have less than the session owes");
// Those that Stellar refuses wait for their player, who may have no trustline.
assert(cashOuts.seconds < 300, `Payouts are stuck: ${JSON.stringify(cashOuts)}`);
const { failed, noTrustline = 0, tooLittle = 0, fullOrFrozen = 0 } = cashOuts;
// The same ten as in live/room.sh.
assert(failed - noTrustline - tooLittle - fullOrFrozen < 10, `Stellar refuses payouts for no known reason: ${JSON.stringify(cashOuts)}`);
console.log("ok", VITE_GATEWAY, `hub ${hub},`, Math.round((block - first.block) / 3), "blocks a second,", freeGb, "GB free");
// The gateway compares only the hub's books with what it owes.
if (!existsSync(new URL("../node_modules/@flyby/sdk", import.meta.url))) console.log("no", "comparison of the hub's tokens with its books, without the repository's packages");
else {
  const { holdings } = await import("./holdings.ts");
  const { tokens, isAll } = await holdings((await height()) as never);
  for (const { symbol, books, has } of tokens) {
    assert(has >= books, `The hub has ${has} ${symbol}, and its books say ${books}`);
    console.log("ok", symbol, "is in the hub");
  }
  if (!isAll) console.log("no", "comparison with the whole of the hub's books: it has over 100 operators, and only the first 100 were counted");
}
if (council) {
  const { members } = (await (await get(`${VITE_GATEWAY}/council`)).json()) as { members: { key: string; said?: string; on: boolean }[] };
  for (const { key, said, on } of members) {
    assert(on && said, `The session doesn't hear council member ${key}`);
    const { name = key, state, block: seen, signs, why = "" } = JSON.parse(said) as { name?: string; state: string; block: number; signs: boolean; why?: string };
    assert.equal(state, "watching", `Council member ${name}: ${why}`);
    assert(signs, `The hub does not have the key of council member ${name}, or still has the one before it`);
    assert(block - seen < 1000, `Council member ${name} is ${block - seen} blocks behind`);
    console.log("ok", "council member", name, block - seen, "blocks behind");
  }
}

// Only our own session is the one that the README tells of. An image keeps the README of the moment it was built, which can be before the session.
if (!existsSync(new URL("../.git", import.meta.url))) console.log("no", "comparison of the README's contracts, outside the repository");
else {
  const { at, now, written } = await import("./contracts.ts");
  if (VITE_GATEWAY === at.gateway) {
    assert.equal(written().rows, await now(), "The README names other contracts than the session: run node live/contracts.ts");
    console.log("ok", "the contracts in README.md");
  }
}

// A page plays in another region only if that one's own page lets it read this, the session there is the one it names,
// and the contracts are those the page was made for.
const codes = new Map<string | undefined, string>();
for (const { name, gateway, site } of JSON.parse(process.env.VITE_HOLDFAST_REGIONS || "[]") as { name: string; gateway: string; site: string }[]) {
  const answer = await get(`${site}/game.json`);
  assert.equal(answer.headers.get("access-control-allow-origin"), "*", `${site}/game.json`);
  const { hub, operator, code } = (await answer.json()) as { hub: string; operator: number; code?: string };
  const there = (await (await get(`${gateway}/status`)).json()) as { hub: string; operator: number };
  assert.deepEqual([there.hub, there.operator], [hub, operator], gateway);
  codes.set(code, name);
  console.log("ok", "region", name);
}
assert(codes.size < 2, `The regions run different contracts: ${[...codes.values()].join(", ")}. Update the ones that stayed behind`);

/** After a refusal Tapline's keeper opens nothing on purpose. */
const refused = async (app: string) => {
  const [{ engineAddress, openFlyby }, { isRefused }] = await Promise.all([import("@flyby/sdk"), import("../apps/tapline/src/totals.ts")]);
  const flyby = await openFlyby(VITE_GATEWAY!, { background: true });
  return (await isRefused(flyby, engineAddress(app))) ? "Stellar refused this board's latest totals, so it opens no squares until later ones are accepted" : undefined;
};
// Those that players' money waits for.
for (const name of ["AUCTION", "BUDGET", "COINFLIP", "OUTGROW", "PREDICT", "ROULETTE"]) await lives(`The program of ${name}`, process.env[`VITE_${name}`]!, name === "BUDGET" ? "shop.json" : undefined);
await moves(VITE_GATEWAY!, "Tapline's keeper", VITE_TAPLINE!, undefined, undefined, refused);
// A session that is older than this board goes on without it.
if ((await fetch(`${VITE_TAPLINE}/market-xlm.json`)).status === 404) console.log("no", "XLM board on this session");
else await moves(VITE_GATEWAY!, "Tapline's keeper for XLM", VITE_TAPLINE!, "market-xlm.json", undefined, refused);
await moves(VITE_GATEWAY!, "the exchange's market maker", process.env.VITE_EXCHANGE!);
// Those of this code may not play at a table that was kept from before it.
const table = (await (await get(`${process.env.VITE_ROULETTE}/app.json`)).json()) as { old?: boolean; stopped?: boolean };
if (table.old || table.stopped) console.log("no", `computer players at Roulette's ${table.old ? "older" : "closed"} table`);
else await moves(VITE_GATEWAY!, "Roulette's computer players", process.env.VITE_ROULETTE!, "app.json");
