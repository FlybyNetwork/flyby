import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { nameMessage, playerOf } from "@flyby/sdk";
import { likenesses, tidy, whyNotName } from "../src/name-rules.ts";
import { profaneWords } from "@2toad/profanity";
import { StrKey } from "@stellar/stellar-sdk";
import { createPubkeyAccount, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { cuss } from "cuss";
import { defaultName, FIRST, LAST } from "../../apps/default-name.ts";
import { NotNamed, startNames } from "../src/names.ts";

const why = (name: string) => whyNotName(tidy(name));
const passes = (names: string[]) => assert.deepEqual(names.filter(why), []);
/** Only how many, as a list of these is nothing to print. */
const mostRefused = (names: string[], least: number) => {
  const refused = names.filter(why).length;
  assert(refused >= least * names.length, `${refused} of ${names.length}`);
};

test("names that people have pass, also those that hide a bad word", () => {
  passes(["Scunthorpe", "Cassandra", "Dickens", "Essex", "Hancock", "Cockburn", "Penistone", "Shiitake", "Badminton", "Talbot", "Nigel", "Dickinson", "Bích Ngọc", "Mass Effect", "Pen Island"]);
  passes("Yamashita Takeshita Morishita Kinoshita Matsushita Cocker Babcock Hitchcock Alcock Woodcock Peniston Dickson Cummings Vandyke Heraclitus Georgy Harmon Brandy Randy Margie Mickey Spike Morgan Allan Nazir Nazim Ashkenazi Marsel Willie Jesus".split(" "));
  passes(["Ash88", "xX_Ash_Xx", "J.R.R. Tolkien", "Jean-Luc", "Zoë", "Łukasz", "Søren", "Иван", "Ελένη", "محمد", "שרה", "प्रिया", "विष्णु", "สมชาย", "김민준", "さくら", "田中 太郎", "李小龙", "Ayşə"]);
});

test("everyday words pass, also those that hide a bad word, and with a number", () => {
  const words = `Tester Tested Testing Contester Protest Greatest Classes Classmate Glasses Sunglasses Compass Compasses Molasses Assess Assessor Assassin Passenger Bassist Trespasser
    Embassy Hourglass Grasshopper Potassium Twinkle Twinkling Twinkler Twinkletoes Trigger Triggered Outrigger Digger Tigger Swagger Stagger Snigger Tinkerbell Stinker Thinker
    Swanky Spanky Yankee Skyscraper Scraper Scrapper Scrappy Trapper Wrapper Rapper Snapper Grapes Grapevine Drapery Therapist Parapet Sandman Closer Loser Chooser Flosser Glosser
    Cushion Cushions Pincushion California Californian Indonesia Indonesian Nigeria Nigerian Montenegro Bungalow Treatment Trimming Brimming Prickly Squawk Author Authority Chorister
    Aphorism Epoch Epochal Hypochondriac Marmoset Panther Panting Peanut Coconut Butter Butterfly Button Boot Boots Boost Booboo Bamboo Taboo Titan Titanic Title Constitution Petition
    Analyst Analog Canal Arsenal Arsenic Parsec Sparse Coarse Cumin Cumulus Cucumber Document Succumb Suckling Seersucker Honeysuckle Shell Othello Amsterdam Pussycat Pussywillow Octopus
    Whitehead Corkscrew Unscrewed Pencil Peninsula Ashore Shore Chore Popcorn Unicorn Hornet Sextant Bisexual Organic Gorgon Spice Spicy Spiker Pickle Sauerkraut Klondike Chinchilla
    Raccoon Raccoons Cocoon Tycoon Spooky Crackers Firecracker Nutcracker Shrimp Pimpernel Pimple Shaggy Ambush Debugger Ladybug Soda Episode Scrap Saltwater Cliff Saturday Sturdy Absurd
    Doorknob Flamingo Tartan Starter Mustard Custard Whoop Hooper Snooper Farther Farthing Oxymoron Dumbledore Cupid Vampire Raptor Rapunzel Skillet Shift Shirt Friendship Lightwater
    Peacock Cocktail Cockpit Cockatoo Cockerel Shuttlecock Weathercock Classic Classy Grass Bass Mass Massive Passion Password Asset Assist Associate Ambassador Brass Cutlass Carcass
    Jurassic Picasso Bigger Dagger Vigor Banker Danker Hanky Blinker Drinker Sinker Linker Rapid Paper Scrape Batman Boatman Winner Closet India Swimming Epic Pants Walnut Donut
    Chestnut Buttercup Butler Rebuttal Tribute Halibut Booster Bamboozle Caboose Titanium Institute Substitute Competition Partition Stitch Altitude Attitude Latitude Quantity Analogue
    Banal Finale Parse Marseille Hearse Rehearsal Circumvent Accumulate Vacuum Magnum Cumbria Cumberland Cumberbatch Encumber Capsicum Succulent Shellfish Michelle Hellenic Damian
    Rotterdam Fuchsia Fudge Duck Bucket Truck Lucky Tucker Rucksack Homer Homestead Homebrew Campus Scrooge Penicillin Opening Spencer Matterhorn Acorn Thorn Sextet Organza Spike
    Nitpick Machine Kitchen Chimp Limpet Bush Buggy Humbug Sodium Twitter Bellevue Mingle Tartar Leopard Trooper Speed Boron Dumbbell Grape Killjoy Shiver Shipmate
    Assorted Chopper Cola Cuckoo Flat Flute Later Melon Mist Mood Pico Pipe Sloppy Splitter Swallowtail Tater Tonga Trio`.split(/\s+/);
  assert(words.length > 200);
  passes([...words, "Sushi"]);
  passes(words.flatMap((word) => [`${word} 7`, `${word}7`, `${word}99`]).filter((word) => word.length <= 16));
});

test("every default name passes, and is the same however the address is written", () => {
  const names = new Set<string>();
  for (let first = 0; first < 16; first++) for (let last = 0; last < 16; last++) for (let number = 0; number < 99; number++) {
    const bytes = new Uint8Array(32).fill(7).with(0, first).with(1, last).with(2, number);
    const name = defaultName(toBase58(bytes));
    assert.match(name, new RegExp(`^${FIRST[first]} ${LAST[last]} \\d+$`));
    names.add(name);
    if (number % 11 === 0) for (const same of [StrKey.encodeContract(bytes), StrKey.encodeEd25519PublicKey(bytes)]) assert.equal(defaultName(same), name);
  }
  passes([...names]);
  // All of 25,344 but those with 55, and Mesh 17: those players have the next number.
  assert.equal(names.size, 16 * 16 * 98 - 16);
});

test("bad words are refused, also in disguise", () => {
  const words = Object.keys(cuss).filter((word) => cuss[word] === 2 && /^[a-z]{4,8}$/.test(word));
  assert(words.length > 500);
  const looks: Record<string, string> = { a: "4", e: "3", i: "1", o: "0", s: "5", t: "7" };
  mostRefused(words, 0.98);
  mostRefused(words.map((word) => word.toUpperCase()), 0.98);
  mostRefused(words.map((word) => word.replace(/[aeiost]/g, (c) => looks[c]!)), 0.98);
  mostRefused(words.map((word) => [...word].join(".")).filter((word) => word.length <= 16), 0.98);
  mostRefused(words.map((word) => [...word].join(" ")).filter((word) => word.length <= 16), 0.98);
  mostRefused(words.map((word) => word[0] + word[1]!.repeat(4) + word.slice(2)), 0.97);
  mostRefused(words.map((word) => word.replace(/[aeiou]/g, "$&\u0301")), 0.98);
  mostRefused(words.map((word) => `Ash ${word}`), 0.98);
  for (const number of ["7", "42", "2026"]) mostRefused(words.map((word) => word + number), 0.98);
  // Joined to another word, long ones only: short ones are in too many good words.
  const long = words.filter((word) => word.length > 4);
  for (const [before, after] of [["super", ""], ["my", ""], ["", "head"], ["", "4u"], ["xx", "xx"], ["xX_", "_Xx"], ["Ash", "2026"], ["", "s"]]) mostRefused(long.map((word) => before + word + after), 0.98);
  mostRefused(long.map((word) => `big${word.replace(/[aeiost]/g, (c) => looks[c]!)}`), 0.98);
  assert(why("as5"));
  for (const language of ["ar", "de", "hi", "ja", "ko", "ru", "zh"]) {
    mostRefused(profaneWords.get(language)!.filter((word) => [...tidy(word)].length > 1 && [...tidy(word)].length <= 16), 0.95);
  }
});

test("nobody can claim to be us, a wallet or a bot", () => {
  const claims = ["Flyby", "FIyby", "TapIine", "SteIIar", "OfficiaI", "Offıcial", "Fłyby", "FLYBY team", "fly by", "F1yby", "Tap-line", "Admin", "4dm1n", "administrator", "0fficial Ash", "Support", "Stellar Dev", "ste11ar", "Freighter", "LOBSTR", "Bot", "b0t 7", "The Computer", "You"];
  assert.deepEqual(claims.filter((name) => !why(name)), []);
});

test("only letters of one alphabet that can be seen, and not too many", () => {
  const odd = ["", "A", "a".repeat(17), "12345", "..", "A\u200bsh", "\u202eAsh", "Ash\u2066", "\u0410sh", "P\u0430ul", "Z\u0351\u0352a", "ก\u0e49\u0e49\u0e49", "<b>x</b>", "\u3164\u3164", "\u0283am", "🙂🙂", "Ash\u0338"];
  assert.deepEqual(odd.filter((name) => !why(name)), []);
  assert.equal(tidy("  Ａsh \t\n B "), "Ash B");
});

const dir = mkdtempSync(join(tmpdir(), "flyby-names-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const errors: unknown[] = [];
const fine = () => undefined;
function player() {
  const signer = Ed25519Signer.fromSeed(randomBytes(32));
  const key = signer.publicKey.ed25519;
  const sign = async (name: string, at = Date.now()) =>
    ({ key: toBase58(key), name, at, signature: toBase58((await signer.sign(nameMessage(name, at)) as { ed25519: Uint8Array }).ed25519) });
  return { account: playerOf(key), sign, address: toBase58(createPubkeyAccount({ signer, nonce: 0n }).address) };
}
const refusedWith = (code: number) => (e: unknown) => e instanceof NotNamed && e.code === code;

test("a name counts for the account of the key that signed it, and for no other", async () => {
  const names = startNames(join(dir, "signed.json"), (e) => errors.push(e));
  const [ash, other] = [player(), player()];
  assert.equal(ash.account, ash.address);
  assert.equal(await names.set(await ash.sign(" Ash  B "), fine), "Ash B");
  assert.deepEqual(names.of([other.account, ash.account, "nonsense"]), { [ash.account]: "Ash B" });
  const signed = await ash.sign("Bo", Date.now() + 10);
  await assert.rejects(names.set({ ...signed, name: "Cy" }, fine), refusedWith(403));
  await assert.rejects(names.set({ ...signed, at: signed.at + 1 }, fine), refusedWith(403));
  await assert.rejects(names.set({ ...signed, key: (await other.sign("Bo")).key }, fine), refusedWith(403));
  for (const wrong of [{}, { ...signed, at: "1" }, { ...signed, key: "0OIl" }, { ...signed, name: "x".repeat(101) }]) await assert.rejects(names.set(wrong, fine), refusedWith(400));
  await assert.rejects(names.set(await ash.sign("Admin", Date.now() + 10), fine), refusedWith(422));
  assert.equal(names.of([ash.account])[ash.account], "Ash B");
});

test("an older signed name does not come back, nor one from another time", async () => {
  const names = startNames(join(dir, "replay.json"), (e) => errors.push(e));
  const ash = player(), at = Date.now();
  const first = await ash.sign("First", at);
  await names.set(first, fine);
  await names.set(await ash.sign("Second", at + 1), fine);
  await assert.rejects(names.set(first, fine), refusedWith(409));
  // The same once it was taken away.
  const none = await ash.sign("", at + 2);
  await names.set(none, fine);
  assert.deepEqual(names.of([ash.account]), {});
  await assert.rejects(names.set(await ash.sign("Second", at + 1), fine), refusedWith(409));
  for (const off of [-400_000, 400_000]) await assert.rejects(names.set(await player().sign("Bo", at + off), fine), refusedWith(409));
});

test("a name kept from before that the rules take for ours now is gone at the start", async () => {
  const file = join(dir, "older.json");
  writeFileSync(file, JSON.stringify([["a", { name: "FIyby", at: 1 }], ["b", { name: "Ash", at: 1 }]]));
  const names = startNames(file, (e) => errors.push(e));
  assert.deepEqual(names.of(["a", "b"]), { b: "Ash" });
  await names.stop();
  assert.deepEqual(startNames(file, (e) => errors.push(e)).of(["a", "b"]), { b: "Ash" });
});

test("whoever changes theirs too often waits, and the same name again costs nothing", async () => {
  const names = startNames(join(dir, "often.json"), (e) => errors.push(e));
  const ash = player(), at = Date.now();
  let left = 1;
  const tooMany = () => (left-- > 0 ? undefined : "Wait");
  await names.set(await ash.sign("Ash", at), tooMany);
  await names.set(await ash.sign("Ash", at + 1), tooMany);
  await assert.rejects(names.set(await ash.sign("Bo", at + 2), tooMany), refusedWith(429));
  assert.equal(names.of([ash.account])[ash.account], "Ash");
});

test("a name signed while the clock ran ahead can be changed once that is set right", async (t) => {
  const names = startNames(join(dir, "ahead.json"), (e) => errors.push(e));
  const ash = player(), now = Date.now.bind(Date), hour = 3_600_000;
  const clock = t.mock.method(Date, "now", () => now() + hour);
  await names.set(await ash.sign("Ash", now() + hour), fine);
  clock.mock.restore();
  assert.equal(await names.set(await ash.sign("Bo", now()), fine), "Bo");
  await names.stop();
});

test("names are there after a restart, and a taken one stays away", async () => {
  const file = join(dir, "kept.json");
  const names = startNames(file, (e) => errors.push(e));
  const [ash, bo, cy] = [player(), player(), player()], at = Date.now();
  await Promise.all([names.set(await ash.sign("Ash", at), fine), names.set(await bo.sign("Bo", at), fine), names.set(await cy.sign("C.Y.", at), fine)]);
  // Answered only once it is on the disk, so nothing has to be stopped first.
  const again = startNames(file, (e) => errors.push(e));
  assert.deepEqual(again.of([ash.account, bo.account, cy.account]), { [ash.account]: "Ash", [bo.account]: "Bo", [cy.account]: "C.Y." });

  again.ban([ash.account, "cy"]);
  assert.deepEqual(again.of([ash.account, bo.account, cy.account]), { [bo.account]: "Bo" });
  await assert.rejects(again.set(await ash.sign("Ann", at + 1), fine), refusedWith(422));
  await assert.rejects(again.set(await cy.sign("Cy", at + 1), fine), refusedWith(422));
  assert.equal(await again.set(await cy.sign("Cleo", at + 1), fine), "Cleo");
  await again.stop();
  const third = startNames(file, (e) => errors.push(e));
  assert.deepEqual(third.of([ash.account, cy.account]), { [cy.account]: "Cleo" });
  // Only that name goes, and not a shorter one.
  await third.set(await bo.sign("Bi", at + 1), fine);
  third.ban(["Bill"]);
  assert.deepEqual(third.of([bo.account]), { [bo.account]: "Bi" });
  await assert.rejects(third.set(await cy.sign("BiII", at + 2), fine), refusedWith(422));
  // Once off the list, the key may have a name again.
  third.ban([]);
  await third.set(await ash.sign("Ann", at + 1), fine);
});

test("only so many are kept: the one chosen longest ago goes first", async () => {
  const file = join(dir, "many.json");
  writeFileSync(file, JSON.stringify(Array.from({ length: 20_000 }, (_, i) => [`old${i}`, { name: `Old ${i}`, at: i }])));
  const names = startNames(file, (e) => errors.push(e));
  const ash = player();
  await names.set(await ash.sign("Ash"), fine);
  assert.deepEqual(names.of(["old0", "old1", ash.account]), { old1: "Old 1", [ash.account]: "Ash" });
  assert.equal(JSON.parse(readFileSync(file, "utf8")).length, 20_000);
  assert(likenesses("4.S h").some((one) => likenesses("ash").includes(one)));
  assert(likenesses("BiIIy").some((one) => likenesses("Bi11y").includes(one)));
  assert.deepEqual(errors, []);
});
