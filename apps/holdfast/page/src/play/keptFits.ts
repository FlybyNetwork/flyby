/** Prepared fits kept once loaded, read back at once by `ready`: a promise's callback, even a settled one's, runs only
 *  after the frame, which would draw the outgoing gun's view one frame with the new gun's draw. */
export function keptFits<F>(prepare: (id: string, keys: readonly string[]) => Promise<{ fit: F }>) {
  const kept = new Map<string, F>(),
    key = (id: string, keys: readonly string[]) => `${id}|${keys.join("+")}`;
  return {
    prepare: (id: string, keys: readonly string[]) =>
      prepare(id, keys).then((r) => {
        kept.set(key(id, keys), r.fit);
        return r;
      }),
    /** Hands `use` the fit: in this call when it is kept, so the frame asking draws it, else once loaded. */
    use(id: string, keys: readonly string[], use: (f: F) => void, failed: (e: unknown) => void) {
      const fit = kept.get(key(id, keys));
      if (fit !== undefined) use(fit);
      else
        void this.prepare(id, keys)
          .then((r) => use(r.fit))
          .catch(failed);
    },
    ready: (id: string, keys: readonly string[]): F | undefined => kept.get(key(id, keys)),
  };
}

/** The gun of another whose eyes the first-person view shows (the death cam's killer): `held` only once its
 *  own fit is in hand, so until then no gun is drawn, never the one before it. The newest ask wins. */
export function watchedGun<F>(fits: Pick<ReturnType<typeof keptFits<F>>, "use">) {
  let held = false,
    ask = 0;
  return {
    held: () => held,
    hold(id: string, keys: readonly string[], put: (f: F) => void, failed: (e: unknown) => void) {
      const mine = ++ask,
        fail = (e: unknown) => {
          if (mine === ask) failed(e);
        };
      held = false;
      fits.use(
        id,
        keys,
        (f) => {
          if (mine === ask)
            try {
              put(f);
              held = true;
            } catch (e) {
              fail(e);
            }
        },
        fail,
      );
    },
    drop() {
      ask++;
      held = false;
    },
  };
}
