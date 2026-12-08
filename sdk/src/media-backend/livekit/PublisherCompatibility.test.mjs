/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { LocalParticipant, Room } from "livekit-client";
import { logger } from "matrix-js-sdk/lib/logger";
import { BehaviorSubject } from "rxjs";
import { expect, it } from "vitest";

import { E2eeType } from "../../encryption";
import { Epoch, ObservableScope } from "../../reactive/ObservableScope";
import { createLivekitLocalMedia } from "./LocalMedia";
import { Publisher } from "./Publisher";

it("keeps ordinary publisher lifecycle usable without interruption controls", async () => {
  const room = new Room();
  Object.defineProperties(room.localParticipant, {
    setCaptureAllowed: { value: undefined },
    recoverCapture: { value: undefined },
  });
  const publisher = new Publisher(room, new Map(), logger);
  expect(() => publisher.setCaptureAllowed(false)).not.toThrow();
  expect(() => publisher.setCaptureAllowed(true)).not.toThrow();
  publisher.start();
  await publisher.startPublishing();
  expect(publisher.shouldPublish).toBe(true);
  await publisher.destroy();
});

it.each(["setCaptureAllowed", "recoverCapture"])(
  "rejects explicitly requested interruption before effects when %s is absent",
  (method) => {
    const descriptor = Object.getOwnPropertyDescriptor(
      LocalParticipant.prototype,
      method,
    );
    Object.defineProperty(LocalParticipant.prototype, method, {
      configurable: true,
      value: undefined,
    });
    const scope = new ObservableScope();
    try {
      expect(() =>
        createLivekitLocalMedia({
          scope,
          interrupted$: new BehaviorSubject(false),
          connectionMap$: new BehaviorSubject(new Epoch(null)),
          localTransport$: new BehaviorSubject(null),
          publish: [],
          audioOutputDeviceId$: new BehaviorSubject(undefined),
          encryptionSystem: { kind: E2eeType.NONE },
          logger,
        }),
      ).toThrow("This LiveKit runtime does not support call interruption");
    } finally {
      scope.end();
      if (descriptor)
        Object.defineProperty(LocalParticipant.prototype, method, descriptor);
      else delete LocalParticipant.prototype[method];
    }
  },
);
