/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/lib/logger";

/** A blocked sound or optional host acknowledgement must not retain an ended call. */
export async function waitForCallCleanup(
  operations: readonly (Promise<unknown> | undefined)[],
  expectedDurationMs = 0,
  history?: Promise<unknown>,
): Promise<void> {
  const pending = [...operations, history].filter(
    (operation) => operation !== undefined,
  );
  const completion = Promise.allSettled(pending).then((results) => {
    for (const result of results) {
      if (result.status === "rejected")
        logger.warn("Optional call cleanup failed", result.reason);
    }
  });
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      completion,
      new Promise<void>((resolve) => {
        // Media has already left. Keep the widget bridge available for a slow
        // encrypted write even when there is no exit sound.
        deadline = setTimeout(
          resolve,
          history ? 2_000 : expectedDurationMs + 1_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
}
