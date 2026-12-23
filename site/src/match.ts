export interface Part {
  to: string;
  page: string;
  part: string;
  text: string;
}

/** The parts that hold every word asked for: those named so first, then those that say it most. */
export function search(parts: Part[], asked: string) {
  const words = asked.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return parts
    .flatMap((part) => {
      const [title, text] = [`${part.part || part.page}`.toLowerCase(), part.text.toLowerCase()];
      if (!words.every((w) => text.includes(w) || title.includes(w))) return [];
      const named = words.filter((w) => title.includes(w)).length + (title === words.join(" ") ? 5 : 0);
      const said = words.reduce((sum, w) => sum + Math.min(5, text.split(w).length - 1), 0);
      const at = Math.max(0, text.indexOf(words[0]!));
      const size = text.startsWith(words[0]!, at) ? words[0]!.length : 0;
      const from = part.text.lastIndexOf(" ", Math.max(0, at - 40)) + 1;
      const around: [string, string, string] = [
        (from ? "… " : "") + part.text.slice(from, at),
        part.text.slice(at, at + size),
        part.text.slice(at + size, at + size + 110).replace(/ \S*$/, " …"),
      ];
      return [{ ...part, around, score: named * 10 + said }];
    })
    .sort((a, b) => b.score - a.score);
}
