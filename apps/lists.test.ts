import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import type { Plugin } from "vite";
import { whyNotName } from "../gateway/src/name-rules.ts";
import { FOOTER } from "../site/src/frame.ts";
import { CELL, named as filled } from "./cell.ts";
import { APPS, COLOURS, footed, marked, preview, switched } from "./preview.ts";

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
  assert.deepEqual(APPS.map(([name, title, port]) => [name, title, port]), named, "apps/preview.ts");
  // The same order wherever people see them.
  const order = APPS.map(([name]) => name);
  for (const [path, what] of lists.filter(([path]) => /^site\/((apps|status)\/)?index/.test(path))) assert.deepEqual(found(path, what), order, path);
  const local = text("site/docs/local/index.html");
  // Also where they stand by name, and the templates among them.
  const byName = (path: string, from: string, to: string) => {
    const part = text(path).split(from)[1]!.split(to)[0]!;
    return APPS.map(([name, title]) => [name, part.search(new RegExp(`\\b${title}\\b`))] as const).toSorted(([, a], [, b]) => a - b).map(([name, at]) => (at < 0 ? `no ${name}` : name));
  };
  assert.deepEqual(byName("README.md", "| Contract | On Stellar | Contract | On Stellar |", "\n\n"), order, "README.md");
  assert.deepEqual(byName("evidence/README.md", "| App | Transaction |", "\n\n"), order, "evidence/README.md");
  assert.deepEqual([.../Names for <code>--apps<\/code>.*/.exec(local)![0].matchAll(/<code>(\w+)<\/code>/g)].map(([, name]) => name).filter((name) => name !== "site"), order, "docs/local");
  const templates = order.filter((name) => existsSync(new URL(`../site/docs/templates/${name}/index.html`, import.meta.url)));
  assert.equal(templates.length, 5);
  // `ports` above is in the order of start.ts, which prints the pages and names them in an error.
  assert.deepEqual([...ports.keys()], ["site", ...order], "start.ts");
  assert.deepEqual([.../const TEMPLATES = \[(.*)\]/.exec(text("new.ts"))![1]!.matchAll(/"(\w+)"/g)].map(([, name]) => name), templates, "new.ts");
  assert.deepEqual(found("site/src/manual.ts", /"\/docs\/templates\/(\w+)\/"/g), templates, "the docs' menu");
  assert.deepEqual(found("site/docs/templates/index.html", /<tr><td><a href="\/docs\/templates\/(\w+)\/">/g), templates, "docs/templates");
  assert.deepEqual(found("site/docs/templates/index.html", /<tr><td>[^<]+<\/td><td>(\w+)<\/td>/g), templates, "docs/templates#fit");
  assert.deepEqual(found("site/public/skill.md", new RegExp(`^- \`(${templates.join("|")})\`:`, "gm")), templates, "skill.md");
  const said = { budget: "a budget", stream: "pay by the second", auction: "sealed-bid auction", predict: "up or down", dice: "dice" } as Record<string, string>;
  const line = /\/docs\/templates\/\): (.*)/.exec(text("site/public/llms.txt"))![1]!;
  assert.deepEqual(line.split(", ").map((one) => templates.find((name) => one.startsWith(said[name]!))), templates, "llms.txt");
  const [description] = found("site/docs/templates/index.html", /<meta name="description" content="([^"]+)"/g);
  const told = templates.map((name) => description!.search(new RegExp(said[name]!.replaceAll(" ", "[ -]"))));
  assert.ok(told[0]! > 0 && told.every((at, i) => !i || at > told[i - 1]!), description);
  const live = sorted(found("live/compose.yaml", /^ {2}VITE_(\w+): https/gm)).map((name) => name.toLowerCase());
  assert.deepEqual(apps.filter((name) => !live.includes(name)), [], "live/compose.yaml");
  const copied = found("Dockerfile", /COPY .*apps\/(\w+)\/package\.json/g);
  assert.deepEqual(apps.filter((name) => !copied.includes(name)), [], "Dockerfile");
  const checked = text("live/check.ts");
  assert.deepEqual(apps.filter((name) => !checked.includes(name.toUpperCase())), [], "live/check.ts");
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

test("every page of every app has our mark on its tab and in its foot, and a developer's own app neither", async () => {
  const shape = / d="(M[^"]+)"/.exec(text("site/public/favicon.svg"))![1]!;
  assert.deepEqual(sorted(Object.keys(COLOURS)), apps);
  for (const path of ["site/src/frame.ts", "site/index.html"]) assert.ok(text(path).includes(`d="${shape}"`), `${path} draws another mark`);
  const home = "apple-touch-icon.png";
  assert.ok(text("site/vite.config.ts").includes(`href="/${home}"`) && existsSync(new URL(`../site/public/${home}`, import.meta.url)));
  /** A page's text as the app's build leaves it. */
  const built = async (html: string, at: string) => {
    const { plugins } = await preview(at)({ mode: "test", command: "build" });
    const { transformIndexHtml } = (plugins as Plugin[]).find(({ name }) => name === "addresses")!;
    return (transformIndexHtml as (html: string) => string)(html);
  };
  for (const app of apps) {
    // Tapline's play page only leads on to the board.
    const pages = readdirSync(new URL(app, import.meta.url), { recursive: true, encoding: "utf8" }).filter((path) => /^(?!play)([\w-]+\/)?index\.html$/.test(path) && !/^(dist|data)/.test(path));
    for (const page of pages) {
      const html = text(`apps/${app}/${page}`), own = await built(html, `VITE_${app.toUpperCase()}`);
      const [, icon = ""] = /<link rel="icon" href="data:image\/svg\+xml,([^"]+)"/.exec(own) ?? [];
      assert.ok(icon.includes(`d='${shape}'`) && icon.includes(`%23${COLOURS[app]!.slice(1)}`) && !icon.includes("#"), `${app}/${page}`);
      assert.match(own, /rel="apple-touch-icon"/);
      assert.match(own, new RegExp(`Built on <svg[^>]+>.*${shape}.*</svg>Flyby</a>`), `${app}/${page}`);
      assert.equal(marked(html, "VITE_ADDRESS"), html);
      assert.match(html, /<link rel="icon" href="data:," \/>/, `${app}/${page}`);
    }
  }
});

test("the name on every page of every app opens the list of them all, in the site's order", () => {
  const names = { VITE_DICE: "https://dice.test" };
  const site = [...FOOTER.matchAll(/data-app="(\w+)">([^<]+)</g)].map(([, name, title]) => [name === "dice" ? "https://dice.test" : `http://localhost:${ports.get(name!)}`, title]);
  for (const [app, title, port] of APPS) {
    const root = new URL(`${app}/`, import.meta.url);
    const pages = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((path) => /^(\w[\w-]*\/)?index\.html$/.test(path) && !/^(dist|data|public)\//.test(path));
    assert.ok(pages.includes("index.html"), app);
    for (const page of pages) {
      const html = filled(text(`apps/${app}/${page}`)), at = `${app}/${page}`;
      // It only sends on to another page.
      if (html.includes('http-equiv="refresh"')) continue;
      const open = switched(html, `VITE_${app.toUpperCase()}`, names, `/${page}`);
      assert.equal(open.match(/<button [^>]*popovertarget="apps-list"/g)?.length, 1, at);
      assert.ok(open.includes(`<span>${title}</span>`), at);
      const [, list] = /<div id="apps-list" popover tabindex="-1" [^>]+>(.*)<\/div>/.exec(open)!;
      const rows = [...list!.matchAll(/<(?:a(?: autofocus)? href="([^"]+)"|p aria-current="true")><b>([^<]+)<\/b> <span>[^<]+</g)].map(([, href, name]) => [href, name]);
      assert.deepEqual(rows, [...site.map(([href, name]) => [name === title ? undefined : href, name]), ["http://localhost:5172", "Flyby"]], at);
      assert.equal(list!.match(/ autofocus/g)?.length, 1, at);
      assert.equal(port, Number(ports.get(app)));
    }
  }
  // Its front door draws its header itself, with the name from the page.
  assert.match(text("apps/holdfast/page/src/play/frontDoor.ts"), /getElementById\("name"\)[^]*el\("header", \{\}, el\("b", \{\}, gameName\(\)\)/);
});

test("where an app's name was a link, the list begins with it, but not on the page that it leads to", () => {
  const home = (path: string, page = path) => /<a autofocus class="home" href="([^"]+)">([^<]+)</.exec(switched(text(`apps/tapline${page}index.html`), "VITE_TAPLINE", {}, `${path}index.html`))?.slice(1);
  assert.deepEqual([home("/"), home("/odds/"), home("/about/")], [["/about/", "How Tapline works"], ["/about/", "How Tapline works"], undefined]);
  const about = switched(text("apps/exchange/about/index.html"), "VITE_EXCHANGE", {}, "/about/index.html");
  assert.match(about, /<a autofocus class="home" href="\/">Open Exchange</);
});

test("an app made from a template has no list of ours", () => {
  for (const app of ["starter", "dice", "auction", "predict", "budget", "stream"]) {
    const html = text(`apps/${app}/index.html`);
    assert.equal(switched(html, "VITE_ADDRESS"), html, app);
    assert.doesNotMatch(html, /apps-list|data-apps/, app);
  }
});

test("the cell game has one name wherever people read it", () => {
  const pages = ["apps", "site"].flatMap((at) => readdirSync(new URL(`../${at}`, import.meta.url), { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".html") && !/node_modules|dist|data/.test(path)).map((path) => `${at}/${path}`));
  assert.ok(pages.includes("apps/outgrow/index.html") && pages.includes("site/index.html"));
  assert.deepEqual(pages.filter((path) => /\bOutgrow\b/.test(text(path))), [], "a page says %CELL%");
  assert.match(filled(text("apps/outgrow/index.html")), new RegExp(`<h1>${CELL}</h1>`));
  // Those two can't take it from cell.ts.
  assert.ok(new RegExp(`\\b${CELL}\\b`).test(text("README.md")), "README.md");
  for (const name of [CELL, "Engulf"]) assert.ok(whyNotName(name), `gateway/src/name-rules.ts: no player may be called ${name}`);
});

test("the README counts the core's lines and the contracts as they are", () => {
  const readme = text("README.md");
  const rows = [...readme.matchAll(/\]\(([\w./]+)\) \((\d+)\)/g)].map(([, path, lines]) => [path!, Number(lines)] as const);
  assert.equal(rows.length, 4);
  const real = rows.map(([path]) => [path, text(path).split("\n").length - 1] as const);
  assert.deepEqual(rows, real);
  const all = real.reduce((sum, [, lines]) => sum + lines, 0).toLocaleString("en-US");
  assert.ok(readme.includes(`The core is ${all} lines in four files`), all);
  const contracts = readdirSync(new URL("../contracts/stellar", import.meta.url)).length;
  assert.ok(readme.includes(`all ${contracts} contracts in \`contracts/stellar\``), `${contracts} contracts`);
});
