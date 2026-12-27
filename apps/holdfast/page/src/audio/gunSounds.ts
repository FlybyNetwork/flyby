// What each gun sounds like. Paths are under public/audio, without the .m4a.

/** A handling sound: the foley file, when it starts as a fraction of the reload's seconds, and its playback rate. */
type Part = readonly [name: string, at: number, rate?: number];
interface GunSound {
  dry: string;
  /** Every reload: magazine out and in. */
  reload: readonly Part[];
  /** Added when the magazine was empty: the bolt or slide sent home. */
  empty: readonly Part[];
}

/** Takes of each shot; the game never plays the same one twice running. */
export const VARIATIONS = 4;

const MAG_OUT = "pistol_mag_detach",
  MAG_IN = "pistol_mag_insert";
export const GUN_SOUND: Record<string, GunSound> = {
  g17: {
    dry: "pistol_dry_fire",
    reload: [
      [MAG_OUT, 0.14],
      [MAG_IN, 0.61],
    ],
    empty: [["pistol_slide_release", 0.75]],
  },
  warden: {
    dry: "rifle_dry_fire",
    reload: [
      [MAG_OUT, 0.15, 0.9],
      [MAG_IN, 0.55, 0.85],
    ],
    empty: [["ar_bolt_release", 0.85]],
  },
};

export const fireFile = (id: string, take: number) => `guns/${id}/fire-${take}`;
export const foleyFile = (name: string) => `foley/${name}`;

/** Every file a gun asks for. */
export function soundFiles(id: string): string[] {
  const s = GUN_SOUND[id];
  const takes = Array.from({ length: VARIATIONS }, (_, k) => fireFile(id, k));
  const foley = [s.dry, ...[...s.reload, ...s.empty].map((p) => p[0])].map(foleyFile);
  return [...new Set([...takes, ...foley])];
}
