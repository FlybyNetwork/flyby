// What a player may be called. The gateway decides by these rules.

import { profaneWords } from "@2toad/profanity";
import { cuss as english } from "cuss";
import { cuss as spanish } from "cuss/es";
import { cuss as french } from "cuss/fr";
import { cuss as italian } from "cuss/it";
import { cuss as portuguese } from "cuss/pt";
import { englishDataset, englishRecommendedTransformers, RegExpMatcher } from "obscenity";

const SCRIPTS = ["Latin", "Greek", "Cyrillic", "Armenian", "Hebrew", "Arabic", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Thai", "Lao", "Myanmar", "Khmer", "Georgian", "Ethiopic", "Hangul"];
const oneOf = (scripts: string) => new RegExp(`^(?:[0-9 ._-]|(?=[\\p{L}\\p{M}])${scripts})+$`, "u");
/** Japanese is written with three at once, and Chinese with one of them. */
const SAME = [...SCRIPTS.map((script) => oneOf(`\\p{scx=${script}}`)), oneOf("[\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}]")];
/** Phonetic letters and the like, most of which look like others, and what cannot be seen. */
const ODD = /(?=\p{Script=Latin})[^A-Za-z\u00c0-\u024f\u0259\u1e00-\u1eff]|\p{Default_Ignorable_Code_Point}/u;
/** Nothing is left of these on letters that have a form with the accent. Elsewhere two are common, as in Thai. */
const STACKED = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]\p{M}|\p{M}{3}/u;

/** As it is kept and shown. */
export const tidy = (name: string) => name.normalize("NFKC").replace(/\s+/g, " ").trim();

const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f\u0640\u064b-\u065f]/g, "").normalize("NFC");
const LETTERS: Record<string, string> = {
  0: "o", 3: "e", 4: "a", 5: "s", 7: "t", 8: "b", 9: "g",
  а: "a", в: "b", е: "e", к: "k", м: "m", н: "h", о: "o", р: "p", с: "c", т: "t", у: "y", х: "x", і: "i", ѕ: "s", ј: "j",
  α: "a", ε: "e", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x", ə: "e",
};
/** Digits and foreign letters as the Latin ones that they look like. */
const latin = (text: string, one: string) => text.replace(/[^a-z]/g, (c) => (c === "1" ? one : LETTERS[c] ?? c));
const once = (word: string) => word.replace(/(.)\1+/gu, "$1");
/** Digits before and after a word are a number more often than letters. */
const bare = (word: string) => word.replace(/^\d+|\d+$/g, "");
/** The ways that people may read it. */
const readings = (text: string) =>
  new Set([text, bare(text), latin(text, "i"), latin(text, "l")].flatMap((one) => [one, one.replace(/(.)\1{2,}/gu, "$1$1"), once(one)]));

const isRude = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
/** Names that people have and everyday words that the lists take for something else. */
const FINE = new Set(`
  airlangga alla analiese analise anallese anallise anda annalee annalena annaliese annalise anusic anuska anusuya arreola as
  ashore assessor assorted assya bander barabas barabbas bat bendick bette bich biddick blackman bogan bonne bonner bonnie
  booboo boonie boot boots bouton bride bungalow burne burra caturangga chacon chiara chopper claire claudia claudianus
  cockpit coco coke cola collie colon compasses con concha conn cook cox cozza crosse cuckoo cull cumhur cumin cumine cumings
  cummine cumming cummings cummins cushions dickerson dickey dickie dickinson dickman dickson dix dong draper eero fagan
  fagen fagin favianus fifi figone filiberto fionn flat flute fok fosdick fuksa gable gassman gay gaylord genni georgy
  glassman god good goode gora goy groos gross gyorgy hannus hanus hanusova hildick hoare huhn ike ikey indonesia indonesian
  jesus kanal kikelia kikelomo kiker ky later liebich lindon lola loser lust lustig lynch madonna mane margie marica matos
  maximilianus melon metzger micco mick mist molasses mona montenegro mood moule munt negrete nema nigerian noonan omar
  outrigger oxymoron paddy pate peck peniston penistone penni pfister picco pico pimpernel pine pipe pippa plume pollack
  pollock poornima popa popper porche pussycat pussywillow raab rab raccoons raja randy rangga rapper regina riffle rola
  sadick sanalda sanusi seersucker seppo shank shiitake silvanus skyscraper slaughter sloppy sorce splitter stagg stephanus
  stringer sunglasses swallowtail sylvanus tang tanushree tanushri tater tega tinkerbell tita tonga trio twinkler twinkletoes
  twinkling urbanus vandyke vodicka wang watt welcher whit whoop wilie willie willy yank yankee youp
`.trim().split(/\s+/));
const worst = (list: Record<string, number>, least = 2) => Object.keys(list).filter((word) => list[word]! >= least);
/** The first list says how sure it is of a word. The second is a poor translation where the first has the language. */
const LISTED = [
  ...worst(english, 1), ...[spanish, french, italian, portuguese].flatMap((list) => worst(list)),
  ...["ar", "de", "hi", "ja", "ko", "ru", "zh"].flatMap((language) => profaneWords.get(language) ?? []),
].map((word) => plain(word).replace(/[^\p{L}\p{M}\p{N}]/gu, "")).filter((word) => word.length > (/[a-z]/.test(word) ? 2 : 1));
const RUDE = new Set([...LISTED, ...LISTED.map(once).filter((word) => word.length > 4)]);
/** Bad also as a part of a word: those in scripts where no space tells one word from the next, and long ones. */
const UNSPACED = LISTED.filter((word) => /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]+$/u.test(word));
const LONG = `(?:${worst(english).filter((word) => /^[a-z]{5,}$/.test(word)).join("|")})`;
/** With one or two letters left over beside it, it's there by chance: Tester, Glasses, Twinkle, California. But "my" and an x are put there,
 * and an s after it is only its plural. */
const [BEFORE, AFTER] = ["(?:^(?:x+|my|mr|ms|im|ur|da|yo|ya|el|ez|no|so)?|[^a-z]|[a-z]{3})", "(?:(?:(?<!s)s)?(?:x+|xo|yo)?(?:$|[^a-z])|[a-z]{3})"];
const INSIDE = new RegExp([...UNSPACED, BEFORE + LONG + AFTER].join("|"));
/** With a digit for its last letter. */
const LAST = new RegExp(`${BEFORE}${LONG}$`);

/** Many letters look like an l, a capital i above all. */
const lined = (text: string) => text.replace(/[i1ıł|]/g, "l");
/** Ours, wallets', and what pages call somebody by. Outgrow's old address, engulf, is still ours. */
const OURS = ["flyby", "tapline", "holdfast", "outgrow", "engulf", "stellar", "admin", "moderator", "official", "support", "freighter", "lobstr", "xbull"].map(lined);
const TAKEN = new Set(["bot", "bots", "computer", "computers", "marketmaker", "mod", "staff", "albedo", "you", "nobody"].map(lined));
const isTaken = (word: string) => TAKEN.has(word) || OURS.some((ours) => word.startsWith(ours) || word.endsWith(ours));

/** Of two letters, a digit can make another word. */
const isFine = (word: string) => FINE.has(word) || (bare(word).length > 2 && FINE.has(bare(word)));
const wordsOf = (name: string) => plain(name).split(/[ ._-]+/).filter((word) => word && !isFine(word));
const isAny = (texts: string[], isBad: (text: string) => boolean) => texts.some((text) => [...readings(text)].some(isBad));
/** Whether a name passes for one of ours. Quick enough for thousands at a start. */
export function isOfOurs(name: string) {
  const words = wordsOf(name);
  return isAny([...words, words.join("")], (word) => isTaken(lined(word)));
}

/** Why nobody may be called that, in a sentence for them. Of a `tidy` name. */
export function whyNotName(name: string) {
  const size = [...name].length;
  if (size < 2 || size > 16) return "A name has 2 to 16 characters.";
  if (!/\p{L}/u.test(name)) return "A name has at least one letter.";
  if (ODD.test(name) || STACKED.test(name) || !/^[\p{L}\p{M}0-9 ._-]+$/u.test(name)) return "Use only letters, digits, spaces, dots, dashes and underscores.";
  if (!SAME.some((script) => script.test(name))) return "Use the letters of one alphabet.";
  const words = wordsOf(name);
  const joined = words.join("");
  // Spelled out, as in "a b c". Longer words side by side make too many others by chance.
  const parts = words.some((word) => word.length < 3) ? [...words, joined] : words;
  if (isOfOurs(name) || isAny([...words, joined], (word) => RUDE.has(word))
    || isAny(parts.map(bare), (word) => INSIDE.test(word)) || isAny(parts, (word) => LAST.test(word))
    || isAny([words.join(" "), ...parts], (text) => isRude.hasMatch(text))) return "That name isn't possible here. Pick another one.";
}

/** Names that share one of these look alike: with double letters as one, or as they are. Not both at once, or Bill and Bi would be the same. */
export function likenesses(name: string) {
  const text = latin(plain(tidy(name)).replace(/[ ._-]/g, ""), "l");
  return [lined(once(text)), `=${lined(text)}`];
}
