"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createThemeStore } = require("../../src/theme-store.cjs");
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, "../../src/overlay/05-theme-config.js"), "utf8"), context);
const contract = context.zuThemeConfigContract(), root = process.argv[2];
process.on("message", async message => {
  if (message === "apply") {
    const doc = contract.defaults();
    const python = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
    const store = createThemeStore({ root, contract, python });
    process.send(await store.apply({ protocol: 1, expectedRevision: 0, candidate: {
      activeThemeId: "builtin.snowtale", runtime: doc.runtime, packSettings: doc.packSettings } }));
    process.disconnect();
  }
});
