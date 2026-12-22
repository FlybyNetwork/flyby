import { readFileSync } from "node:fs";

const ENGINE = new URL("../../contracts/engine/", import.meta.url);

/** A contract built for the engine. */
export function engineCode(name: string) {
  return readFileSync(new URL(`${name}.rv32a`, ENGINE));
}
