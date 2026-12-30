import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dress, PAGES, searchable, source } from "./manual.ts";
import { search } from "./match.ts";
import { snippets } from "./snippets.ts";

const root = join(import.meta.dirname, "../..");
const site = join(root, "site");
/** Without layout, attributes and the marks that make a comment. */
const squeeze = (text: string) =>
  text.replace(/^\s*#\[.*\]$/gm, "").replace(/^\s*(\/\/[/!]?|\/\*\*?|\*(?!\/))|\*\/$/gm, "").replace(/\s+/g, " ").trim();
const pages = PAGES.map(({ path }) => ({ path, html: source(path) }));
/** Without the code on the page, which may show ids of its own. */
const ids = (html: string) => [...html.replace(/<pre.*?<\/pre>/gs, "").matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id!);

test("what the docs quote is what the code says", () => {
  const quoted = pages
    .flatMap(({ path, html }) => snippets(html).map((s) => ({ ...s, path })))
    // The files the reader writes, which site/first-app.check.ts builds.
    .filter((s) => s.src && !/garden|examples\/first\.ts/.test(s.src));
  assert(quoted.length > 100);
  const stale = quoted.flatMap(({ path, src, code }) => {
    const file = squeeze(readFileSync(join(root, src!.split(",")[0]!), "utf8"));
    return code.split(/\n\s*\n|…/).map(squeeze).filter((part) => !file.includes(part)).map((part) => `${path} ${src}: ${part}`);
  });
  assert.deepEqual(stale, []);
});

test("the tutorial uses only fields that the counter's page has", () => {
  const code = snippets(source("/docs/first-app/")).filter((s) => s.src?.endsWith("/trip.ts")).map((s) => s.code).join("\n");
  const trip = readFileSync(join(root, "apps/starter/src/trip.ts"), "utf8");
  const used = [...new Set([...code.matchAll(/this\.(#?\w+)/g)].map(([, name]) => name!))];
  assert(used.length > 2);
  assert.deepEqual(used.filter((name) => !new RegExp(`^  (readonly |async |get )*${name}\\b`, "m").test(trip)), []);
});

test("no command to paste has a comment, which the Mac's shell takes for words of the command", () => {
  const blocks = [...pages, { path: "/security/limits/", html: readFileSync(join(site, "security/limits/index.html"), "utf8") }]
    .flatMap(({ path, html }) => snippets(html).map(({ code }) => ({ path, code })));
  const readmes = ["apps", "contracts"].flatMap((at) => [at, ...readdirSync(join(root, at)).map((name) => `${at}/${name}`)]).map((at) => `${at}/README.md`).filter((path) => existsSync(join(root, path)));
  assert(readmes.length >= 5);
  for (const path of ["README.md", "AGENTS.md", "evidence/README.md", "site/public/skill.md", ...readmes]) for (const [, code] of readFileSync(join(root, path), "utf8").matchAll(/```sh\n(.*?)```/gs)) blocks.push({ path, code: code! });
  const commands = blocks.flatMap(({ path, code }) => code.split("\n").filter((line) => /^\(?(# |[A-Z_]+=\S+ |cd |np[mx] |cargo |curl |node |cp |git |docker |brew |rustup )/.test(line)).map((line) => `${path} ${line}`));
  assert(commands.length > 50);
  assert.deepEqual(commands.filter((line) => /\s#/.test(line)), []);
});

test("the status page has a line for every app", () => {
  const [, list] = readFileSync(join(site, "src/shell.ts"), "utf8").match(/const APPS[^{]*\{(.*?)\};/s)!;
  const names = [...list!.matchAll(/^  (\w+):/gm)].map(([, name]) => name!);
  assert(names.length > 7);
  const page = readFileSync(join(site, "status/index.html"), "utf8");
  assert.deepEqual(names.filter((name) => !page.includes(`data-check="${name}"`)), []);
});

test("every link in the docs leads somewhere", () => {
  const broken = pages.flatMap(({ path, html }) =>
    [...html.matchAll(/href="([^"]+)"/g)].flatMap(([, href]) => {
      if (/^https?:/.test(href!)) return [];
      const [to, id] = href!.split("#") as [string, string?];
      const target = to || path;
      const inDocs = pages.find((p) => p.path === target);
      const file = [join(site, target, "index.html"), join(site, "public", target)].find((f) => existsSync(f));
      if (!inDocs && (!file || target.startsWith("/docs/"))) return [`${path} -> ${href}`];
      const there = inDocs?.html ?? readFileSync(file!, "utf8");
      return id && !ids(there).includes(id) ? [`${path} -> ${href}`] : [];
    }),
  );
  assert.deepEqual(broken, []);
});

test("a hash beside the name of a built contract is that file's, or the text says it's an earlier version", () => {
  const wrong = (text: string) =>
    text.split(/\n\n|\n(?=[|-])/).flatMap((part) => {
      const files = [...part.matchAll(/contracts\/(?:engine|stellar)\/\w+\.(?:wasm|rv32a)/g)].map(([file]) => createHash("sha256").update(readFileSync(join(root, file))).digest("hex"));
      if (!files.length || part.includes("an earlier version")) return [];
      const hashes = part.replace(/\]\([^)]*\)/g, "]").match(/\b(?=[a-f]*\d)[0-9a-f]{8,64}\b/g) ?? [];
      return hashes.filter((hash) => !files.some((file) => file.startsWith(hash)));
    });
  assert.deepEqual(wrong("`contracts/stellar/flyby_hub.wasm`, SHA-256 `0123456789abcdef`"), ["0123456789abcdef"]);
  for (const name of ["README.md", "evidence/README.md"]) assert.deepEqual(wrong(readFileSync(join(root, name), "utf8")), [], name);
});

test("no page uses an id twice", () => {
  for (const { path, html } of pages) {
    const all = ids(dress(path, readFileSync(join(site, path, "index.html"), "utf8")));
    assert.deepEqual(all.filter((id, i) => all.indexOf(id) !== i), [], path);
    assert.match(html, /<h1>/, path);
  }
});

test("everything in the reference is explained", () => {
  const silent = pages.flatMap(({ path, html }) => [
    ...[...html.matchAll(/<section id="([^"]+)" class="entry">(.*?)<\/section>/gs)]
      .filter(([, , body]) => !/<p>/.test(body!))
      .map(([, id]) => `${path}#${id}`),
    ...[...html.matchAll(/<td><code>([^<]+)<\/code><\/td>(?:<td><code>[^<]*<\/code><\/td>)?<td><\/td>/g)].map(([, name]) => `${path} ${name}`),
  ]);
  assert.deepEqual(silent, []);
});

test("the OpenAPI file and the HTTP page list what the gateway serves", () => {
  const server = readFileSync(join(root, "gateway/src/server.ts"), "utf8");
  const api = JSON.parse(readFileSync(join(site, "public/openapi.json"), "utf8"));
  const http = pages.find((p) => p.path === "/docs/reference/http/")!.html;
  const routes = [...server.matchAll(/case "(GET|POST) (\S+)"/g)].map(([, verb, path]) => `${verb} ${path}`).sort();
  const described = Object.entries<object>(api.paths).flatMap(([path, verbs]) => Object.keys(verbs).map((v) => `${v.toUpperCase()} ${path}`));
  assert.deepEqual(described.sort(), routes);
  for (const route of routes) assert(http.includes(`<h2><code>${route}</code></h2>`), route);
  const allowed = [...server.slice(server.indexOf("ALLOWED = new Set(["), server.indexOf("]);")).matchAll(/"(\w+)"/g)].map(([, m]) => m!).sort();
  assert(allowed.length > 10);
  assert.deepEqual([...api.components.schemas.Request.properties.method.enum].sort(), allowed);
  for (const method of allowed) assert(http.includes(`<td><code>${method}</code></td>`), method);
});

/** The fields of an interface and of the objects in it, as `cashOuts.closed.why`, with `?` behind those that can be missing. */
function fieldsOf(file: string, name: string) {
  const text = readFileSync(join(root, file), "utf8").split(`export interface ${name} `)[1]!.replace(/\/\*.*?\*\//gs, "");
  const fields: string[] = [];
  const within: string[] = [];
  let last = "";
  for (const [token] of text.matchAll(/\w+\??(?=:)|[{}]/g)) {
    if (token === "{") within.push(last);
    else if (token !== "}") fields.push([...within.slice(1), last = token].join(".").replace(/\?\./g, "."));
    else if (within.pop() === "" && !within.length) break;
  }
  return fields.sort();
}

/** The same of a schema. */
function describedBy(schema: any, before = ""): string[] {
  const { properties = {}, required = [] } = schema;
  return Object.entries<any>(properties).flatMap(([name, one]) => {
    const inner = one.items ?? (one.additionalProperties || one);
    return [`${before}${name}${required.includes(name) ? "" : "?"}`, ...describedBy(inner, `${before}${name}.`)];
  }).sort();
}

test("the OpenAPI file has the same fields of a session's status as the SDK", () => {
  const { Status } = JSON.parse(readFileSync(join(site, "public/openapi.json"), "utf8")).components.schemas;
  const network = fieldsOf("sdk/src/stellar.ts", "StellarNetwork").map((field) => `network.${field}`);
  assert.deepEqual(describedBy(Status), [...fieldsOf("sdk/src/flyby.ts", "Status"), ...network].sort());
  assert(network.length > 2);
});

test("the search finds a page by its words, best first", () => {
  const all = searchable();
  const first = (asked: string) => search(all, asked)[0];
  assert.equal(first("session keys")!.to.split("#")[0], "/docs/keys/");
  assert.match(first("AlreadyDelegated")!.around.join(""), /AlreadyDelegated/);
  assert.deepEqual(search(all, "zebra crossing"), []);
});

test("the diff of Stellar's example contract is what the pages count, and what the contract has", () => {
  const lines = readFileSync(join(root, "evidence/single-offer.diff"), "utf8").split("\n").filter((line) => /^[-+](?![-+]{2})/.test(line));
  const added = lines.filter((line) => line.startsWith("+")).map((line) => line.slice(1));
  assert.deepEqual([added.length, lines.length - added.length], [137, 1]);
  const now = readFileSync(join(root, "apps/offer/stellar/src/lib.rs"), "utf8").split("\n");
  assert.deepEqual(added.filter((line) => !now.includes(line)), []);
  assert(readFileSync(join(site, "use/index.html"), "utf8").includes("137 lines added, 1 removed"));
});
