/** Sections that have moved to another page. Older copies of our apps and docs still link to the old address, where a line leads on for readers without scripts. */
export const MOVED: Record<string, Record<string, string>> = {
  "/security/": Object.fromEntries(["unfinished", "keys", "pause", "one-key", "passkeys", "check"].map((id) => [id, "/security/limits/"])),
  "/use/": { worked: "/use/exchange/", "how-often": "/use/exchange/", ordinary: "/use/exchange/" },
};
