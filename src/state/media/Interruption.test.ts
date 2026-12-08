/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { BehaviorSubject } from "rxjs";
import { expect, it } from "vitest";
import { interruptionField, ObservableScope } from "@element-hq/matrixrtc-sdk";
import { remoteInterruption$ } from "./WrappedUserMediaViewModel";

it("uses only the current member's advisory field and hides it when disconnected", () => {
  const scope = new ObservableScope();
  const earlier = new BehaviorSubject<Record<string, unknown>>({
    [interruptionField]: "interrupted",
  });
  const current = new BehaviorSubject<Record<string, unknown>>({});
  const member$ = new BehaviorSubject({ applicationData$: earlier });
  const disconnected$ = new BehaviorSubject(false);
  const state = remoteInterruption$(scope, member$, disconnected$);
  expect(state.value.kind).toBe("interrupted");
  member$.next({ applicationData$: current });
  earlier.next({ [interruptionField]: "unavailable" });
  expect(state.value.kind).toBe("normal");
  current.next({ [interruptionField]: { unrecognized: true } });
  expect(state.value.kind).toBe("normal");
  current.next({ [interruptionField]: "resuming" });
  expect(state.value.kind).toBe("resuming");
  disconnected$.next(true);
  expect(state.value.kind).toBe("normal");
  current.next({});
  disconnected$.next(false);
  expect(state.value.kind).toBe("normal");
  scope.end();
});
