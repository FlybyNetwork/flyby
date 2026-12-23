import { tapline } from "./tapline.ts";

/** A tap or its result; any other event is null. */
export function decodeTap(event: { topics: Uint8Array[]; data: Uint8Array }) {
  const { TapEvent, SettleEvent } = tapline.v0_1;
  return TapEvent.decode(event) ?? SettleEvent.decode(event);
}
