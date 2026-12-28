// What players are called: as in every app, with the computer players marked.
import { nameOf } from "../../../../names.ts";

/** The computer players' addresses. */
export const machines = new Set<string>();
export const called = (address: string) => `${nameOf(address)}${machines.has(address) ? " (bot)" : ""}`;
