// Unpacks the packs off the page's thread (packs.ts unpackIn): a pack's lane rebuild is one loop over megabytes.
import { decodePack, type Pack } from "./packs.ts";

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<{ n: number; bytes: Uint8Array; pack: Pack }>) => void) | null;
  postMessage(m: unknown, transfer?: Transferable[]): void;
};
scope.onmessage = async ({ data: { n, bytes, pack } }) => {
  try {
    const entries = [...(await decodePack(bytes, pack))];
    // Every entry is a view of one buffer: handed over, not copied.
    scope.postMessage({ n, entries }, [entries[0][1].buffer as ArrayBuffer]);
  } catch (e) {
    scope.postMessage({ n, error: e instanceof Error ? e.message : String(e) });
  }
};
// Up: the page sends packs only now, so one that fails to start can still unpack them itself (packs.ts unpackIn).
scope.postMessage({ up: true });
