// Puts members on a session's council, or takes them off, while it runs. For its operator.
// Usage: node gateway/src/change-main.ts propose [--add G…[@https://its.address]] [--drop G…] [--threshold 4] [--instead]
//        node gateway/src/change-main.ts gather <line that came back> …
//        node gateway/src/change-main.ts finish        with the gateway stopped, a day later
// Each takes [--network testnet] [--dir gateway/data/testnet], and gather [--key owner.json] if the owner's key isn't in that folder.

import { join } from "node:path";
import { parseArgs } from "node:util";
import { NETWORKS } from "@flyby/sdk";
import { finish, gather, propose } from "./change.ts";
import { checkForCouncil } from "./node.ts";
import { checkOptions, takesOnly, whole } from "./options.ts";

const { values, tokens, positionals: [step, ...lines] } = parseArgs({
  tokens: true,
  allowPositionals: true,
  options: {
    network: { type: "string", default: "testnet" },
    dir: { type: "string" },
    add: { type: "string", multiple: true, default: [] },
    drop: { type: "string", multiple: true, default: [] },
    threshold: { type: "string" },
    key: { type: "string" },
    instead: { type: "boolean", default: false },
    anyway: { type: "boolean", default: false },
  },
});
checkOptions(tokens, ["add", "drop"]);
const COMMON = ["network", "dir"];
if (step === "propose") takesOnly(tokens, 1, [...COMMON, "key", "add", "drop", "threshold", "instead"]);
if (step === "gather") takesOnly(tokens, Infinity, [...COMMON, "key"]);
if (step === "finish") takesOnly(tokens, 1, [...COMMON, "anyway"]);
const { network } = values;
if (network !== "local" && network !== "testnet") throw new Error(`Unknown network ${network}`);
const net = NETWORKS[network];
const dir = values.dir ?? join(import.meta.dirname, "../data", network);
const left = ({ more, can, accept }: { more: number; can: string[]; accept: string[] }) => {
  if (more) console.log(`To announce it, ${more} more of these have to agree:\n  ${can.join("\n  ")}`);
  if (accept.length) console.log(`Before the new keys take over, all of these have to agree:\n  ${accept.join("\n  ")}`);
};
// With any other the gateway refuses to start, once the hub has the new keys already.
if (step === "finish" || (step === "propose" && values.add.length)) await checkForCouncil(network);
if (step === "propose") {
  const { text, line, ...rest } = await propose(dir, net, { ...values, threshold: whole("threshold", values.threshold) });
  console.log(`${text}\nTell each of them yourself what this is about, and have them run, in the folder where they start their member:\n  npm run member -- --approve ${line}\nOr with Docker:\n  docker exec -it flyby-member node gateway/src/member-main.ts --dir /data --approve ${line}`);
  left(rest);
  // One who has to agree to nobody else, such as the only signer.
  if (!rest.more) await told(await gather(dir, net, [], values.key));
} else if (step === "gather") {
  const now = await gather(dir, net, lines, values.key);
  if (now.isCancelled) console.log("The hub has cancelled the change. The council stays as it is");
  left(now);
  await told(now);
} else if (step === "finish") {
  await finish(dir, net, values.anyway);
  console.log("The new keys sign now. Start the gateway again");
} else throw new Error("Say propose, gather or finish");

function told({ from, latest }: { from?: number; latest: number }) {
  if (!from) return;
  const at = new Date(Date.now() + (from - latest) * 5000).toISOString().slice(0, 16).replace("T", " ");
  console.log(`The hub has announced it. The new keys can take over from ledger ${from}, about ${at} UTC, for six days. Then stop the gateway, run finish, and start it again`);
}
