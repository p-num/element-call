/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  ConnectionState as LivekitConnectionState,
  type LocalParticipant,
  type LocalTrack,
  type LocalTrackPublication,
  ParticipantEvent,
  type Room as LivekitRoom,
  Track,
  TrackEvent,
} from "livekit-client";
import { logger } from "matrix-js-sdk/lib/logger";
import { BehaviorSubject } from "rxjs";
import { describe, expect, it, vi } from "vitest";

import { E2eeType } from "../../encryption";
import { type PublishRequest } from "../../media-api";
import { FailToStartLivekitConnection, MatrixRTCError } from "../../errors";
import { Epoch, type ObservableScope } from "../../reactive/ObservableScope";
import { flushPromises, mockEmitter, testScope } from "../../utils/test";
import { MediaConnectionState } from "../api";
import { type TransportLocator } from "./auth";
import { type Connection, type ConnectionState } from "./Connection";
import { ConnectionMap } from "./ConnectionMap";
import { createLivekitLocalMedia } from "./LocalMedia";
import { exampleTransport } from "./test";

const localTransport: TransportLocator = {
  transport: exampleTransport,
  serverName: "example.org",
};
const connected: ConnectionState = {
  state: "authenticated",
  livekitState: LivekitConnectionState.Connected,
};

interface FakeConnection {
  connection: Connection;
  participant: LocalParticipant;
  room: LivekitRoom;
  state$: BehaviorSubject<ConnectionState>;
}

/** A connection to the local transport with a participant that publishes on demand. */
function fakeConnection(state: ConnectionState = connected): FakeConnection {
  const participant = fakeLocalParticipant();
  const room = {
    options: {},
    setE2EEEnabled: vi.fn(),
    localParticipant: participant,
    remoteParticipants: new Map(),
    getActiveDevice: vi.fn(),
    switchActiveDevice: vi.fn(async () => Promise.resolve(true)),
    ...mockEmitter(),
  } as unknown as LivekitRoom;
  const state$ = new BehaviorSubject<ConnectionState>(state);
  const connection = {
    role: "publisher",
    transport: exampleTransport,
    serverName: "example.org",
    state$,
    livekitRoom: room,
  } as unknown as Connection;
  return { connection, participant, room, state$ };
}

function mapOf(...connections: Connection[]): Epoch<ConnectionMap> {
  const map = new ConnectionMap();
  for (const connection of connections) map.add(connection, []);
  return new Epoch(map);
}

function setup(
  scope: ObservableScope = testScope(),
  publish: PublishRequest[] = [{ source: "microphone" }],
): {
  media: ReturnType<typeof createLivekitLocalMedia>;
  connectionMap$: BehaviorSubject<Epoch<ConnectionMap>>;
  localTransport$: BehaviorSubject<TransportLocator | null>;
  audioOutputDeviceId$: BehaviorSubject<string | undefined>;
  interrupted$: BehaviorSubject<boolean>;
} {
  const interrupted$ = new BehaviorSubject(false);
  const connectionMap$ = new BehaviorSubject(mapOf());
  const localTransport$ = new BehaviorSubject<TransportLocator | null>(null);
  const audioOutputDeviceId$ = new BehaviorSubject<string | undefined>(
    undefined,
  );
  const media = createLivekitLocalMedia({
    scope,
    connectionMap$: scope.behavior(connectionMap$),
    localTransport$: scope.behavior(localTransport$),
    publish,
    interrupted$,
    audioOutputDeviceId$,
    encryptionSystem: { kind: E2eeType.NONE },
    logger,
  });
  return {
    media,
    connectionMap$,
    localTransport$,
    audioOutputDeviceId$,
    interrupted$,
  };
}

describe("createLivekitLocalMedia", () => {
  it.each(["microphone", "camera"] as const)(
    "restores the other source while %s remains pending and ignores its stale completion",
    async (slow) => {
      const { media, interrupted$, connectionMap$, localTransport$ } = setup(
        testScope(),
        [{ source: "microphone" }, { source: "camera" }],
      );
      const { connection, participant } = fakeConnection();
      const held = Promise.withResolvers<void>();
      const resumed: Track.Source[] = [];
      let signal: AbortSignal | undefined;
      vi.mocked(participant.recoverCapture).mockImplementation(
        async (source, operation) => {
          if (source === slow) {
            signal = operation;
            await held.promise;
          }
          if (!operation?.aborted && source) resumed.push(source);
        },
      );
      connectionMap$.next(mapOf(connection));
      localTransport$.next(localTransport);
      media.setPublishing(true);
      await flushPromises();

      interrupted$.next(true);
      media.setPublishing(false);
      expect(participant.setCaptureAllowed).toHaveBeenLastCalledWith(false);
      interrupted$.next(false);
      media.setPublishing(true);
      await flushPromises();
      const other = slow === "camera" ? "microphone" : "camera";
      expect(resumed).toEqual([other]);
      expect(media.interruption$.value).toEqual({
        kind: "resuming",
        ready: [other],
      });

      media.setCaptureIntent({ source: slow }, false);
      expect(signal?.aborted).toBe(true);
      held.resolve();
      await flushPromises();
      expect(media.interruption$.value.kind).toBe("normal");
      expect(resumed).toHaveLength(1);
    },
  );

  it("keeps a camera resuming until its caller-held sender attaches and reports rejection without failing the call", async () => {
    const { media, interrupted$, connectionMap$, localTransport$ } = setup(
      testScope(),
      [{ source: "microphone" }, { source: "camera" }],
    );
    const { connection, participant } = fakeConnection();
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();

    const cameraSender = Promise.withResolvers<void>();
    vi.mocked(
      track(participant, Track.Source.Camera).resumeUpstream,
    ).mockReturnValueOnce(cameraSender.promise);
    interrupted$.next(true);
    media.setPublishing(false);
    interrupted$.next(false);
    media.setPublishing(true);
    await flushPromises();
    expect(track(participant, Track.Source.Microphone).isUpstreamPaused).toBe(
      false,
    );
    expect(media.interruption$.value.kind).toBe("resuming");
    cameraSender.reject(new Error("sender attach failed"));
    await flushPromises();
    expect(media.interruption$.value).toEqual({
      kind: "unavailable",
      sources: ["camera"],
      ready: ["microphone"],
    });
    expect(media.publishError$.value).toBeNull();
    expect(media.connectionState$.value).toBe(MediaConnectionState.Connected);
  });

  it("bounds a missing publisher and starts the wanted source when a replacement arrives", async () => {
    const { media, interrupted$, connectionMap$, localTransport$ } = setup();
    localTransport$.next(localTransport);
    interrupted$.next(true);
    vi.useFakeTimers();
    try {
      interrupted$.next(false);
      media.setPublishing(true);
      await vi.advanceTimersByTimeAsync(10_001);
      expect(media.interruption$.value).toEqual({
        kind: "unavailable",
        sources: ["microphone"],
      });
      const { connection, participant } = fakeConnection();
      connectionMap$.next(mapOf(connection));
      await vi.advanceTimersByTimeAsync(1);
      expect(participant.setMicrophoneEnabled).toHaveBeenCalledWith(
        true,
        undefined,
      );
      expect(media.interruption$.value.kind).toBe("normal");
    } finally {
      vi.useRealTimers();
    }
  });

  it("discards initial publication rejected by a hold and confirms the fresh publication", async () => {
    const { media, interrupted$, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    const old = Promise.withResolvers<never>();
    vi.mocked(participant.setMicrophoneEnabled).mockReturnValueOnce(
      old.promise,
    );
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();
    interrupted$.next(true);
    media.setPublishing(false);
    old.reject(new DOMException("Capture revoked", "AbortError"));
    await flushPromises();
    expect(media.publishError$.value).toBeNull();
    expect(media.initialMicrophonePublication$.value.kind).toBe("pending");
    interrupted$.next(false);
    media.setPublishing(true);
    await flushPromises();
    expect(media.initialMicrophonePublication$.value.kind).toBe("published");
    expect(media.publishError$.value).toBeNull();
  });

  it("revokes only the source that missed its deadline and rejects its late success", async () => {
    const { media, interrupted$, connectionMap$, localTransport$ } = setup(
      testScope(),
      [{ source: "microphone" }, { source: "camera" }],
    );
    const { connection, participant } = fakeConnection();
    const camera = Promise.withResolvers<void>();
    let cameraSignal: AbortSignal | undefined;
    vi.mocked(participant.recoverCapture).mockImplementation(
      async (source, signal) => {
        if (source !== Track.Source.Camera) return;
        cameraSignal = signal;
        await camera.promise;
      },
    );
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();

    vi.useFakeTimers();
    try {
      interrupted$.next(true);
      media.setPublishing(false);
      interrupted$.next(false);
      media.setPublishing(true);
      await vi.advanceTimersByTimeAsync(10_001);
      expect(media.interruption$.value).toEqual({
        kind: "unavailable",
        sources: ["camera"],
        ready: ["microphone"],
      });
      expect(cameraSignal?.aborted).toBe(true);
      expect(participant.setCaptureAllowed).toHaveBeenLastCalledWith(true);
      camera.resolve();
      await vi.advanceTimersByTimeAsync(1);
      expect(media.interruption$.value.kind).toBe("unavailable");
      expect(participant.recoverCapture).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("confirms a late initial microphone only once its published sender recovers", async () => {
    const { media, interrupted$, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    const recovery = Promise.withResolvers<void>();
    vi.mocked(participant.recoverCapture).mockReturnValueOnce(recovery.promise);
    interrupted$.next(true);
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    await flushPromises();

    vi.useFakeTimers();
    try {
      interrupted$.next(false);
      media.setPublishing(true);
      await vi.advanceTimersByTimeAsync(10_001);
      expect(media.interruption$.value).toEqual({
        kind: "unavailable",
        sources: ["microphone"],
      });

      const mic = track(participant, Track.Source.Microphone);
      const output = { readyState: "live", enabled: true, muted: false };
      Object.assign(mic, { mediaStreamTrack: output });
      mic.emit(TrackEvent.Restarted, mic);
      expect(media.initialMicrophonePublication$.value.kind).toBe("pending");

      Object.assign(mic, {
        sender: { track: output, transport: { state: "connected" } },
      });
      mic.emit(TrackEvent.UpstreamResumed, mic);
      expect(media.interruption$.value.kind).toBe("normal");
      expect(media.initialMicrophonePublication$.value.kind).toBe("published");
    } finally {
      recovery.resolve();
      vi.useRealTimers();
    }
  });

  it("observes recovered capture after a recovery timeout and returns to normal", async () => {
    const { media, interrupted$, connectionMap$, localTransport$ } = setup(
      testScope(),
      [{ source: "microphone" }, { source: "camera" }],
    );
    const { connection, participant } = fakeConnection();
    const camera = Promise.withResolvers<void>();
    vi.mocked(participant.recoverCapture).mockImplementation(async (source) => {
      if (source !== Track.Source.Camera) return;
      await camera.promise;
    });
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();

    const cameraTrack = track(participant, Track.Source.Camera);
    const liveTrack = {
      id: "cam-live",
      readyState: "live",
      enabled: true,
      muted: false,
    } as unknown as MediaStreamTrack;

    vi.useFakeTimers();
    try {
      interrupted$.next(true);
      media.setPublishing(false);
      interrupted$.next(false);
      media.setPublishing(true);
      await vi.advanceTimersByTimeAsync(10_001);
      expect(media.interruption$.value).toEqual({
        kind: "unavailable",
        sources: ["camera"],
        ready: ["microphone"],
      });

      // Later the camera track becomes healthy and emits Restarted.
      Object.assign(cameraTrack, {
        isStopped: false,
        mediaStreamTrack: liveTrack,
        mediaStream: { getTracks: () => [liveTrack] },
        sender: { track: liveTrack, transport: { state: "connected" } },
      });
      cameraTrack.emit(TrackEvent.Restarted, cameraTrack);
      await vi.advanceTimersByTimeAsync(0);
      expect(media.interruption$.value).toEqual({ kind: "normal" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("automatically retries transient NotReadableError after an OS call interruption and respects user mute", async () => {
    const { media, interrupted$, connectionMap$, localTransport$ } = setup(
      testScope(),
      [{ source: "microphone" }, { source: "camera" }],
    );
    const { connection, participant } = fakeConnection();
    const busy = new DOMException("Device in use", "NotReadableError");
    const mic = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(busy)
      .mockResolvedValue(undefined);
    const camera = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(busy)
      .mockRejectedValueOnce(busy)
      .mockResolvedValue(undefined);
    vi.mocked(participant.recoverCapture).mockImplementation(async (source) =>
      source === Track.Source.Microphone ? mic() : camera(),
    );
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();

    vi.useFakeTimers();
    try {
      interrupted$.next(true);
      media.setPublishing(false);
      interrupted$.next(false);
      media.setPublishing(true);
      await vi.advanceTimersByTimeAsync(0);
      // Initial attempt failed while competing call was releasing hardware.
      expect(media.interruption$.value.kind).toBe("unavailable");

      // After 300ms first automatic retry, mic recovers while camera retries once more at +900ms.
      await vi.advanceTimersByTimeAsync(300);
      expect(mic).toHaveBeenCalledTimes(2);
      expect(media.interruption$.value).toEqual({
        kind: "unavailable",
        sources: ["camera"],
        ready: ["microphone"],
      });

      await vi.advanceTimersByTimeAsync(900);
      expect(camera).toHaveBeenCalledTimes(3);
      expect(media.interruption$.value).toEqual({ kind: "normal" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a newer accepted Off when an old enable fails against an unmuted publication", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const first = fakeConnection();
    connectionMap$.next(mapOf(first.connection));
    localTransport$.next(localTransport);
    media.setCaptureIntent({ source: "microphone" }, true);
    media.setPublishing(true);
    await flushPromises();
    const old = Promise.withResolvers<LocalTrackPublication | undefined>();
    const publication = first.participant.getTrackPublication(
      Track.Source.Microphone,
    );
    vi.mocked(first.participant.setMicrophoneEnabled)
      .mockImplementationOnce(async () => old.promise)
      .mockResolvedValueOnce(publication);
    const stale = media.tracks$.value![0].setEnabled(true);
    media.setCaptureIntent({ source: "microphone" }, false);
    expect(first.participant.setMicrophoneEnabled).toHaveBeenLastCalledWith(
      false,
    );
    old.reject(new Error("Late enable failed"));
    await stale;

    const replacement = fakeConnection();
    connectionMap$.next(mapOf(replacement.connection));
    await flushPromises();
    expect(replacement.participant.setMicrophoneEnabled).not.toHaveBeenCalled();
  });

  it("recovers a failed first publication through the fresh On path when there is no track", async () => {
    const { media, interrupted$, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    interrupted$.next(true);
    media.setCaptureIntent({ source: "microphone" }, true);
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    await flushPromises();
    vi.mocked(participant.setMicrophoneEnabled).mockRejectedValueOnce(
      new DOMException("Microphone refused", "NotAllowedError"),
    );
    interrupted$.next(false);
    media.setPublishing(true);
    await flushPromises();
    expect(media.tracks$.value).toHaveLength(0);
    expect(media.interruption$.value).toEqual({
      kind: "unavailable",
      sources: ["microphone"],
    });
    const recovered = await media.publish({ source: "microphone" });
    expect(recovered.source).toBe("microphone");
    expect(media.interruption$.value.kind).toBe("normal");
    expect(participant.setMicrophoneEnabled).toHaveBeenCalledTimes(2);
  });

  it("uses normal guarded capture after a replacement arrives during a hold", async () => {
    const { media, interrupted$, connectionMap$, localTransport$ } = setup();
    const first = fakeConnection();
    connectionMap$.next(mapOf(first.connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();
    interrupted$.next(true);
    media.setPublishing(false);
    const next = fakeConnection();
    connectionMap$.next(mapOf(next.connection));
    await flushPromises();
    expect(next.participant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(next.participant.setCaptureAllowed).toHaveBeenLastCalledWith(false);
    interrupted$.next(false);
    media.setPublishing(true);
    await flushPromises();
    expect(next.participant.setMicrophoneEnabled).toHaveBeenCalledWith(
      true,
      undefined,
    );
    expect(media.interruption$.value.kind).toBe("normal");
    expect(first.participant.recoverCapture).not.toHaveBeenCalled();
  });

  it.each([
    new DOMException("permission refused", "NotAllowedError"),
    new Error("microphone publication rejected"),
  ])(
    "exposes a real initial microphone publication rejection without failing the receiving connection: %s",
    async (error) => {
      const { media, connectionMap$, localTransport$ } = setup();
      const { connection, participant } = fakeConnection();
      vi.mocked(participant.setMicrophoneEnabled).mockRejectedValue(error);
      connectionMap$.next(mapOf(connection));
      localTransport$.next(localTransport);
      media.setPublishing(true);
      await flushPromises();
      expect(media.initialMicrophonePublication$.value).toMatchObject({
        kind: "failed",
        error: { cause: error },
      });
      expect(media.connectionState$.value).toBe(MediaConnectionState.Connected);
      expect(media.tracks$.value).toEqual([]);
    },
  );

  it("accepts a direct microphone publish that settles after the busy timer", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    const busy = new DOMException("Input busy", "NotReadableError");
    Object.assign(participant, { lastMicrophoneError: busy });
    const microphone = vi.mocked(participant.setMicrophoneEnabled);
    const publish = microphone.getMockImplementation()!;
    const ready = Promise.withResolvers<void>();
    microphone.mockRejectedValueOnce(busy).mockImplementationOnce(async () => {
      await ready.promise;
      return publish(true);
    });
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    vi.useFakeTimers();
    try {
      media.setPublishing(true);
      await vi.advanceTimersByTimeAsync(299);
      const published = media.publish({ source: "microphone" });
      await vi.advanceTimersByTimeAsync(50);
      expect(media.initialMicrophonePublication$.value.kind).toBe("pending");
      expect(microphone).toHaveBeenCalledTimes(2);
      ready.resolve();
      await published;
      expect(media.initialMicrophonePublication$.value.kind).toBe("published");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    "microphone",
    "combined",
    "still busy",
    "rejoined",
    "published without binding",
    "already published",
    "same intent",
    "new intent",
    "mute",
    "leave",
    "end",
    "interrupt",
    "replace",
    "closed",
  ])(
    "rechecks initial microphone ownership after busy capture: %s",
    async (scenario) => {
      const scope = testScope();
      const { media, connectionMap$, localTransport$, interrupted$ } = setup(
        scope,
        scenario === "combined"
          ? [{ source: "microphone" }, { source: "camera" }]
          : [{ source: "microphone" }],
      );
      const { connection, participant } = fakeConnection();
      if (scenario === "already published")
        media.setCaptureIntent({ source: "microphone" }, true);
      const busy = new DOMException("Input busy", "NotReadableError");
      const engine = { isClosed: false };
      Object.assign(participant, { lastMicrophoneError: busy, engine });
      const microphone = vi
        .mocked(participant.setMicrophoneEnabled)
        .mockRejectedValueOnce(busy);
      if (scenario === "still busy") microphone.mockRejectedValueOnce(busy);
      if (scenario === "combined")
        vi.mocked(participant.enableCameraAndMicrophone).mockRejectedValueOnce(
          busy,
        );
      connectionMap$.next(mapOf(connection));
      localTransport$.next(localTransport);
      vi.useFakeTimers();
      try {
        media.setPublishing(true);
        await vi.advanceTimersByTimeAsync(299);
        expect(microphone).toHaveBeenCalledOnce();
        expect(media.initialMicrophonePublication$.value.kind).toBe("pending");
        switch (scenario) {
          case "same intent":
            media.setCaptureIntent({ source: "microphone" }, true);
            break;
          case "new intent":
            media.setCaptureIntent({ source: "microphone" }, false);
            media.setCaptureIntent({ source: "microphone" }, true);
            break;
          case "published without binding":
          case "already published":
            await media.publish({ source: "microphone" });
            break;
          case "rejoined":
            media.setPublishing(false);
            await vi.advanceTimersByTimeAsync(350);
            expect(microphone).toHaveBeenCalledOnce();
            media.setPublishing(true);
            break;
          case "mute":
            media.setCaptureIntent({ source: "microphone" }, false);
            break;
          case "leave":
            media.setPublishing(false);
            break;
          case "end":
            scope.end();
            break;
          case "interrupt":
            interrupted$.next(true);
            break;
          case "replace":
            connectionMap$.next(mapOf(fakeConnection().connection));
            break;
          case "closed":
            engine.isClosed = true;
            break;
        }
        await vi.advanceTimersByTimeAsync(2000);
        const enabled = microphone.mock.calls.filter(([on]) => on);
        if (
          [
            "microphone",
            "combined",
            "rejoined",
            "same intent",
            "published without binding",
            "already published",
          ].includes(scenario)
        ) {
          expect(enabled).toHaveLength(2);
          expect(media.initialMicrophonePublication$.value.kind).toBe(
            "published",
          );
          expect(media.tracks$.value?.map((t) => t.source)).toEqual([
            "microphone",
          ]);
          expect(participant.enableCameraAndMicrophone).toHaveBeenCalledTimes(
            scenario === "combined" ? 1 : 0,
          );
        } else if (scenario === "still busy") {
          expect(enabled).toHaveLength(2);
          expect(media.initialMicrophonePublication$.value).toMatchObject({
            kind: "failed",
            detail: { reason: "notReadable" },
          });
        } else {
          expect(enabled).toHaveLength(1);
          expect(participant.trackPublications.size).toBe(0);
          if (scenario === "closed")
            expect(media.initialMicrophonePublication$.value.kind).toBe(
              "failed",
            );
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("waits for microphone publication to resolve even when its track has already appeared", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    const settled = Promise.withResolvers<void>();
    const publish = vi
      .mocked(participant.setMicrophoneEnabled)
      .getMockImplementation()!;
    vi.mocked(participant.setMicrophoneEnabled).mockImplementation(
      async (...args) => {
        const publication = await publish(...args);
        await settled.promise;
        return publication;
      },
    );
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();
    expect(media.tracks$.value).toHaveLength(1);
    expect(media.initialMicrophonePublication$.value.kind).toBe("pending");
    settled.resolve();
    await flushPromises();
    expect(media.initialMicrophonePublication$.value.kind).toBe("published");
  });

  it("does not accept a resolved enable request that returned no microphone publication", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    vi.mocked(participant.setMicrophoneEnabled).mockResolvedValue(undefined);
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();
    expect(media.initialMicrophonePublication$.value.kind).toBe("failed");
    expect(media.tracks$.value).toEqual([]);
  });

  it("still publishes the required microphone when the optional combined camera request fails", async () => {
    const { media, connectionMap$, localTransport$ } = setup(testScope(), [
      { source: "microphone" },
      { source: "camera" },
    ]);
    const { connection, participant } = fakeConnection();
    vi.mocked(participant.enableCameraAndMicrophone).mockRejectedValue(
      new DOMException("camera refused", "NotAllowedError"),
    );
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();
    expect(media.initialMicrophonePublication$.value.kind).toBe("published");
    expect(media.tracks$.value?.map((track) => track.source)).toEqual([
      "microphone",
    ]);
  });

  it("does not require a microphone that starts muted or is withdrawn before publication", async () => {
    expect(
      setup(testScope(), []).media.initialMicrophonePublication$.value.kind,
    ).toBe("notRequested");
    const { media, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    await media.unpublish("microphone");
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();
    expect(participant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(media.initialMicrophonePublication$.value.kind).toBe("notRequested");
  });

  it("ignores publication rejection after its scope ends", async () => {
    const scope = testScope();
    const { media, connectionMap$, localTransport$ } = setup(scope);
    const { connection, participant } = fakeConnection();
    const pending = Promise.withResolvers<never>();
    vi.mocked(participant.setMicrophoneEnabled).mockReturnValue(
      pending.promise,
    );
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();
    scope.end();
    pending.reject(new Error("late publication failure"));
    await flushPromises();
    expect(media.initialMicrophonePublication$.value.kind).toBe("pending");
    expect(media.publishError$.value).toBeNull();
  });

  it("finds the connection to the local transport once both are known", () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const { connection } = fakeConnection();
    expect(media.connection$.value).toBeNull();
    expect(media.connectionState$.value).toBe(MediaConnectionState.Initialized);

    connectionMap$.next(mapOf(connection));
    expect(media.connection$.value).toBeNull();

    localTransport$.next(localTransport);
    expect(media.connection$.value).toBe(connection);
    expect(media.connectionState$.value).toBe(MediaConnectionState.Connected);
  });

  it("follows the connection's state", () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const { connection, state$ } = fakeConnection({ state: "authenticating" });
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    expect(media.connectionState$.value).toBe(MediaConnectionState.Preparing);

    const error = new MatrixRTCError("no token");
    state$.next({ state: "error", error });
    expect(media.connectionState$.value).toBe(error);
  });

  it("creates the tracks on the first publish and holds them back until then", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    await flushPromises();
    expect(participant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(media.tracks$.value).toEqual([]);

    media.setPublishing(true);
    await flushPromises();

    expect(media.initialMicrophonePublication$.value.kind).toBe("published");

    expect(participant.setMicrophoneEnabled).toHaveBeenCalledOnce();
    expect(media.tracks$.value).toHaveLength(1);
    expect(media.tracks$.value![0].source).toBe("microphone");
    expect(track(participant, Track.Source.Microphone).isUpstreamPaused).toBe(
      false,
    );
  });

  it("pauses the upstream while the member is not publishing", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();

    media.setPublishing(false);
    await flushPromises();
    expect(track(participant, Track.Source.Microphone).isUpstreamPaused).toBe(
      true,
    );

    media.setPublishing(true);
    await flushPromises();
    expect(track(participant, Track.Source.Microphone).isUpstreamPaused).toBe(
      false,
    );
  });

  it("resolves a publish made before the connection exists once it is up", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    let published: string | undefined;
    const publishing = media
      .publish({ source: "camera" })
      .then((t) => (published = t.source));
    await flushPromises();
    expect(published).toBeUndefined();

    const { connection, participant } = fakeConnection();
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await publishing;

    expect(published).toBe("camera");
    // Both were requested before the start, so one prompt covers both
    expect(participant.enableCameraAndMicrophone).toHaveBeenCalledOnce();
    expect(media.tracks$.value?.map((t) => t.source)).toEqual([
      "microphone",
      "camera",
    ]);
  });

  it("publishes a request at once on a started publisher", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();

    const t = await media.publish({ source: "screenShare" });

    expect(t.source).toBe("screenShare");
    expect(participant.setScreenShareEnabled).toHaveBeenCalledWith(
      true,
      expect.objectContaining({ selfBrowserSurface: "include" }),
      undefined,
    );
  });

  it("rejects a publish the device refuses, and forgets the request", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();
    vi.mocked(participant.setCameraEnabled).mockRejectedValueOnce(
      new Error("NotAllowedError"),
    );

    const rejection = media.publish({ source: "camera" });
    await expect(rejection).rejects.toBeInstanceOf(MatrixRTCError);
    await expect(rejection).rejects.toThrow("NotAllowedError");

    // A new connection does not try the camera again
    const next = fakeConnection();
    connectionMap$.next(mapOf(next.connection));
    await flushPromises();
    expect(next.participant.setCameraEnabled).not.toHaveBeenCalled();
    expect(next.participant.setMicrophoneEnabled).toHaveBeenCalled();
  });

  it("publishes again on a new connection and stops the old tracks", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const first = fakeConnection();
    connectionMap$.next(mapOf(first.connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();
    await media.publish({ source: "camera" });
    const firstTracks = [
      track(first.participant, Track.Source.Microphone),
      track(first.participant, Track.Source.Camera),
    ];

    const second = fakeConnection();
    connectionMap$.next(mapOf(second.connection));
    await flushPromises();

    for (const t of firstTracks)
      expect(first.participant.unpublishTrack).toHaveBeenCalledWith(t, true);
    expect(second.participant.enableCameraAndMicrophone).toHaveBeenCalledOnce();
    expect(media.tracks$.value?.map((t) => t.source)).toEqual([
      "microphone",
      "camera",
    ]);
    expect(
      track(second.participant, Track.Source.Camera).isUpstreamPaused,
    ).toBe(false);
  });

  it("remembers a mute across connections", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const first = fakeConnection();
    connectionMap$.next(mapOf(first.connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();

    await expect(media.tracks$.value![0].setEnabled(false)).resolves.toBe(
      false,
    );
    expect(first.participant.setMicrophoneEnabled).toHaveBeenLastCalledWith(
      false,
    );

    const second = fakeConnection();
    connectionMap$.next(mapOf(second.connection));
    await flushPromises();
    // Muted means not created at all, to spare the permission prompt
    expect(second.participant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(media.initialMicrophonePublication$.value.kind).toBe("published");
  });

  it("unpublishes a source, the screen share audio with its video", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();
    await media.publish({ source: "screenShare" });

    await media.unpublish("screenShareAudio");
    expect(participant.setScreenShareEnabled).toHaveBeenLastCalledWith(false);

    await media.unpublish("microphone");
    expect(participant.unpublishTrack).toHaveBeenCalledOnce();
    expect(media.tracks$.value).toEqual([]);
  });

  it("keeps the first failure to publish", async () => {
    const { media, connectionMap$, localTransport$ } = setup();
    const { connection, participant } = fakeConnection();
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    media.setPublishing(true);
    await flushPromises();
    expect(media.publishError$.value).toBeNull();

    const microphone = track(participant, Track.Source.Microphone);
    vi.mocked(microphone.resumeUpstream).mockRejectedValue(
      new Error("no upstream"),
    );
    media.setPublishing(false);
    await flushPromises();
    media.setPublishing(true);
    await flushPromises();

    expect(media.publishError$.value).toBeInstanceOf(
      FailToStartLivekitConnection,
    );
    expect(media.publishError$.value?.message).toContain("no upstream");
  });

  it("plays on the device given, on the current room and the rooms to come", async () => {
    const { media, connectionMap$, localTransport$, audioOutputDeviceId$ } =
      setup();
    await media.setAudioOutputDeviceId("speaker");
    expect(audioOutputDeviceId$.value).toBe("speaker");

    const { connection, room } = fakeConnection();
    connectionMap$.next(mapOf(connection));
    localTransport$.next(localTransport);
    await flushPromises();
    await media.setAudioOutputDeviceId("headset");

    expect(room.switchActiveDevice).toHaveBeenCalledWith(
      "audiooutput",
      "headset",
    );
  });
});

function track(
  participant: LocalParticipant,
  source: Track.Source,
): LocalTrack {
  const t = participant.getTrackPublication(source)?.track;
  if (t === undefined) throw new Error(`No ${source} track`);
  return t;
}

function fakeLocalTrack(source: Track.Source): LocalTrack {
  const state = { isMuted: false, isUpstreamPaused: false };
  const t = {
    ...mockEmitter<LocalTrack>(),
    source,
    get isMuted() {
      return state.isMuted;
    },
    get isUpstreamPaused() {
      return state.isUpstreamPaused;
    },
    attach: vi.fn(),
    detach: vi.fn(),
    mute: vi.fn(async () => {
      state.isMuted = true;
      return Promise.resolve(t);
    }),
    unmute: vi.fn(async () => {
      state.isMuted = false;
      return Promise.resolve(t);
    }),
    pauseUpstream: vi.fn(async () => {
      state.isUpstreamPaused = true;
      return Promise.resolve();
    }),
    resumeUpstream: vi.fn(async () => {
      state.isUpstreamPaused = false;
      return Promise.resolve();
    }),
  };
  return t as unknown as LocalTrack;
}

/**
 * The slice of a local participant the publisher and the local tracks use:
 * enabling a source publishes a fake track at once, muting an existing one
 * mutes it, and the publications map and events are kept as LiveKit would.
 */
function fakeLocalParticipant(): LocalParticipant {
  const emitter = mockEmitter<LocalParticipant>();
  const trackPublications = new Map<string, LocalTrackPublication>();
  let nextSid = 0;

  const getTrackPublication = (
    source: Track.Source,
  ): LocalTrackPublication | undefined =>
    [...trackPublications.values()].find((p) => p.source === source);

  const publish = (source: Track.Source): LocalTrackPublication => {
    const t = fakeLocalTrack(source);
    const publication = {
      track: t,
      source,
      kind:
        source === Track.Source.Microphone
          ? Track.Kind.Audio
          : Track.Kind.Video,
      trackSid: `TR_${nextSid++}`,
      isEncrypted: false,
      isSubscribed: true,
      get isMuted() {
        return t.isMuted;
      },
      mute: t.mute,
      unmute: t.unmute,
      ...mockEmitter(),
    } as unknown as LocalTrackPublication;
    trackPublications.set(publication.trackSid, publication);
    emitter.emit(ParticipantEvent.LocalTrackPublished, publication);
    return publication;
  };
  const unpublish = (publication: LocalTrackPublication): void => {
    trackPublications.delete(publication.trackSid);
    emitter.emit(ParticipantEvent.LocalTrackUnpublished, publication);
  };
  const setEnabled = async (
    source: Track.Source,
    enabled: boolean,
  ): Promise<LocalTrackPublication | undefined> => {
    const existing = getTrackPublication(source);
    if (enabled) {
      if (existing) await existing.unmute();
      return existing ?? publish(source);
    }
    await existing?.mute();
    return existing;
  };

  const participant = {
    ...emitter,
    identity: "@alice:example.org:DEVICE",
    setCaptureAllowed: vi.fn(),
    recoverCapture: vi.fn(async () => {}),
    isLocal: true,
    isSpeaking: false,
    audioLevel: 0,
    trackPublications,
    getTrackPublication,
    setMicrophoneEnabled: vi.fn(async (enabled: boolean) =>
      setEnabled(Track.Source.Microphone, enabled),
    ),
    setCameraEnabled: vi.fn(async (enabled: boolean) =>
      setEnabled(Track.Source.Camera, enabled),
    ),
    setScreenShareEnabled: vi.fn(async (enabled: boolean) => {
      if (enabled) return setEnabled(Track.Source.ScreenShare, true);
      const existing = getTrackPublication(Track.Source.ScreenShare);
      if (existing) unpublish(existing);
      return Promise.resolve(existing);
    }),
    enableCameraAndMicrophone: vi.fn(async () => {
      publish(Track.Source.Microphone);
      publish(Track.Source.Camera);
      return Promise.resolve();
    }),
    unpublishTrack: vi.fn(async (t: LocalTrack) => {
      const publication = [...trackPublications.values()].find(
        (p) => p.track === t,
      );
      if (publication !== undefined) unpublish(publication);
      return Promise.resolve(publication);
    }),
  };
  return participant as unknown as LocalParticipant;
}
