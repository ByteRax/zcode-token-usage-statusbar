"use strict";
const { createThemeStore } = require("../../src/theme-store.cjs");
const { zuThemeContract } = require("../../src/theme-contract.cjs");
const contract = zuThemeContract();
const root = process.argv[2];
function makeLock() {
  const lock = { schema: 1, themeId: "snowtale", version: "1.0.0", hostApi: 1, catalogSequence: 1,
    catalogDigest: "a".repeat(64),
    packages: [{ id: "pixi", version: "8.23.0", rawSha256: "b".repeat(64), rawBytes: 1024 },
               { id: "snowtale", version: "1.0.0", rawSha256: "c".repeat(64), rawBytes: 2048 }] };
  lock.digest = contract.lockDigest(lock);
  return lock;
}
process.on("message", async message => {
  if (message === "commit") {
    const python = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
    const store = createThemeStore({ root, contract, python });
    process.send(await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock: makeLock() }));
    process.disconnect();
  }
});
