// How fast a session makes blocks, counted from the height it reports: node evidence/pace.mjs <session> [minutes]
import { cpus, loadavg, release, totalmem, type } from "node:os";

const [session = "https://session.flyby.network", minutes = "10"] = process.argv.slice(2);
/** An open page asks this often. After five seconds without a look or a call the session slows down. */
const EVERY_S = 2;
const seconds = () => performance.now() / 1000;

async function look() {
  const asked = seconds();
  const answer = await fetch(`${session}/status?shown`, { signal: AbortSignal.timeout(8000) });
  if (!answer.ok) throw new Error(`The session answers ${answer.status}`);
  const { block } = await answer.json();
  return { at: (asked + seconds()) / 2, block };
}

const pace = (a, b) => (b.block - a.block) / (b.at - a.at);
for (let i = 0; i < 5; i++) {
  await look();
  await new Promise((done) => setTimeout(done, EVERY_S * 1000));
}
/** Only a session on this computer has its pace from it. */
const isHere = ["127.0.0.1", "localhost"].includes(new URL(session).hostname);
const load = () => loadavg()[0].toFixed(1);
const before = load();
const looks = [await look()];
const from = new Date();
while (looks.at(-1).at - looks[0].at < minutes * 60) {
  await new Promise((done) => setTimeout(done, EVERY_S * 1000));
  looks.push(await look());
}
/** Over ten seconds each, as the time of one look is known only to some milliseconds. */
const tens = looks.filter((_, i) => i % 5 === 0);
const paces = tens.slice(1).map((l, i) => pace(tens[i], l)).sort((a, b) => a - b);
const all = pace(looks[0], looks.at(-1));
console.log(`${from.toISOString().slice(0, 19)}Z to ${new Date().toISOString().slice(0, 19)}Z, blocks ${looks[0].block} to ${looks.at(-1).block}`);
console.log(`${all.toFixed(1)} blocks a second, one every ${(1000 / all).toFixed(1)} ms`);
console.log(`Of ${paces.length} stretches of ten seconds: slowest ${paces[0].toFixed(1)} a second, middle ${paces[Math.floor(paces.length / 2)].toFixed(1)}, fastest ${paces.at(-1).toFixed(1)}`);
if (isHere) console.log(`${cpus()[0].model.trim()}, ${cpus().length} threads, ${Math.round(totalmem() / 2 ** 30)} GB of memory, ${type()} ${release()}, Node ${process.version}. Load ${before} before and ${load()} after, with the session's own`);
