// Keep sampling the fitted fingers while a cancelled reload settles.
// The action clock can stop early, at a fractional pose. Interpolate only
// the correction over the remaining interval. No clip or event advances.
export function departureClock(enabled: boolean) {
  let release = -1,
    elapsed = 0;
  return (progress: number, dt: number) => {
    if (!enabled) return progress;
    if (progress >= 0) {
      release = progress;
      elapsed = 0;
      return progress;
    }
    if (release < 0) return -1;
    elapsed += dt;
    if (elapsed >= 0.19999999000000002) {
      release = -1;
      return -1;
    }
    return release + (1 - release) * (elapsed / 0.2);
  };
}
