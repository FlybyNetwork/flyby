// Older JavaScript than all the rest, which a Node that is too old can't even read.
if (!process.features.typescript) {
  console.error("Flyby needs Node 22.18, 23.6 or newer, and this is " + process.versions.node + ". Get it from https://nodejs.org and start again.");
  process.exit(1);
}
