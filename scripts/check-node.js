// Fails early with a clear message when Node.js is too old for node:sqlite and Stellar SDK 17.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`\nVyber Explorer needs Node.js 22.13 or later. You have ${process.version}.`);
  console.error("Install it with nvm:  nvm install 22 && nvm use 22");
  console.error("Or download it from https://nodejs.org\n");
  process.exit(1);
}
