/** How long to wait before the next look at a session: `usual` while it answers. After errors in a row it doubles up to about a second, and isn't
 * the same on all pages, as they lose a session together. */
export const pauseAfter = (errors: number, usual: number) => (errors ? Math.min(1000, usual * 2 ** (errors - 1)) * (0.5 + Math.random()) : usual);
