/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  LocalAudioTrack,
  LocalVideoTrack,
  Room,
  Track,
} from "livekit-client";
import { Capture, Stream, sender } from "./capture-fixture.mjs";

let acquire, enumerate, permission, query, visibility;
const tracks = [];
beforeEach(() => {
  acquire = vi.fn();
  enumerate = vi
    .fn()
    .mockResolvedValue([{ kind: "audioinput", deviceId: "fallback" }]);
  permission = new EventTarget();
  permission.state = "granted";
  permission.addEventListener("change", () => permission.onchange?.());
  query = vi.fn().mockResolvedValue(permission);
  vi.stubGlobal("MediaStream", Stream);
  vi.stubGlobal("MediaStreamTrack", Capture);
  vi.stubGlobal("navigator", {
    userAgent: "Mobile",
    mediaDevices: { getUserMedia: acquire, enumerateDevices: enumerate },
    permissions: { query },
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
});
afterEach(() => {
  tracks.splice(0).forEach((t) => {
    t.detach();
    t.stop();
  });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("live-muted interruption control resumes on a real browser unmute", async () => {
  vi.useFakeTimers();
  const fixture = await publishThroughRoom("audio");
  const raw = fixture.track.mediaStreamTrack;
  raw.muted = true;
  raw.dispatchEvent(new Event("mute"));
  await vi.advanceTimersByTimeAsync(5001);
  expect(fixture.primary.track).toBeNull();
  expect(fixture.participant.trackPublications.size).toBe(1);
  expect(raw.readyState).toBe("live");
  raw.muted = false;
  raw.dispatchEvent(new Event("unmute"));
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.primary.track).toBe(raw);
  expect(fixture.track.isUpstreamPaused).toBe(false);
  expect(acquire).not.toHaveBeenCalled();
});

it("live-muted interruption control preserves an independent caller pause", async () => {
  vi.useFakeTimers();
  const fixture = await publishThroughRoom("audio");
  const raw = fixture.track.mediaStreamTrack;
  await fixture.track.pauseUpstream();
  raw.muted = true;
  raw.dispatchEvent(new Event("mute"));
  await vi.advanceTimersByTimeAsync(5001);
  raw.muted = false;
  raw.dispatchEvent(new Event("unmute"));
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.primary.track).toBeNull();
  expect(fixture.track.isUpstreamPaused).toBe(true);
  await fixture.track.resumeUpstream();
  expect(fixture.primary.track).toBe(raw);
});

it("live-muted interruption recovers on an accepted microphone Off then On", async () => {
  vi.useFakeTimers();
  const fixture = await publishThroughRoom("audio");
  fixture.track.stopOnMute = false;
  const raw = fixture.track.mediaStreamTrack;
  raw.muted = true;
  raw.dispatchEvent(new Event("mute"));
  await vi.advanceTimersByTimeAsync(5001);
  expect(fixture.primary.track).toBeNull();
  const replacement = new Capture("audio");
  acquire.mockResolvedValue(new Stream([replacement]));
  await fixture.participant.setMicrophoneEnabled(false);
  await fixture.participant.setMicrophoneEnabled(true);
  expect(acquire).toHaveBeenCalledOnce();
  expect(fixture.primary.track).toBe(replacement);
});

it("live-muted interruption recovers an ordinary microphone on foreground", async () => {
  vi.useFakeTimers();
  const fixture = await publishThroughRoom("audio");
  const raw = fixture.track.mediaStreamTrack;
  raw.muted = true;
  raw.dispatchEvent(new Event("mute"));
  await vi.advanceTimersByTimeAsync(5001);
  expect(fixture.primary.track).toBeNull();
  const replacement = new Capture("audio");
  acquire.mockResolvedValue(new Stream([replacement]));
  foreground();
  await vi.advanceTimersByTimeAsync(0);
  expect(acquire).toHaveBeenCalledOnce();
  expect(fixture.primary.track).toBe(replacement);
});


async function publishThroughRoom(kind) {
  const room = new Room();
  const participant = room.localParticipant;
  const engine = room.engine;
  const source =
    kind === "audio" ? Track.Source.Microphone : Track.Source.Camera;
  const capture = new Capture(kind, { width: 640, height: 360 });
  const track =
    kind === "audio"
      ? new LocalAudioTrack(capture, {}, false)
      : new LocalVideoTrack(capture, {}, false);
  tracks.push(track);
  const primary = sender();
  primary.track = capture;
  primary.replaceTrack.mockImplementation(async (next) => {
    primary.track = next;
    return Promise.resolve();
  });
  Object.defineProperty(engine.client, "currentState", { value: 1 });
  Object.defineProperty(engine, "isClosed", { value: false });
  engine.pcManager = {
    currentState: 0,
    publisher: {
      getTransceivers: () => [{ sender: primary, direction: "sendonly" }],
    },
  };
  engine.addTrack = async (request) =>
    Promise.resolve({
      ...request,
      sid: "public-track",
      codecs: [],
      audioFeatures: [],
    });
  engine.createSender = vi.fn().mockResolvedValue(primary);
  engine.removeTrack = () => {
    primary.track = null;
    return true;
  };
  engine.negotiate = vi.fn().mockResolvedValue(undefined);
  participant.setPermissions({ canPublish: true, canPublishSources: [] });
  await participant.publishTrack(track, { source, simulcast: false });
  return {
    track,
    primary,
    participant,
    end() {
      capture.stop();
      capture.dispatchEvent(new Event("ended"));
    },
  };
}

function foreground() {
  visibility = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  visibility = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
}
