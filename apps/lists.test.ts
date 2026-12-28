import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { whyNotName } from "../gateway/src/name-rules.ts";
import { FOOTER } from "../site/src/frame.ts";
import { CELL, named as filled } from "./cell.ts";
import { APPS, footed } from "./preview.ts";

const text = (path: string): string =>
  // Each region serves Holdfast, and the rest is in one place.
  path === "live/" ? text("live/Caddyfile") + text("live/region.Caddyfile") : readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const found = (path: string, what: RegExp) => [...text(path).matchAll(what)].map(([, one]) => one!);
const sorted = (all: Iterable<string>) => [...new Set(all)].sort();

/** As start.ts has them: every page that `npm start` serves, and its port. */
const ports = new Map([...text("start.ts").matchAll(/\b(\w+): "(51\d\d)"/g)].map(([, name, port]) => [name!, port!]));
const apps = sorted(ports.keys()).filter((name) => name !== "site");

test("every list of the apps has all of them", () => {
  assert.ok(apps.includes("coinflip") && apps.includes("tapline"));
  const lists: [path: string, what: RegExp][] = [
    ["compose.yaml", /- (?!site)\w+:\/flyby\/apps\/(\w+)\/data/g],
    ["live/compose.yaml", /- \w+:\/flyby\/apps\/(\w+)\/data/g],
    ["Dockerfile", /apps\/(\w+)\/data/g],
    ["live/", /root \{\$DIST:\/dist\}\/(?!site)(\w+)/g],
    ["site/src/shell.ts", /^ {2}(\w+): import\.meta\.env\.VITE_\w+ \?\? "http:\/\/localhost:51/gm],
    ["site/src/frame.ts", /data-app="(\w+)"/g],
    ["site/apps/index.html", /<section id="(?!oracle|yours)(\w+)" class="project"/g],
    ["site/index.html", /class="app(?: flagship)?" data-app="(\w+)"/g],
    ["site/status/index.html", new RegExp(`data-check="(${apps.join("|")})"`, "g")],
    [".github/workflows/check.yml", /-w apps\/(\w+)/g],
  ];
  for (const [path, what] of lists) assert.deepEqual(sorted(found(path, what)), apps, path);
  const named = [...FOOTER.matchAll(/data-app="(\w+)">([^<]+)</g)].map(([, name, title]) => [name, title, Number(ports.get(name!))]);
  assert.deepEqual(APPS, named, "apps/preview.ts");
  // The same order wherever people see them.
  for (const [path, what] of lists.filter(([path]) => /^site\/((apps|status)\/)?index/.test(path))) assert.deepEqual(found(path, what), APPS.map(([name]) => name), path);
  const live = sorted(found("live/compose.yaml", /^ {2}VITE_(\w+): https/gm)).map((name) => name.toLowerCase());
  assert.deepEqual(apps.filter((name) => !live.includes(name)), [], "live/compose.yaml");
  const copied = found("Dockerfile", /COPY .*apps\/(\w+)\/package\.json/g);
  assert.deepEqual(apps.filter((name) => !copied.includes(name)), [], "Dockerfile");
  const checked = text("live/check.ts");
  assert.deepEqual(apps.filter((name) => !checked.includes(name.toUpperCase())), [], "live/check.ts");
  const local = text("site/docs/local/index.html");
  assert.deepEqual([...ports.keys()].filter((name) => !local.includes(`<code>${name}</code>`)), [], "docs/local");
});

test("every list of the ports has all of them", () => {
  const all = sorted(ports.values());
  assert.deepEqual(sorted(found("compose.yaml", /"127\.0\.0\.1:(51\d\d):\1"/g)), all, "compose.yaml");
  assert.deepEqual(sorted(found("site/src/shell.ts", /localhost:(51\d\d)/g)), sorted([...ports].filter(([name]) => name !== "site").map(([, port]) => port)), "shell.ts");
  for (const [name, port] of ports) if (name !== "site") assert.match(text("site/src/shell.ts"), new RegExp(`${name}: .*localhost:${port}`));
  /** Those named in a sentence, also as `5171 to 5179`. */
  const named = (words: string) => sorted([...words.matchAll(/\b(51\d\d)(?: to (51\d\d))?/g)].flatMap(([, from, to]) =>
    Array.from({ length: Number(to ?? from) - Number(from) + 1 }, (_, i) => String(Number(from) + i))));
  assert.deepEqual(named(/- Ports .*/.exec(text("README.md"))![0]), all, "README.md");
  // 5180 is for an app of one's own.
  assert.deepEqual(named(text("site/docs/local/index.html").match(/<tr><td>5.*/g)!.join()).filter((port) => port !== "5180"), all, "docs/local");
});

test("what agents read names the versions we use", () => {
  const [sdk] = found("engine/Cargo.toml", /^thruput-sdk = "=([\d.]+)"/gm), [engine] = found("gateway/src/version.ts", /THRUPUT = "([\d.]+)"/g);
  for (const path of ["site/public/skill.md", "site/public/llms.txt"]) {
    assert.deepEqual(sorted(found(path, /thruput-sdk(?:` |\/)([\d.]+\d)/g)), [sdk], path);
    assert.deepEqual(found(path, /`thruput` ([\d.]+\d)/g), [engine], path);
  }
});

test("every test of the gateway runs in both lists", () => {
  // Needs our own build of the engine, and runs where there is one.
  const all = readdirSync(new URL("../gateway/test", import.meta.url)).filter((name) => name.endsWith(".test.ts") && name !== "engines.test.ts");
  const named = (path: string, lines: RegExp) => sorted([...text(path).match(lines)!.join().matchAll(/\btest\/([\w-]+\.test\.ts)/g)].map(([, name]) => name!));
  assert.deepEqual(named("gateway/package.json", /"test": .*/g), sorted(all), "gateway/package.json");
  assert.deepEqual(named(".github/workflows/check.yml", /- run: node --test .*/g), sorted(all), "check.yml");
});

test("they are counted right", () => {
  const word = ["ten", "eleven", "twelve", "thirteen", "fourteen"][apps.length - 10]!;
  for (const path of ["README.md", "compose.yaml", "site/public/llms.txt", "site/public/skill.md", "site/apps/index.html"]) {
    // Not "beside the nine apps we had", which tells of a measurement of then.
    const counts = found(path, /\b(\w+) apps\b(?! we had)/gi).filter((one) => /^(nine|ten|eleven|twelve|thirteen|fourteen)$/i.test(one));
    assert.ok(counts.length, path);
    for (const one of counts) assert.equal(one.toLowerCase(), word, path);
  }
});

test("every page of every app leads to Flyby, and to the next app until all were seen", () => {
  const seen = new Set<string>();
  for (let at = "tapline"; !seen.has(at); ) {
    seen.add(at);
    const html = footed(text(`apps/${at}/index.html`), `VITE_${at.toUpperCase()}`);
    const next = /class="flyby"><a href="http:\/\/localhost:5172">Built on Flyby<\/a> <a href="http:\/\/localhost:(\d+)">/.exec(html)?.[1];
    assert.ok(next, at);
    at = [...ports].find(([, port]) => port === next)![0];
  }
  assert.deepEqual(sorted(seen), apps);
  assert.match(footed(text("apps/dice/index.html"), "VITE_DICE", { VITE_TAPLINE: "https://tapline.test" }), /<a href="https:\/\/tapline\.test">Next app: Tapline</);
  assert.doesNotMatch(footed(text("apps/dice/index.html"), "VITE_ADDRESS"), /Next app/);
});

test("the cell game has one name wherever people read it", () => {
  const pages = ["apps", "site"].flatMap((at) => readdirSync(new URL(`../${at}`, import.meta.url), { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".html") && !/node_modules|dist|data/.test(path)).map((path) => `${at}/${path}`));
  assert.ok(pages.includes("apps/engulf/index.html") && pages.includes("site/index.html"));
  assert.deepEqual(pages.filter((path) => /\bEngulf\b/.test(text(path))), [], "a page says %CELL%");
  assert.match(filled(text("apps/engulf/index.html")), new RegExp(`<h1>${CELL}</h1>`));
  // Those two can't take it from cell.ts.
  assert.ok(text("README.md").includes(`| ${CELL} |`), "README.md");
  for (const name of [CELL, "Engulf"]) assert.ok(whyNotName(name), `gateway/src/name-rules.ts: no player may be called ${name}`);
});
