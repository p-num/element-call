/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = process.argv[2];
assert(output, "Supply a new output directory for the local embedded package");
const outDir = resolve(output);
await mkdir(outDir, { recursive: false });
const policyPath = resolve(root, "src/state/bend/MutePolicy.mjs");
const result = await build({
  configFile: resolve(root, "vite-embedded.config.ts"),
  mode: "development",
  build: {
    outDir,
    emptyOutDir: false,
    minify: false,
    sourcemap: true,
    rollupOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: (id) => (id === policyPath ? "mute-policy" : null) },
          ],
        },
      },
    },
  },
});
assert(
  !Array.isArray(result) && "output" in result,
  "Expected one embedded build",
);
const chunk = result.output.find(
  (item) => item.type === "chunk" && item.name === "mute-policy",
);
assert(
  chunk && chunk.type === "chunk",
  "Embedded package must contain the policy chunk",
);
const consumers = result.output.filter(
  (item) => item.type === "chunk" && item.imports.includes(chunk.fileName),
);
assert(consumers.length > 0, "The renderer must import the built policy chunk");
const map = JSON.parse(
  await readFile(resolve(outDir, chunk.fileName + ".map"), "utf8"),
);
const sourceIndex = map.sources.findIndex((source) =>
  source.endsWith("src/state/bend/MutePolicy.mjs"),
);
assert(
  sourceIndex >= 0,
  "Policy chunk source map must identify the generated module",
);
const source = await readFile(policyPath, "utf8");
assert.equal(
  map.sourcesContent[sourceIndex],
  source,
  "Bundled policy must match the generated source byte for byte",
);
const built = await import(pathToFileURL(resolve(outDir, chunk.fileName)).href);
const candidates = Object.values(built).filter(
  (value) =>
    value &&
    typeof value.initial === "function" &&
    typeof value.step === "function" &&
    typeof value.view === "function",
);
assert.equal(
  candidates.length,
  1,
  "Expected one exported executable policy in the built chunk",
);
const [policy] = candidates;
const traces = [];
for (const source of ["microphone", "camera"]) {
  for (const muteFirst of [false, true]) {
    let state = policy.initial(false);
    const step = (event) => {
      const result = policy.step(state, event);
      state = result.state;
      return result.command;
    };
    step({ $: "Eligibility", available: true, forced: false, held: false });
    step({ $: "Attach", handler: 1, track: 0, seed: { $: "None" } });
    const control = policy.view(state).control;
    const publish = step({ $: "Set", control, enabled: true });
    assert.equal(publish.$, "PublishOn");
    step({ $: "Set", control, enabled: false });
    const protection = step({ $: "TrackChanged", handler: 1, track: 2 });
    assert.equal(protection.$, "SetTrack");
    assert.equal(protection.enabled, false);
    step({ $: "Set", control, enabled: true });
    const published = {
      $: "Settled",
      ticket: publish.ticket,
      outcome: { $: "Published", track: 2, enabled: true },
    };
    const protectedOff = {
      $: "Settled",
      ticket: protection.ticket,
      outcome: { $: "Observed", enabled: false },
    };
    assert.equal(step(muteFirst ? protectedOff : published).$, "Idle");
    assert.equal(policy.view(state).enabled, false);
    const fresh = step(muteFirst ? published : protectedOff);
    assert.equal(fresh.$, "SetTrack");
    assert.equal(fresh.enabled, true);
    step({
      $: "Settled",
      ticket: fresh.ticket,
      outcome: { $: "Observed", enabled: true },
    });
    assert.equal(policy.view(state).enabled, true);
    assert.equal(policy.view(state).syncing, false);
    assert.equal(policy.view(state).control, control);
    traces.push({
      source,
      muteFirst,
      result: "fresh On confirmed after both older effects drained",
    });
  }
  traces.push({ source, result: checkReturnedProtection(policy) });
  traces.push({ source, result: checkSeededToggles(policy) });
}
const report = {
  package: "embedded",
  mode: "development",
  chunk: chunk.fileName,
  chunkSha256: createHash("sha256")
    .update(await readFile(resolve(outDir, chunk.fileName)))
    .digest("hex"),
  generatedSha256: createHash("sha256").update(source).digest("hex"),
  rendererConsumers: consumers.map((item) => item.fileName),
  traces,
  limit:
    "Native ESM execution of the real built policy chunk with controlled events. No live SDK, physical capture, or remote media was exercised.",
};
await writeFile(
  resolve(outDir, "bend-policy-verification.json"),
  JSON.stringify(report, null, 2) + "\n",
);
console.log(JSON.stringify(report, null, 2));

function checkReturnedProtection(policy) {
  const call = policyFixture(policy, false);
  call.step({ $: "Attach", handler: 1, track: 0, seed: { $: "None" } });
  const control = call.view().control;
  const publish = call.step({ $: "Set", control, enabled: true });
  assert.equal(publish.$, "PublishOn");
  call.step({ $: "Set", control, enabled: false });
  const protection = call.step({
    $: "Settled",
    ticket: publish.ticket,
    outcome: { $: "Published", track: 2, enabled: true },
  });
  assert.equal(protection.$, "SetTrack");
  assert.equal(protection.track, 2);
  assert.equal(protection.enabled, false);
  assert.equal(call.view().enabled, false);
  return "returned actuator receives Off before its notification";
}

function checkSeededToggles(policy) {
  const call = policyFixture(policy, true);
  const seed = call.view().join;
  assert.equal(seed.publish, true);
  call.step({
    $: "Attach",
    handler: 1,
    track: 0,
    seed: { $: "Some", value: seed },
  });
  const control = call.view().control;
  assert.equal(call.view().enabled, true);
  assert.equal(call.step({ $: "Toggle", control }).$, "Idle");
  assert.equal(call.view().enabled, false);
  assert.equal(call.view().syncing, false);
  const publish = call.step({ $: "Toggle", control });
  assert.equal(publish.$, "PublishOn");
  call.step({
    $: "Settled",
    ticket: publish.ticket,
    outcome: { $: "Published", track: 2, enabled: true },
  });
  assert.equal(call.view().enabled, false);
  call.step({ $: "TrackChanged", handler: 1, track: 2 });
  assert.equal(call.view().enabled, true);
  assert.equal(call.view().syncing, false);
  return "seeded no-track Off is visible and the next toggle confirms On";
}

function policyFixture(policy, enabled) {
  let state = policy.initial(enabled);
  const step = (event) => {
    const result = policy.step(state, event);
    state = result.state;
    return result.command;
  };
  step({ $: "Eligibility", available: true, forced: false, held: false });
  return { step, view: () => policy.view(state) };
}
