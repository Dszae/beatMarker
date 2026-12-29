// Runs panel.js in a Node VM with stand-ins for the page, the audio decoder and
// After Effects. Run with: npm test
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PANEL = fs.readFileSync(path.join(__dirname, "..", "panel.js"), "utf8");
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

function openPanel({ detect, host = {} } = {}) {
  const elements = {};
  const element = (selector) => elements[selector] ??= {
    value: "", disabled: false, checked: true, files: [], textContent: "", placeholder: "", listeners: {},
    addEventListener(type, listener) { this.listeners[type] = listener; },
    click() { return this.listeners.click(); },
    getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }),
  };
  element("#analyze").disabled = element("#write").disabled = true;
  element("#bpm").value = "";
  element("#offset").value = "0";
  const decoders = [];
  const scripts = [];
  class AudioContext {
    constructor() { this.closed = false; decoders.push(this); }
    async decodeAudioData(data) { if (data === "broken") throw new Error("Unable to decode audio data"); return { duration: 10, getChannelData: () => new Float32Array(10) }; }
    async close() { this.closed = true; }
  }
  const window = { __adobe_cep__: { evalScript(script, done) {
    scripts.push(script);
    const name = script.slice(0, script.indexOf("("));
    done(host[name] ?? JSON.stringify({ ok: true, compName: "Comp", count: 1, target: "Comp" }));
  } } };
  vm.runInNewContext(PANEL, { document: { querySelector: element }, window, AudioContext, detectBeats: detect, setTimeout, JSON, Math, Number, Promise, Error });
  const load = async (name, data = "audio") => {
    element("#audio-file").files = [{ name, arrayBuffer: async () => data }];
    element("#audio-file").listeners.change();
    await settle();
  };
  const analyze = async () => { await element("#analyze").click(); };
  return { element, decoders, scripts, load, analyze };
}

const twoBeats = () => ({ bpm: 127.96, beats: [{ time: 0.1 }, { time: 0.6 }], onsetPeaks: [0.1, 0.6] });

test("loading another file discards the previous file's beats", async () => {
  const panel = openPanel({ detect: twoBeats });
  await panel.load("first.wav");
  await panel.analyze();
  assert.strictEqual(panel.element("#write").disabled, false);
  await panel.load("second.wav");
  assert.strictEqual(panel.element("#write").disabled, true);
  assert.strictEqual(panel.element("#analyze").disabled, false);
});

test("a file that can't be decoded still closes its audio context", async () => {
  const panel = openPanel();
  await panel.load("broken.wav", "broken");
  assert.strictEqual(panel.element("#status").textContent, "Unable to decode audio data");
  assert.strictEqual(panel.decoders[0].closed, true);
});

test("the detected tempo doesn't become an override for the next analysis", async () => {
  const overrides = [];
  const panel = openPanel({ detect: (buffer, bpm) => { overrides.push(bpm); return twoBeats(); } });
  await panel.load("song.wav");
  await panel.analyze();
  await panel.analyze();
  assert.deepStrictEqual(overrides, [0, 0]);
  assert.strictEqual(panel.element("#bpm").placeholder, "Auto (128.0)");
});

test("a negative offset drops the beats it moves before the start", async () => {
  const panel = openPanel({ detect: () => ({ bpm: 120, beats: [{ time: 0.25 }, { time: 0.75 }], onsetPeaks: [0.25, 0.75] }) });
  await panel.load("song.wav");
  await panel.analyze();
  panel.element("#offset").value = "-500";
  await panel.element("#write").click();
  const script = panel.scripts.find((text) => text.startsWith("writeBeatMarkers"));
  assert.deepStrictEqual(JSON.parse(script.slice(script.indexOf("'") + 1, script.lastIndexOf("'"))).beats, [{ time: 0.25 }]);
});

test("a script error in After Effects gives a readable message", async () => {
  const panel = openPanel({ host: { clearBeatMarkers: "EvalScript error." } });
  await panel.element("#clear").click();
  assert.match(panel.element("#status").textContent, /couldn't run the panel's script/);
});
