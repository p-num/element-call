/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type LifecycleAcknowledgement } from "./CallTelemetry";

type Capture = {
  context: {
    hostAttemptId: string;
    hostPlatform: "ios" | "android";
    hostAppVersion: string;
    hostAppBuild: string;
    operation: "pipEnable" | "pipDisable" | "rtcFailure";
  };
  isCurrent(): boolean;
};

const captures = new WeakMap<object, Capture>();
let current: ReturnType<typeof newCall> | undefined;

export function beginEmbeddedCallAttribution(isEligible: () => boolean) {
  current = newCall(isEligible);
  return current;
}

export function markEmbeddedPipError(
  error: Error,
  hostAttemptId: unknown,
  operation: "pipEnable" | "pipDisable",
): Error {
  current?.markPip(error, hostAttemptId, operation);
  return error;
}

export function embeddedErrorAttribution(error: unknown): Capture | undefined {
  if (typeof error !== "object" || error === null) return;
  const capture = captures.get(error);
  return capture?.isCurrent() ? capture : undefined;
}

function newCall(isEligible: () => boolean) {
  let acknowledged: LifecycleAcknowledgement | undefined;
  let allowCallIdentity = true;
  const isCurrent = (): boolean => current === call && isEligible();
  const mark = (
    error: object,
    operation: Capture["context"]["operation"],
  ): void => {
    if (!isCurrent() || !acknowledged?.host) return;
    const { hostAttemptId, host } = acknowledged;
    captures.set(error, {
      isCurrent,
      context: {
        hostAttemptId,
        hostPlatform: host.platform,
        hostAppVersion: host.version,
        hostAppBuild: host.build,
        operation,
      },
    });
  };
  const call = {
    acknowledge(reply: LifecycleAcknowledgement): void {
      if (isCurrent()) acknowledged = reply;
    },
    markRtcFailure(error: object): void {
      if (allowCallIdentity) mark(error, "rtcFailure");
    },
    markPip(
      error: Error,
      hostAttemptId: unknown,
      operation: "pipEnable" | "pipDisable",
    ): void {
      if (acknowledged && acknowledged.hostAttemptId === hostAttemptId)
        mark(error, operation);
    },
    end(): void {
      allowCallIdentity = false;
    },
  };
  return call;
}
