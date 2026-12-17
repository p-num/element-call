/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { BehaviorSubject } from "rxjs";
import { expect, it } from "vitest";
import {
  type CallInterruption,
  ObservableScope,
} from "@element-hq/matrixrtc-sdk";
import { remoteInterruption$ } from "./WrappedUserMediaViewModel";

it("uses only the current media session's status and hides it when disconnected or unknown", () => {
  const scope = new ObservableScope();
  const earlier = new BehaviorSubject<CallInterruption | null>({
    kind: "interrupted",
  });
  const current = new BehaviorSubject<CallInterruption | null>(null);
  const member$ = new BehaviorSubject({ interruption$: earlier });
  const disconnected$ = new BehaviorSubject(false);
  const state = remoteInterruption$(scope, member$, disconnected$);
  expect(state.value.kind).toBe("interrupted");
  member$.next({ interruption$: current });
  earlier.next({ kind: "unavailable" });
  expect(state.value.kind).toBe("normal");
  current.next({ kind: "resuming" });
  expect(state.value.kind).toBe("resuming");
  disconnected$.next(true);
  expect(state.value.kind).toBe("normal");
  current.next(null);
  disconnected$.next(false);
  expect(state.value.kind).toBe("normal");
  scope.end();
});
