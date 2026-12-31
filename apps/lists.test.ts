import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import type { Plugin } from "vite";
import { whyNotName } from "../gateway/src/name-rules.ts";
import { lead } from "../site/src/absent.ts";
import { FOOTER } from "../site/src/frame.ts";
import { CELL, named as filled } from "./cell.ts";
import { OWN } from "./own.ts";
import { APPS, COLOURS, footed, marked, preview, switched } from "./preview.ts";

const text = (path: string): string =>
  // Each region serves Holdfast, and the rest is in one place.
  path === "live/" ? text("live/Caddyfile") + text("live/region.Caddyfile") : readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const found = (path: string, what: RegExp) => [...text(path).matchAll(what)].map(([, one]) => one!);
const sorted = (all: Iterable<string>) => [...new Set(all)].sort();

/** As start.ts has them: every page that `npm start` serves, and its port. */
const ports = new Map([...text("start.ts").matchAll(/\b(\w+): "(51\d\d)"/g)].map(([, name, port]) => [name!, port!]));
const apps = sorted(ports.keys()).filter((name) => name !== "site");

const tracked = spawnSync("git", ["ls-files", "apps/*/package.json"], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).stdout ?? "";
test("every app that git keeps is one of our own, so that no test passes it over", { skip: !tracked && "this copy has no git" }, () => {
  assert.deepEqual(sorted([...tracked.matchAll(/^apps\/(\w+)\/package\.json$/gm)].map(([, name]) => name!)), OWN, "Dockerfile");
});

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
  // The board is no app of ours, and only there to be copied.
  const templates = [...order, "board"].filter((name) => existsSync(new URL(`../site/docs/templates/${name}/index.html`, import.meta.url)));
  assert.equal(templates.length, 6);
  // `ports` above is in the order of start.ts, which prints the pages and names them in an error.
  assert.deepEqual([...ports.keys()], ["site", ...order], "start.ts");
  assert.deepEqual([.../const TEMPLATES = \[(.*)\]/.exec(text("new.ts"))![1]!.matchAll(/"(\w+)"/g)].map(([, name]) => name), templates, "new.ts");
  assert.deepEqual(found("site/src/manual.ts", /"\/docs\/templates\/(\w+)\/"/g), templates, "the docs' menu");
  assert.deepEqual(found("site/docs/templates/index.html", /<tr><td><a href="\/docs\/templates\/(\w+)\/">/g), templates, "docs/templates");
  assert.deepEqual(found("site/docs/templates/index.html", /<td data-in="Start from">(\w+)<\/td>/g), templates, "docs/templates#fit");
  assert.deepEqual(found("site/public/skill.md", new RegExp(`^- \`(${templates.join("|")})\`:`, "gm")), templates, "skill.md");
  const said = { budget: "a budget", stream: "pay by the second", auction: "sealed-bid auction", predict: "up or down", dice: "dice", board: "one board for everybody" } as Record<string, string>;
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
  // Holdfast has no money in it, and the events of the other two tell that their programs run.
  const programs = apps.filter((name) => ["house", "host", "shop", "keeper", "maker"].some((kind) => existsSync(new URL(`${name}/${kind}/main.ts`, import.meta.url))) && !["holdfast", "tapline", "exchange"].includes(name));
  assert.deepEqual(programs.filter((name) => !checked.match(/for \(const name of \[(.*?)\]\) await lives/)?.[1]!.includes(`"${name.toUpperCase()}"`)), [], "live/check.ts, a sign of life");
  assert.deepEqual([...ports.keys()].filter((name) => !local.includes(`<code>${name}</code>`)), [], "docs/local");
});

test("an app whose money live/owed.ts counts says so where it's set up, or --replace wouldn't ask", () => {
  const setUp = OWN.filter((name) => existsSync(new URL(`${name}/deploy.ts`, import.meta.url)) && text(`apps/${name}/deploy.ts`).includes("await launch({"));
  const counted = found("live/owed.ts", /^import \{ owes as \w+ \} from "\.\.\/apps\/(\w+)\/owes\.ts";$/gm);
  assert.deepEqual(setUp.filter((name) => /^ {2}owes,$/m.test(text(`apps/${name}/deploy.ts`))).sort(), sorted(counted));
  // The others hold none on the session. What the offer's contract on Stellar holds is asked there.
  assert.deepEqual(setUp.filter((name) => !counted.includes(name)).sort(), ["board", "dice", "offer", "starter"]);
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
  const nightly = found("engine/rust-toolchain.toml", /^channel = "(.+)"/gm);
  assert.deepEqual([...new Set(found("site/public/skill.md", /\b(nightly-[\d-]+\d)/g))], nightly, "skill.md");
});

test("the core that Thruput's release is asked to run is the one that our patches are for", () => {
  assert.deepEqual(found("gateway/src/version.ts", /CORE = "([^"]+)"/g), found("engine-patches/Dockerfile", /HOGD_DISTRIBUTION_VERSION=(\S+)/g));
});

test("every test of the gateway runs, here and in check", () => {
  // Needs our own build of the engine, and runs where there is one.
  const all = readdirSync(new URL("../gateway/test", import.meta.url)).filter((name) => name.endsWith(".test.ts") && name !== "engines.test.ts");
  const named = (path: string, lines: RegExp) => sorted([...text(path).match(lines)!.join().matchAll(/\btest\/([\w-]+\.test\.ts)/g)].map(([, name]) => name!));
  assert.deepEqual(named("gateway/package.json", /"test:(alone|council|engine)": .*/g), sorted(all), "gateway/package.json");
  assert.match(text("gateway/package.json"), /"test": "npm run test:alone && npm run test:council && npm run test:engine"/, "gateway/package.json");
  const check = ".github/workflows/check.yml";
  assert.match(text(check), /- run: npm run test:alone\n/, check);
  assert.match(text(check), /- run: npm run test:\$\{\{ matrix\.tests \}\}\n +env: \{ SHARD: "\$\{\{ matrix\.shard \}\}" \}/, check);
  assert.deepEqual(found(check, /- \{ tests: (.+) \}/g), ["council", ...[1, 2, 3].map((n) => `engine, shard: ${n}/3`)], check);
  assert.match(text(check), /tests="[^"]* test\/engines\.test\.ts[^"]*"/, check);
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

test("with only some apps started, each leads to those and names the rest", () => {
  const all = APPS.map(([name]) => name), without = (...runs: string[]) => ({ VITE_LEFT_OUT: all.filter((name) => !runs.includes(name)).join() });
  const page = (name: string) => text(`apps/${name}/index.html`), next = (name: string, ...runs: string[]) => /Next app: ([^<]+)</.exec(footed(page(name), `VITE_${name.toUpperCase()}`, without(...runs)))?.[1];
  assert.deepEqual([next("tapline", "tapline", "budget"), next("budget", "tapline", "budget"), next("tapline", "tapline")], ["Budget", "Tapline", undefined]);
  assert.match(footed(page("tapline"), "VITE_TAPLINE", without("tapline")), /class="flyby"><a href="http:\/\/localhost:5172">Built on Flyby<\/a><\/span>/);
  const [, list] = /<div id="apps-list"[^>]*>(.*)<\/div>/.exec(switched(page("tapline"), "VITE_TAPLINE", without("tapline", "budget")))!;
  assert.deepEqual([...list!.matchAll(/<(a|p)[^>]*><b>([^<]+)<\/b>/g)].map(([, tag, title]) => [tag, title]), [["p", "Tapline"], ["a", "Budget"], ["p", "Not started"], ["a", "Flyby"]]);
  assert.ok(list!.includes(`<span>${APPS.filter(([name]) => !["tapline", "budget"].includes(name)).map(([, title]) => title).join(", ")}</span>`));
});

test("an app that runs without the site leads to the public one", async () => {
  const { plugins } = await preview("VITE_TAPLINE")({ mode: "test", command: "serve" });
  const { transformIndexHtml } = (plugins as Plugin[]).find(({ name }) => name === "addresses")!;
  const sites = () => sorted([...(transformIndexHtml as (html: string) => string)(text("apps/tapline/about/index.html")).matchAll(/http:\/\/localhost:5172|https:\/\/flyby\.network/g)].map(([site]) => site));
  assert.deepEqual(sites(), ["http://localhost:5172"]);
  process.env.VITE_LEFT_OUT = "site,dice";
  try {
    assert.deepEqual(sites(), ["https://flyby.network"]);
  } finally {
    delete process.env.VITE_LEFT_OUT;
  }
});

test("the site's links lead to the apps that run, and those to the others say that they weren't started", () => {
  const has = (textContent: string) => ({ textContent, append(more: string) { this.textContent += more; } });
  /** The links of a real page, with as much of a browser's page around them as this needs. */
  const linksOf = (html: string, isFoot = false) => [...filled(html).matchAll(/<a(?: class="([^"]*)")? data-app="(\w+)">(.*?)<\/a>(<\/)?/gs)].map(([, classes = "", app, inner, ends]) => {
    const [, strong] = /<strong>(.*?)<\/strong>/.exec(inner!) ?? [], bold = strong ? has(strong) : null;
    const is: Record<string, boolean> = { "footer a": isFoot, ".app": classes.split(" ").includes("app") };
    const matches = (selector: string) => selector.split(", ").some((one) => is[one] ?? assert.fail(`This page can't tell ${one}`));
    return { ...has(inner!.replace(/<[^>]+>/g, "").trim()), dataset: { app }, style: { cssText: "" }, bold, nextSibling: ends ? null : {}, querySelector: () => bold, closest: () => (isFoot ? {} : null), matches } as unknown as HTMLAnchorElement & { bold: typeof bold };
  });
  const shown = (path: string, apps: Record<string, string>) => {
    const html = text(path), links = linksOf(html), foot = linksOf(FOOTER, true), lede = has("as it was"), draws = has("as it was");
    assert.equal(links.length, html.match(/data-app="/g)!.length, path);
    lead({ querySelectorAll: () => [...links, ...foot], querySelector: (what: string) => (what === "#draws td" ? draws : lede) } as unknown as Document, apps);
    const said = (all: typeof links) => all.map((a) => `${a.bold?.textContent ?? a.textContent} > ${a.ariaDisabled ? "nothing" : a.href}`);
    return { links: said(links), foot: said(foot), lede: lede.textContent, draws: draws.textContent };
  };
  const all = Object.fromEntries(apps.map((name) => [name, `https://${name}.test`])), some = { budget: all.budget!, tapline: all.tapline! };
  const isOut = (title: string) => !["Budget", "Tapline"].includes(title);

  const list = shown("site/apps/index.html", some);
  assert.deepEqual(list.links, APPS.flatMap(([name, title]) => ["", title, `Open ${title}`].map((words) => (isOut(title) ? `${words && `${words} (not started)`} > nothing` : `${words} > https://${name}.test`))));
  assert.deepEqual(list.foot, APPS.map(([name, title]) => (isOut(title) ? `${title} (not started) > nothing` : `${title} > https://${name}.test`)));
  assert.match(list.lede, /^Open one and try it with test money\. This start left out Holdfast, .+, Coin flip and Dice\. A plain npm start has them all\.$/);
  assert.equal(list.draws, "None since you opened this page. Rolls in Dice would show here, but this start left it out.");
  assert.match(shown("site/apps/index.html", {}).lede, /^This start left out Tapline, /);

  // "Try Budget" stands after a sentence, and the card with its name further down.
  for (const path of ["site/index.html", "site/use/index.html"]) {
    const { links } = shown(path, some);
    assert.ok(links.includes("Try Budget > https://budget.test") && links.includes("Try Stream (not started) > nothing") && links.includes(`Play ${CELL} (not started) > nothing`), path);
    assert.deepEqual(links.filter((link) => link.includes("flyby.network")), [], path);
  }
  // Those in a sentence keep its words.
  assert.deepEqual(shown("site/prices/index.html", some).links, ["Tapline > https://tapline.test", "Up or down > https://predict.flyby.network"]);
  assert.deepEqual(shown("site/docs/project/index.html", some).links, ["live game > https://holdfast.flyby.network"]);
  assert.deepEqual(shown("site/security/limits/index.html", some).links, ["Exchange > https://exchange.flyby.network"]);

  // As on a server, where all run.
  for (const path of ["site/index.html", "site/apps/index.html", "site/explorer/index.html"]) {
    const { links, foot, lede, draws } = shown(path, all);
    assert.deepEqual([lede, draws, foot], ["as it was", "as it was", APPS.map(([name, title]) => `${title} > https://${name}.test`)], path);
    assert.ok(links.every((link) => / > https:\/\/\w+\.test$/.test(link) && !link.includes("not started")), path);
  }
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
  for (const app of ["starter", "dice", "auction", "predict", "budget", "stream", "board"]) {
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

test("no page takes the engine that npm start fetches for Thruput's release", () => {
  const inside = (dir: string): string[] => readdirSync(new URL(`../${dir}`, import.meta.url), { recursive: true, encoding: "utf8" }).map((name) => `${dir}/${name}`);
  const pages = ["README.md", "AGENTS.md", "site/public/skill.md", ...inside("site/docs"), ...inside("evidence")].filter((name) => /\.(md|html|txt|ts)$/.test(name));
  const wrong = /npm start('s engine| (runs|uses|installs) Thruput's)|engine (that|which) npm start (runs|installs|uses)/;
  assert.ok(pages.length > 40);
  assert.deepEqual(pages.filter((name) => wrong.test(text(name).replace(/<[^>]*>|`/g, "").replace(/\s+/g, " "))), []);
});

test("whoever asks for a check waits for what it says", () => {
  const files = ["gateway/src", "gateway/scripts", "sdk/src", "live", "evidence"].flatMap((dir) =>
    readdirSync(new URL(`../${dir}`, import.meta.url)).filter((name) => name.endsWith(".ts")).map((name) => `${dir}/${name}`)).concat("start.ts");
  const checks = sorted(files.flatMap((path) => found(path, /^export async function (check\w+)/gm)));
  assert.ok(checks.includes("checkForCouncil"));
  const forgotten = files.flatMap((path) => {
    // One that is of this file may have the same name, and nothing to wait for.
    const others = checks.filter((name) => !text(path).includes(`export function ${name}(`));
    return found(path, new RegExp(`^(?!.*(?:await|return|function|=>) (?:\\(await import\\("[^"]+"\\)\\)\\.)?(?:${others.join("|")})\\()(.*\\b(?:${others.join("|")})\\(.*)`, "gm")).map((line) => `${path}: ${line.trim()}`);
  });
  assert.deepEqual(forgotten, []);
});
