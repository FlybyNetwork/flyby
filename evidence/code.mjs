// Compares the code of a session's own contracts with the files in contracts/engine.
// Usage: node evidence/code.mjs https://session.flyby.network [<address of an app's contract> ...]
import { readdirSync, readFileSync } from "node:fs";

const [session = "http://127.0.0.1:8787", ...apps] = process.argv.slice(2);
const folder = new URL("../contracts/engine/", import.meta.url);
const files = readdirSync(folder).filter((name) => name.endsWith(".rv32a"))
  .map((name) => ({ name, code: readFileSync(new URL(name, folder)).toString("hex") }));

async function ask(method, params) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const answer = await fetch(new URL("/rpc", session), { method: "POST", headers: { "content-type": "application/json" }, body });
  const { result, error } = await answer.json();
  if (error) throw new Error(`${method}: ${error.message}`);
  return result;
}

const { port, tasks, random, keys, feeds, tokens } = await (await fetch(new URL("/status", session))).json();
const all = [["port", port], ["tasks", tasks], ["random", random], ["keys", keys],
  ...feeds.map(({ name, engine }) => [name, engine]), ...tokens.map(({ symbol, engine }) => [symbol, engine]), ...apps.map((app) => [app, app])];
let other = 0;
for (const [name, address] of all) {
  const { deployment } = await ask("getContractDeployment", { address });
  const { contractXdr } = await ask("getContractArtifact", { hash: deployment.hash });
  // The code comes after its type and its length, and is filled up to four bytes.
  const same = files.find(({ code }) => code.length === 2 * deployment.size && contractXdr.slice(18).startsWith(code));
  if (!same) other++;
  console.log(`${name.padEnd(9)} ${same ? `the same as contracts/engine/${same.name}` : "other code than any file here"}`);
}
process.exitCode = other ? 1 : 0;
