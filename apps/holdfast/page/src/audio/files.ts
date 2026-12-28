// The audio files' fetch and decode. Play goes on without a file that will not load.

export const audioBytes = async (url: string): Promise<ArrayBuffer> => {
  const r = await fetch(url);
  if (r.ok) return r.arrayBuffer();
  throw new Error(`${url}: ${r.status}`);
};

/** The recording in `bytes`, `path` its place under public/audio. */
export const decoded = (ctx: BaseAudioContext, bytes: ArrayBuffer, path: string): Promise<AudioBuffer> =>
  ctx.decodeAudioData(bytes).catch((e: unknown) => {
    console.warn(`${path} cannot be read`);
    throw e;
  });
