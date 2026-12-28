/** A gun switch in both views, first person first: a third-person fit that throws leaves the right gun in the hands,
 *  is reported (a page error by default) and is tried once more at the next `retry`, which says whether it ran. */
export function gunSwitch(
  report: (e: unknown) => void = (e) =>
    queueMicrotask(() => {
      throw e;
    }),
) {
  let again: (() => void) | null = null;
  return {
    equip(first: () => void, third: () => void): void {
      again = null;
      first();
      try {
        third();
      } catch (e) {
        report(e);
        again = third;
      }
    },
    retry(): boolean {
      const third = again;
      again = null;
      if (!third) return false;
      try {
        third();
      } catch (e) {
        report(e);
      }
      return true;
    },
  };
}
