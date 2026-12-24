import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const ENGINE = new URL("../../contracts/engine/", import.meta.url);

/** A contract built for the engine. */
export function engineCode(name: string) {
  return readFileSync(new URL(`${name}.rv32a`, ENGINE));
}

/** What the contracts that every session deploys are made of. */
export function sessionCode() {
  const sum = createHash("sha256");
  for (const name of ["port", "token", "feed", "tasks", "random", "keys"]) sum.update(engineCode(`flyby_${name}`));
  return sum.digest("hex");
}
