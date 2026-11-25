/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const directory = fileURLToPath(new URL("../src/state/bend/", import.meta.url));
const bend = process.env.BEND || "bend";
const mode = process.argv[2];
assert.ok(
  mode === "--generate" || mode === "--verify",
  "Use --generate or --verify",
);
assert.equal(run(["version"]).trim(), "bend 2.0.40");

const source = join(directory, "MutePolicy.bend");
const module = join(directory, "MutePolicy.mjs");
if (mode === "--generate") {
  run([source, "-o", module]);
} else {
  const scratch = mkdtempSync(join(tmpdir(), "bend-mute-policy-"));
  try {
    const rebuilt = join(scratch, "MutePolicy.mjs");
    run([source, "-o", rebuilt]);
    assert.deepEqual(
      readFileSync(rebuilt),
      readFileSync(module),
      "Regenerate MutePolicy.mjs",
    );
    const verdict = run([join(directory, "PROOF.bend"), "--verdict"]);
    assert.match(verdict, /^ALL PROOFS CHECK$/m);
    process.stdout.write(verdict);
    checkBrokenArrival(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function checkBrokenArrival(scratch) {
  for (const file of ["LAWS.bend", "PROOF.bend"]) {
    copyFileSync(join(directory, file), join(scratch, file));
  }
  const program = readFileSync(source, "utf8");
  const decision = `def arrived(allowed: Bool, s: Session) -> Transition:
  match allowed:
    case True{}:
      idle(s)
    case False{}:
      protect(s)`;
  const broken = `def arrived(allowed: Bool, +s: Session) -> Transition:
  Active{_, _, _, Work{_, entries, _}} = s
  Bool.pick(Transition, allowed || has_ordinary(entries), idle(s), protect(s))`;
  assert.equal(
    program.split(decision).length,
    2,
    "Locate the single arrival decision",
  );
  writeFileSync(
    join(scratch, "MutePolicy.bend"),
    program.replace(decision, broken),
  );
  run([join(scratch, "MutePolicy.bend")]);
  const rejected = run([join(scratch, "PROOF.bend"), "--verdict"], 1);
  assert.match(rejected, /^SOME PROOFS FAIL$/m);
  assert.match(rejected, /Location: L\.off_preempts_publish/);
  process.stdout.write("Broken arrival rejected by off_preempts_publish\n");
}

function run(args, status = 0) {
  const result = spawnSync(bend, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  const output = result.stdout + result.stderr;
  assert.equal(result.status, status, output);
  return output;
}
