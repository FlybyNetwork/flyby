import { playerKeys } from "../../account.ts";

/** Kept in the browser, with the account of whoever signed in: it can do nothing but play. */
export const key = () => Uint8Array.from(JSON.parse(playerKeys("holdfast-test-key", () => JSON.stringify([...crypto.getRandomValues(new Uint8Array(32))]))));
