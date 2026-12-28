import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";

import { lastOf, reasonOf } from "./reason.ts";

const here = (path: string) => new URL(path, import.meta.url).href;
/** Runs a program as start.ts does, and gives the reason that it says and all else. */
const ends = (code: string, named = true) => new Promise<{ why?: string; rest: string }>((done) => {
  const child = spawn(process.execPath, [...(named ? ["--import", here("failed.ts")] : []), "--input-type=module", "-e", code], { cwd: new URL("..", import.meta.url), stdio: ["ignore", "ignore", "pipe"] });
  let said = "";
  child.stderr.on("data", (chunk) => (said += chunk));
  child.once("close", () => {
    const lines = said.split("\n");
    const line = lines.find((one) => one.startsWith('{"kind":"failed"'));
    done({ why: line && (JSON.parse(line) as { why: string }).why, rest: lines.filter((one) => one !== line).join("\n") });
  });
});

const answers = async (status: number, body: string) => {
  const server = createServer((_, res) => void (status ? res.writeHead(status, { "content-type": "application/json" }).end(body) : undefined)).listen(0, "127.0.0.1");
  after(() => (server.closeAllConnections(), server.close()));
  await new Promise((done) => server.once("listening", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const SDK = `import * as sdk from "@flyby/sdk";`;

test("a part says in one line what ended it, whatever was thrown", { timeout: 60_000 }, async () => {
  const [busy, silent, rpc] = await Promise.all([answers(429, "{}"), answers(0, ""), answers(200, '{"jsonrpc":"2.0","id":1,"error":{"code":-32600,"message":"rpc says no"}}')]);
  const network = (url: string) => `{ passphrase: "Test SDF Network ; September 2015", rpcUrl: "${url}", friendbot: "${url}" }`;
  const cases: [code: string, why: string | RegExp][] = [
    [`${SDK} await sdk.friendbot(${network(busy)}, "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7")`, "Friendbot refused: 429"],
    [`${SDK} await sdk.openFlyby("${busy}", { background: true })`, /^Too many calls from your network/],
    [`await fetch("${silent}", { signal: AbortSignal.timeout(200) })`, "no answer in time"],
    [`import { rpc } from "@stellar/stellar-sdk"; await new rpc.Server("${rpc}", { allowHttp: true }).getHealth()`, "rpc says no"],
    [`${SDK} throw new sdk.FaucetEmpty("The faucet is empty.")`, "The faucet is empty"],
    [`${SDK} throw new sdk.NotTaken("not taken", { cause: new Error("no route\\nmore") })`, "not taken (no route)"],
    ['await fetch("http://127.0.0.1:1")', /^fetch failed \(.+\)$/],
    ['console.warn(new Error("harmless")); setTimeout(() => { throw new Error("the real one") })', "the real one"],
    ['throw "only text"', "only text"],
    ["throw { code: 7 }", "7"],
  ];
  await Promise.all(cases.map(async ([code, why]) => {
    const said = await ends(code);
    if (typeof why === "string") assert.equal(said.why, why, code);
    else assert.match(said.why ?? "", why, code);
    assert.ok(said.rest.length > 20, "the trace is still there for whoever wants it");
  }));
});

test("whatever is thrown has a reason in one line, and asking for it throws nothing", () => {
  const itself = new Error("round");
  itself.cause = itself;
  const cases: [thrown: unknown, why: string][] = [
    [{ fee: 5n }, "{ fee: 5n }"], [new Error(" \n "), "Error"], [new Error("  "), "Error"], [{ message: " ", code: -32600 }, "-32600"], [{ message: { text: "x" } }, "{ message: { text: 'x' } }"],
    [itself, "round"], [undefined, "undefined"], [" ", "no reason given"], [Symbol("a"), "Symbol(a)"], [Object.create(null), "[Object: null prototype] {}"],
    [new Error("a", { cause: new Error("b", { cause: { code: "ECONNREFUSED" } }) }), "a (b (ECONNREFUSED))"],
  ];
  for (const [thrown, why] of cases) assert.equal(reasonOf(thrown), why);
});

test("of a program that only wrote why, the last thing counts, and never a place in the code", { timeout: 60_000 }, async () => {
  const cases: [code: string, why: string | undefined][] = [
    ['console.error("The contracts of dice are not built. Build them first"); process.exit(1)', "The contracts of dice are not built. Build them first"],
    ['console.warn(new Error("harmless")); console.error("No session answers."); process.exit(1)', "No session answers"],
    ['console.warn(new Error("harmless")); class NotTaken extends Error {}; throw new NotTaken("the real one")', "the real one"],
    ['await fetch("data:,", { signal: AbortSignal.abort() })', "This operation was aborted"],
    ["process.exit(1)", undefined],
  ];
  await Promise.all(cases.map(async ([code, why]) => assert.equal(lastOf((await ends(code, false)).rest), why, code)));
  assert.equal(lastOf("\x1b[31merror when starting dev server:\nError: Port 5173 is already in use\n    at Server.onError (file:///a.js:1:2)\x1b[39m\n"), "Port 5173 is already in use");
  assert.equal(lastOf("    ^\n\n[DOMException [AbortError]: This operation was aborted]\n\nNode.js v24.24.0\n"), "This operation was aborted");
  assert.equal(lastOf("    ^\n\n[TypeError: fetch failed] {\n  [cause]: Error: bad port\n}\n\nNode.js v24.24.0\n"), "fetch failed");
});
