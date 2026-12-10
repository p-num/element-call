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
    checkMutations(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function checkMutations(scratch) {
  for (const file of ["LAWS.bend", "PROOF.bend"]) {
    copyFileSync(join(directory, file), join(scratch, file));
  }
  const program = readFileSync(source, "utf8");
  const mutations = [
    {
      law: "host_off_revokes_sdk_on_during_enumeration_gap",
      rule: "revoke = Bool.not(enabled) && permission(intent)",
      broken: "revoke = {False{} : Bool}",
    },
    {
      law: "hold_release_retains_sdk_on_before_enumeration",
      rule: "keep_sdk_intent = Bool.not(held) && Bool.not(forced) && was_eligible",
      broken: "keep_sdk_intent = {False{} : Bool}",
    },
    {
      law: "hold_blocks_publish_but_keeps_saved_on",
      rule: "permission(intent) && shown && Bool.not(held) && empty(entries)",
      broken: "permission(intent) && shown && empty(entries)",
    },
    {
      law: "off_preempts_publish",
      rule: `def arrived(allowed: Bool, +s: Session, due: Bool) -> Transition:
  match allowed:
    case True{}:
      schedule(s, due)
    case False{}:
      protect(s, due)`,
      broken: `def arrived(allowed: Bool, +s: Session, +due: Bool) -> Transition:
  Active{_, _, _, _, Work{_, pending, _}} = s
  Bool.pick(Transition, allowed || Bool.not(empty(pending)), schedule(s, due), protect(s, due))`,
    },
    {
      law: "returned_to_same_wrapper_needs_new_incarnation",
      rule: "Nat.is_eq(source, track) && Nat.is_eq(start, inc)",
      broken: "Nat.is_eq(source, track) && True{}",
    },
    {
      law: "returned_track_gets_off_before_notification",
      rule: "Nat.is_eq(incarnation, start), track, 0n",
      broken: "Nat.is_eq(incarnation, start), 0n, 0n",
    },
  ];
  for (const { law, rule, broken } of mutations) {
    assert.equal(program.split(rule).length, 2, `Locate the rule for ${law}`);
    const candidate = join(scratch, "MutePolicy.bend");
    writeFileSync(candidate, program.replace(rule, broken));
    run([candidate]);
    const rejected = run([join(scratch, "PROOF.bend"), "--verdict"], 1);
    assert.match(rejected, /^SOME PROOFS FAIL$/m);
    assert.ok(rejected.includes(`Location: L.${law}\n`), rejected);
    process.stdout.write(`Compiling mutant rejected by ${law}\n`);
  }
}

function run(args, status = 0) {
  const result = spawnSync(bend, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  const output = result.stdout + result.stderr;
  assert.equal(result.status, status, output);
  return output;
}
