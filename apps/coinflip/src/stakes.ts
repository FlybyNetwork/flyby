import { TOKEN } from "@flyby/sdk";

export const STAKES = [1n, 5n, 10n, 25n].map((xlm) => xlm * TOKEN);
/** As in contract/src/lib.rs. */
export const LOST_MS = 60_000;
