/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { expect, type Frame } from "@playwright/test";

type Source = "microphone" | "camera";
type Snapshot = ReturnType<ReturnType<typeof installGate>["read"]>;
interface CaptureGate {
  waitForCapture(): Promise<void>;
  releaseCapture(): Promise<void>;
  waitForPublication(): Promise<void>;
  releasePublication(): Promise<void>;
  read(): Promise<Snapshot>;
}

/** Holds one sender capture and its LiveKit enable receipt independently. */
export async function withCaptureGate(
  sender: Frame,
  source: Source,
  run: (gate: CaptureGate) => Promise<void>,
): Promise<void> {
  const handle = await sender.evaluateHandle(installGate, source);
  const read = async (): Promise<Snapshot> =>
    handle.evaluate((gate) => gate.read());
  try {
    await run({
      waitForCapture: async () =>
        expect
          .poll(read, {
            message: `Waiting for a real ${source} capture`,
            timeout: 15_000,
          })
          .toMatchObject({ captureClaims: 1 }),
      releaseCapture: async () =>
        handle.evaluate((gate) => gate.releaseCapture()),
      waitForPublication: async () =>
        expect
          .poll(read, {
            message: `Expected LiveKit's singleton ${source} publication for the captured track`,
            timeout: 15_000,
          })
          .toMatchObject({ publicationClaims: 1 }),
      releasePublication: async () =>
        handle.evaluate((gate) => gate.releasePublication()),
      read,
    });
    expect(await read()).toMatchObject({
      captureClaims: 1,
      publicationClaims: 1,
      receiptReleasedAt: expect.any(Number),
    });
  } finally {
    try {
      if (!sender.isDetached()) await handle.evaluate((gate) => gate.close());
    } finally {
      await handle.dispose();
    }
  }
}

function installGate(source: Source) {
  const devices = navigator.mediaDevices;
  const getUserMedia = devices.getUserMedia;
  const ownMediaMethod = Object.getOwnPropertyDescriptor(
    devices,
    "getUserMedia",
  );
  const all = Promise.all;
  const capture = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<void>();
  const kind = source === "microphone" ? "audio" : "video";
  let track: MediaStreamTrack | undefined;
  let publication:
    | { readonly trackSid: string; readonly isMuted: boolean }
    | undefined;
  let closed = false;
  let captureClaims = 0;
  let publicationClaims = 0;
  let capturedAt: number | undefined;
  let captureReleasedAt: number | undefined;
  let publishedAt: number | undefined;
  let receiptReleasedAt: number | undefined;

  const interceptCapture = new Proxy(getUserMedia, {
    // oxlint-disable-next-line typescript/promise-function-async -- Pass unrelated calls their original native promise.
    apply(target, receiver: MediaDevices, args: [MediaStreamConstraints?]) {
      const result = Reflect.apply(target, receiver, args);
      const [constraints] = args;
      if (
        devices.getUserMedia !== interceptCapture ||
        receiver !== devices ||
        !constraints?.[kind] ||
        (constraints.audio && constraints.video)
      )
        return result;
      restoreCapture();
      return result.then(async (stream) => {
        const tracks = stream.getTracks();
        if (closed || tracks.length !== 1 || tracks[0].kind !== kind)
          return stream;
        track = tracks[0];
        captureClaims++;
        capturedAt = performance.now();
        await capture.promise;
        return stream;
      });
    },
  });
  const interceptPublication = new Proxy(all, {
    // oxlint-disable-next-line typescript/promise-function-async -- Other constructors must receive their own promise type.
    apply(target, receiver: unknown, args: [Iterable<unknown>]) {
      const result: Promise<unknown[]> = Reflect.apply(target, receiver, args);
      const [input] = args;
      if (
        Promise.all !== interceptPublication ||
        receiver !== Promise ||
        !isSingletonPromiseArray(input)
      )
        return result;
      return result.then((values): unknown[] | Promise<unknown[]> => {
        // LiveKit 2.23 awaits one publication here after emitting LocalTrackPublished.
        const [value] = values;
        if (closed || values.length !== 1 || !matchesCapture(value))
          return values;
        publicationClaims++;
        if (publicationClaims > 1) return values;
        publication = value;
        publishedAt = performance.now();
        restorePublication();
        return receipt.promise.then(() => values);
      });
    },
  });
  devices.getUserMedia = interceptCapture;
  return {
    read: () => ({
      source,
      captureClaims,
      publicationClaims,
      capturedAt,
      captureReleasedAt,
      publishedAt,
      receiptReleasedAt,
      trackId: track?.id,
      trackEnabled: track?.enabled,
      trackState: track?.readyState,
      trackSid: publication?.trackSid,
      publicationMuted: publication?.isMuted,
    }),
    releaseCapture() {
      if (!track || captureReleasedAt !== undefined)
        throw new Error("Expected one held capture");
      if (Promise.all !== all)
        throw new Error("Another owner replaced Promise.all");
      Promise.all = interceptPublication;
      captureReleasedAt = performance.now();
      capture.resolve();
    },
    releasePublication() {
      if (!publication || receiptReleasedAt !== undefined)
        throw new Error("Expected one held publication");
      receiptReleasedAt = performance.now();
      receipt.resolve();
    },
    close() {
      closed = true;
      restoreCapture();
      restorePublication();
      capture.resolve();
      receipt.resolve();
    },
  };

  function restoreCapture(): void {
    if (devices.getUserMedia !== interceptCapture) return;
    if (ownMediaMethod)
      Object.defineProperty(devices, "getUserMedia", ownMediaMethod);
    else Reflect.deleteProperty(devices, "getUserMedia");
  }

  function restorePublication(): void {
    if (Promise.all === interceptPublication) Promise.all = all;
  }

  function isSingletonPromiseArray(input: unknown): boolean {
    try {
      return (
        Array.isArray(input) &&
        input.length === 1 &&
        Object.getOwnPropertyDescriptor(input, 0)?.value instanceof Promise
      );
    } catch {
      return false;
    }
  }

  function matchesCapture(
    value: unknown,
  ): value is NonNullable<typeof publication> {
    // Unrelated aggregates can resolve to arbitrary objects, including throwing getters.
    try {
      return (
        isRecord(value) &&
        value.isLocal === true &&
        value.source === source &&
        typeof value.trackSid === "string" &&
        value.trackSid.length > 0 &&
        typeof value.isMuted === "boolean" &&
        typeof value.mute === "function" &&
        typeof value.unmute === "function" &&
        isRecord(value.track) &&
        value.track.mediaStreamTrack === track
      );
    } catch {
      return false;
    }
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
  }
}
