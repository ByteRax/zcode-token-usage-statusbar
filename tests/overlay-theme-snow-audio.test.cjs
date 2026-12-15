"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const sandbox = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-snow-audio.js"), "utf8"), sandbox);

function fixture(suspended) {
  const counts = { created: 0, closed: 0, played: 0, connected: 0 };
  let resume, allowed = true;
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  function node() {
    return { connect() { counts.connected++; }, disconnect() { counts.connected--; }, frequency: param, gain: param,
      start() { counts.played++; }, stop() {} };
  }
  class AudioContext {
    constructor() { counts.created++; this.currentTime = 1; this.state = suspended ? "suspended" : "running"; }
    resume() { return new Promise(resolve => { resume = () => { this.state = "running"; resolve(); }; }); }
    close() { counts.closed++; }
    createOscillator() { return node(); }
    createGain() { return node(); }
  }
  return { counts, bell: sandbox.zuSnowCreateBell({ AudioContext }, () => allowed), resume: () => resume(), revoke: () => { allowed = false; } };
}

test("bell only starts on a trusted gesture, bounds nodes and releases them on mute", async () => {
  const { counts, bell } = fixture(false);
  assert.equal(bell.ring(), false); assert.equal(await bell.enable({ isTrusted: false }), false);
  assert.equal(counts.created, 0);
  assert.equal(await bell.enable({ isTrusted: true }), true);
  for (let index = 0; index < 100; index++) assert.equal(bell.ring(), true);
  assert.equal(counts.connected, 2); assert.equal(counts.created, 1);
  bell.mute(); assert.equal(counts.connected, 0); assert.equal(bell.ring(), false);
  assert.equal(await bell.enable({ isTrusted: true }), true);
  bell.dispose(); bell.dispose(); assert.equal(counts.closed, 2); assert.equal(counts.connected, 0);
  assert.equal(await bell.enable({ isTrusted: true }), false);
});

test("late resume cannot sound after disposal or host revocation", async () => {
  for (const dispose of [true, false]) {
    const sample = fixture(true), pending = sample.bell.enable({ isTrusted: true });
    if (dispose) sample.bell.dispose(); else sample.revoke();
    sample.resume(); assert.equal(await pending, false);
    assert.equal(sample.counts.played, 0); assert.equal(sample.counts.closed, 1);
  }
});
