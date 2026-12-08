/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, expect, it, vi } from "vitest";
import { LocalAudioTrack, Room, Track } from "livekit-client";
import { BehaviorSubject } from "rxjs";
import { logger } from "matrix-js-sdk/lib/logger";

import { Publisher } from "./Publisher";
import { createLivekitLocalMedia } from "./LocalMedia";
import { ObservableScope, Epoch } from "../../reactive/ObservableScope";
import { Capture, Stream, sender } from "./capture-fixture.mjs";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ["microphone", "audio", Track.Source.Microphone],
  ["camera", "video", Track.Source.Camera],
])(
  "aborts an unannounced %s startup without muting a later On",
  async (source, kind, sdkSource) => {
    const started = Promise.withResolvers();
    const oldInput = Promise.withResolvers();
    const stale = new Capture(kind, { width: 640, height: 360 });
    const fresh = new Capture(kind, { width: 640, height: 360 });
    const acquire = vi
      .fn()
      .mockImplementationOnce(() => {
        started.resolve();
        return oldInput.promise;
      })
      .mockResolvedValue(new Stream([fresh]));
    vi.stubGlobal("MediaStream", Stream);
    vi.stubGlobal("MediaStreamTrack", Capture);
    vi.stubGlobal("navigator", {
      userAgent: "Mobile",
      mediaDevices: {
        getUserMedia: acquire,
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
      permissions: {
        query: vi
          .fn()
          .mockResolvedValue(
            Object.assign(new EventTarget(), { state: "granted" }),
          ),
      },
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const room = signallingRoom();
    const request = { source };
    const publisher = new Publisher(
      room,
      new Map([[source, { request, enabled: true }]]),
      logger,
    );
    try {
      await publisher.startPublishing();
      const old = new AbortController();
      const first = publisher.recoverCapture(request, old.signal);
      const outcome = first.then(
        () => undefined,
        (error) => error,
      );
      await started.promise;
      expect(
        room.localParticipant.getTrackPublication(sdkSource),
      ).toBeUndefined();
      old.abort();
      const next = publisher.recoverCapture(
        request,
        new AbortController().signal,
      );
      expect(acquire).toHaveBeenCalledTimes(1);
      oldInput.resolve(new Stream([stale]));
      expect(await outcome).toMatchObject({ name: "AbortError" });
      await next;
      expect(acquire).toHaveBeenCalledTimes(2);
      expect(stale.readyState).toBe("ended");
      expect(stale.enabled).toBe(false);
      const publication = room.localParticipant.getTrackPublication(sdkSource);
      expect(publication.isMuted).toBe(false);
      expect(publication.track.sender.track).toBe(fresh);
      expect(fresh.enabled).toBe(true);
      expect(room.engine.createSender).toHaveBeenCalledOnce();
    } finally {
      await publisher.destroy();
    }
  },
);

it("revokes a healthy capture before a late caller-held sender acknowledgement can transmit", async () => {
  const raw = new Capture("audio");
  vi.stubGlobal("MediaStream", Stream);
  vi.stubGlobal("MediaStreamTrack", Capture);
  vi.stubGlobal("navigator", {
    userAgent: "Mobile",
    mediaDevices: {
      getUserMedia: vi.fn().mockResolvedValue(new Stream([raw])),
      enumerateDevices: vi.fn().mockResolvedValue([]),
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const room = signallingRoom();
  const request = { source: "microphone" };
  const publisher = new Publisher(
    room,
    new Map([["microphone", { request, enabled: true }]]),
    logger,
  );
  try {
    await publisher.startPublishing();
    const publication = await publisher.publish(request);
    await publisher.stopPublishing();
    const rtp = publication.track.sender;
    expect(rtp.track).toBeNull();
    const requested = Promise.withResolvers();
    const acknowledge = Promise.withResolvers();
    rtp.replaceTrack.mockImplementationOnce(async (input) => {
      requested.resolve();
      await acknowledge.promise;
      rtp.track = input;
    });
    const resume = publisher.startPublishing(true);
    const attempt = new AbortController();
    const repair = publisher.recoverCapture(request, attempt.signal);
    await requested.promise;
    attempt.abort();
    const enabledAtAbort = raw.enabled;
    acknowledge.resolve();
    await resume;
    const outcome = await repair.then(
      () => "ready",
      (error) => error.name,
    );
    expect(enabledAtAbort).toBe(false);
    expect(outcome).toBe("AbortError");
    expect(rtp.track?.enabled ?? false).toBe(false);
  } finally {
    await publisher.destroy();
  }
});

it.each([true, false])(
  "follows a real permission recovery with latest microphone choice %s",
  async (wanted) => {
    vi.useFakeTimers();
    const next = new Capture("audio");
    const acquire = vi.fn().mockResolvedValue(new Stream([next]));
    const permission = Object.assign(new EventTarget(), { state: "granted" });
    vi.stubGlobal("MediaStream", Stream);
    vi.stubGlobal("MediaStreamTrack", Capture);
    vi.stubGlobal("navigator", {
      userAgent: "Mobile",
      mediaDevices: {
        getUserMedia: acquire,
        enumerateDevices: async () =>
          Promise.resolve([{ kind: "audioinput", deviceId: "primary" }]),
      },
      permissions: { query: vi.fn().mockResolvedValue(permission) },
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const room = signallingRoom();
    const raw = new Capture("audio");
    const track = new LocalAudioTrack(raw, {}, false);
    await room.localParticipant.publishTrack(track, {
      source: Track.Source.Microphone,
      simulcast: false,
    });
    const scope = new ObservableScope();
    const interrupted$ = new BehaviorSubject(false);
    const transport = {
      type: "livekit",
      livekit_service_url: "https://example.org",
    };
    const connection = {
      livekitRoom: room,
      transport,
      serverName: "example.org",
      state$: new BehaviorSubject({
        state: "authenticated",
        livekitState: "connected",
      }),
    };
    const media = createLivekitLocalMedia({
      scope,
      interrupted$,
      connectionMap$: new BehaviorSubject(
        new Epoch({ getConnectionForTransport: () => connection }),
      ),
      localTransport$: new BehaviorSubject({
        transport,
        serverName: "example.org",
      }),
      publish: [{ source: "microphone" }],
      audioOutputDeviceId$: new BehaviorSubject(undefined),
      encryptionSystem: { kind: 0 },
      logger,
    });
    try {
      media.setCaptureIntent({ source: "microphone" }, true);
      media.setPublishing(true);
      await vi.advanceTimersByTimeAsync(0);
      raw.muted = true;
      raw.dispatchEvent(new Event("mute"));
      await vi.advanceTimersByTimeAsync(5001);
      interrupted$.next(true);
      media.setPublishing(false);
      permission.state = "denied";
      interrupted$.next(false);
      media.setPublishing(true);
      expect(media.interruption$.value.kind).toBe("resuming");
      await vi.advanceTimersByTimeAsync(0);
      expect(media.interruption$.value).toEqual({
        kind: "unavailable",
        sources: ["microphone"],
      });
      if (!wanted) media.setCaptureIntent({ source: "microphone" }, false);
      permission.state = "granted";
      permission.dispatchEvent(new Event("change"));
      await vi.advanceTimersByTimeAsync(0);
      expect(acquire).toHaveBeenCalledTimes(wanted ? 1 : 0);
      expect(track.sender.track === next && next.enabled).toBe(wanted);
      expect(media.interruption$.value.kind).toBe("normal");
    } finally {
      scope.end();
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
    }
  },
);

function signallingRoom() {
  const room = new Room();
  const engine = room.engine;
  const senders = [];
  Object.defineProperty(engine.client, "currentState", { value: 1 });
  Object.defineProperty(engine, "isClosed", { value: false });
  engine.pcManager = {
    currentState: 0,
    publisher: {
      getTransceivers: () =>
        senders.map((s) => ({ sender: s, direction: "sendonly" })),
    },
  };
  engine.addTrack = async (request) =>
    Promise.resolve({
      ...request,
      sid: request.cid,
      codecs: [],
      audioFeatures: [],
    });
  engine.createSender = vi.fn(async (track) => {
    const active = sender();
    active.track = track.mediaStreamTrack;
    active.replaceTrack.mockImplementation(async (next) => {
      active.track = next;
      return Promise.resolve();
    });
    senders.push(active);
    return Promise.resolve(active);
  });
  engine.removeTrack = (s) => {
    s.track = null;
    return true;
  };
  engine.negotiate = vi.fn().mockResolvedValue(undefined);
  room.localParticipant.setPermissions({
    canPublish: true,
    canPublishSources: [],
  });
  return room;
}
