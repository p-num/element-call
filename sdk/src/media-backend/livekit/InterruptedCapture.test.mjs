/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocalAudioTrack, LocalVideoTrack, Room, Track } from "livekit-client";
import { Capture, Stream, sender } from "./capture-fixture.mjs";

async function expectRevoked(operation) {
  await expect(operation).rejects.toMatchObject({ name: "AbortError" });
}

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
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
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

it.each(["audio", "video"])(
  "blocks all participant and published %s acquisition entries until release",
  async (kind) => {
    vi.useFakeTimers();
    const fixture = await publishThroughRoom(kind);
    const { participant, track } = fixture;
    await browserMute(fixture);
    participant.setCaptureAllowed(false);
    foreground();
    await vi.advanceTimersByTimeAsync(0);
    await expectRevoked(fixture.setEnabled(true));
    await expectRevoked(track.restartTrack());
    await expectRevoked(participant.createTracks({ audio: true }));
    await expect(participant.enableCameraAndMicrophone()).rejects.toMatchObject(
      { name: "AbortError" },
    );
    await expectRevoked(participant.recoverCapture());
    expect(acquire).not.toHaveBeenCalled();
    participant.setCaptureAllowed(true);
    const next = new Capture(kind, { width: 640, height: 360 });
    acquire.mockResolvedValue(new Stream([next]));
    await participant.recoverCapture(track.source);
    expect(acquire).toHaveBeenCalledOnce();
    expect(fixture.primary.track).toBe(next);
  },
);

it("does not restart either an intentionally muted or a healthy source", async () => {
  const room = roomFixture();
  const mic = await publishThroughRoom("audio", room);
  const camera = await publishThroughRoom("video", room);
  await camera.setEnabled(false);
  await mic.participant.recoverCapture();
  expect(acquire).not.toHaveBeenCalled();
  expect(mic.primary.track).toBe(mic.raw);
  expect(camera.track.isMuted).toBe(true);
});

it("rebinds a healthy capture stranded under a browser hold without acquiring hardware", async () => {
  vi.useFakeTimers();
  const fixture = await publishThroughRoom("audio");
  await browserMute(fixture);
  fixture.raw.muted = false;
  await fixture.participant.recoverCapture();
  expect(fixture.primary.track).toBe(fixture.raw);
  expect(acquire).not.toHaveBeenCalled();
});

it.each(["audio", "video"])(
  "repairs %s while the other source waits for hardware",
  async (kind) => {
    vi.useFakeTimers();
    const room = roomFixture();
    const first = await publishThroughRoom(kind, room);
    const otherKind = kind === "audio" ? "video" : "audio";
    const second = await publishThroughRoom(otherKind, room);
    await browserMute(first);
    await browserMute(second);
    const later = Promise.withResolvers();
    const ready = new Capture(kind, { width: 640, height: 360 });
    const blocked = new Capture(otherKind, { width: 640, height: 360 });
    acquire.mockImplementation(({ audio }) =>
      (audio ? "audio" : "video") === kind
        ? Promise.resolve(new Stream([ready]))
        : later.promise,
    );
    const repair = first.participant.recoverCapture();
    await vi.advanceTimersByTimeAsync(0);
    expect(first.primary.track).toBe(ready);
    expect(first.primary.track.enabled).toBe(true);
    expect(second.primary.track).toBeNull();
    later.resolve(new Stream([blocked]));
    await repair;
    expect(second.primary.track).toBe(blocked);
  },
);

it.each(["audio", "video"])(
  "runs source-specific %s recovery without waking another track",
  async (kind) => {
    vi.useFakeTimers();
    const room = roomFixture();
    const first = await publishThroughRoom(kind, room);
    const other = await publishThroughRoom(
      kind === "video" ? "audio" : "video",
      room,
    );
    await browserMute(first);
    await browserMute(other);
    acquire.mockResolvedValue(
      new Stream([new Capture(kind, { width: 640, height: 360 })]),
    );
    await first.participant.recoverCapture(first.track.source);
    expect(acquire).toHaveBeenCalledOnce();
    expect(other.primary.track).toBeNull();
  },
);

it.each(["permission", "hardware", "processor", "sender"])(
  "withdraws the current repair while %s is held",
  async (boundary) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom("audio");
    await browserMute(f);
    const waiting = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const blocked = () => {
      waiting.resolve();
      return resume.promise;
    };
    const next = new Capture("audio");
    const processed = new Capture("audio");
    acquire.mockResolvedValue(new Stream([next]));
    if (boundary === "permission") query.mockImplementationOnce(blocked);
    if (boundary === "hardware") acquire.mockImplementationOnce(blocked);
    if (boundary === "processor") {
      f.track.processor = {
        async restart() {
          await blocked();
          this.processedTrack = processed;
        },
        destroy: vi.fn().mockResolvedValue(undefined),
      };
    }
    if (boundary === "sender") {
      f.primary.replaceTrack.mockImplementationOnce(async (candidate) => {
        expect(candidate.enabled).toBe(false);
        await blocked();
        f.primary.track = candidate;
      });
    }
    const limited = new AbortController();
    const repair = f.participant.recoverCapture(f.track.source, limited.signal);
    const verdict = expectRevoked(repair);
    await waiting.promise;
    limited.abort();
    if (boundary === "processor" || boundary === "sender") {
      expect(next.enabled).toBe(false);
      expect(next.readyState).toBe("ended");
    }
    resume.resolve(boundary === "permission" ? permission : new Stream([next]));
    await verdict;
    if (boundary === "permission") expect(acquire).not.toHaveBeenCalled();
    else {
      expect(next.readyState).toBe("ended");
      expect(next.enabled).toBe(false);
    }
    if (boundary === "processor") {
      expect(processed.readyState).toBe("ended");
      expect(processed.enabled).toBe(false);
    }
    expect(f.track.mediaStreamTrack).not.toBe(next);
  },
);

it.each(["off", "hold", "unpublish", "replace", "stop"])(
  "ignores a late sender attachment after %s",
  async (reason) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom("audio");
    await browserMute(f);
    const next = new Capture("audio");
    acquire.mockResolvedValue(new Stream([next]));
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    f.primary.replaceTrack.mockImplementationOnce(async (candidate) => {
      entered.resolve();
      await release.promise;
      f.primary.track = candidate;
    });
    const repair = f.participant.recoverCapture().catch(() => undefined);
    await entered.promise;
    expect(next.enabled).toBe(false);
    let canceled;
    if (reason === "off") await f.setEnabled(false);
    if (reason === "hold") f.participant.setCaptureAllowed(false);
    if (reason === "unpublish")
      await f.participant.unpublishTrack(f.track, false);
    if (reason === "replace")
      canceled = f.track.replaceTrack(new Capture("audio"), false);
    if (reason === "stop") f.track.stop();
    expect(next.readyState).toBe("ended");
    release.resolve();
    await Promise.all([repair, canceled]);
    expect(next.enabled).toBe(false);
    expect(f.track.mediaStreamTrack).not.toBe(next);
    if (reason === "off" || reason === "hold") {
      f.participant.setCaptureAllowed(true);
      const healthy = new Capture("audio");
      acquire.mockResolvedValue(new Stream([healthy]));
      await f.setEnabled(true);
      expect(f.primary.track).toBe(healthy);
      expect(healthy.enabled).toBe(true);
    }
  },
);

it.each(["audio", "video"])(
  "applies a newer Off immediately while manual %s On still owns the mute lock",
  async (kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    await browserMute(f);
    await f.setEnabled(false);
    const waiting = Promise.withResolvers();
    const acquireLater = Promise.withResolvers();
    acquire.mockImplementationOnce(() => {
      waiting.resolve();
      return acquireLater.promise;
    });
    const first = f.setEnabled(true);
    const superseded = expectRevoked(first);
    await waiting.promise;
    await f.setEnabled(false);
    expect(f.track.isMuted).toBe(true);
    const late = new Capture(kind, { width: 640, height: 360 });
    const next = new Capture(kind, { width: 640, height: 360 });
    acquire.mockResolvedValue(new Stream([next]));
    const fresh = f.setEnabled(true);
    acquireLater.resolve(new Stream([late]));
    await superseded;
    await fresh;
    expect(f.primary.track).toBe(next);
    expect(late.enabled).toBe(false);
    expect(late.readyState).toBe("ended");
  },
);

it.each(["audio", "video"])(
  "cancels unpublished %s before the browser returns and admits a fresh On",
  async (kind) => {
    const room = roomFixture();
    const participant = room.localParticipant;
    const set = async (on) =>
      kind === "audio"
        ? participant.setMicrophoneEnabled(on)
        : participant.setCameraEnabled(on);
    const entered = Promise.withResolvers();
    const acquired = Promise.withResolvers();
    acquire.mockImplementationOnce(() => {
      entered.resolve();
      return acquired.promise;
    });
    const request = set(true);
    const superseded = expectRevoked(request);
    await entered.promise;
    await set(false);
    expect(room.engine.createSender).not.toHaveBeenCalled();
    const late = new Capture(kind, { width: 640, height: 360 });
    const next = new Capture(kind, { width: 640, height: 360 });
    acquire.mockResolvedValue(new Stream([next]));
    const fresh = set(true);
    acquired.resolve(new Stream([late]));
    await superseded;
    const published = await fresh;
    tracks.push(published.track);
    expect(late.readyState).toBe("ended");
    expect(late.enabled).toBe(false);
    expect(published.track.mediaStreamTrack).toBe(next);
    expect(room.engine.createSender).toHaveBeenCalledOnce();
  },
);

it("rechecks capture admission before the browser's fallback device request", async () => {
  const room = roomFixture();
  const pending = Promise.withResolvers();
  acquire.mockReturnValueOnce(pending.promise);
  const request = room.localParticipant.setCameraEnabled(true, {
    deviceId: "selected",
  });
  const denied = expectRevoked(request);
  await vi.waitFor(() => expect(acquire).toHaveBeenCalledOnce());
  room.localParticipant.setCaptureAllowed(false);
  pending.reject(new DOMException("missing", "OverconstrainedError"));
  await denied;
  expect(acquire).toHaveBeenCalledOnce();
});

it("does not let a previous deadline cancel the next source repair", async () => {
  vi.useFakeTimers();
  const f = await publishThroughRoom("audio");
  const stale = new AbortController();
  await browserMute(f);
  acquire.mockResolvedValueOnce(new Stream([new Capture("audio")]));
  await f.participant.recoverCapture(f.track.source, stale.signal);
  await browserMute({ ...f, raw: f.track.mediaStreamTrack });
  const started = Promise.withResolvers();
  const later = Promise.withResolvers();
  acquire.mockImplementationOnce(() => {
    started.resolve();
    return later.promise;
  });
  const pending = f.participant.recoverCapture(f.track.source);
  await started.promise;
  stale.abort();
  const current = new Capture("audio");
  later.resolve(new Stream([current]));
  await pending;
  expect(f.primary.track).toBe(current);
  expect(current.enabled).toBe(true);
});

it("reports a denied current acquisition and leaves the other source available", async () => {
  vi.useFakeTimers();
  const room = roomFixture();
  const mic = await publishThroughRoom("audio", room);
  const camera = await publishThroughRoom("video", room);
  await browserMute(camera);
  permission.state = "denied";
  await expect(mic.participant.recoverCapture()).rejects.toThrow("camera");
  expect(acquire).not.toHaveBeenCalled();
  expect(camera.primary.track).toBeNull();
  expect(mic.primary.track).toBe(mic.raw);
});

it.each(["audio", "video"])(
  "discards an old %s acquisition even after capture is allowed again on the same publication",
  async (kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    await browserMute(f);
    const entered = Promise.withResolvers();
    const older = Promise.withResolvers();
    const freshEntered = Promise.withResolvers();
    const fresh = Promise.withResolvers();
    acquire
      .mockImplementationOnce(() => {
        entered.resolve();
        return older.promise;
      })
      .mockImplementationOnce(() => {
        freshEntered.resolve();
        return fresh.promise;
      });
    const first = f.participant
      .recoverCapture(f.track.source)
      .catch(() => undefined);
    await entered.promise;
    f.participant.setCaptureAllowed(false);
    f.participant.setCaptureAllowed(true);
    const second = f.participant.recoverCapture(f.track.source);
    await vi.advanceTimersByTimeAsync(0);
    expect(acquire).toHaveBeenCalledOnce();
    const discarded = new Capture(kind, { width: 640, height: 360 });
    older.resolve(new Stream([discarded]));
    await freshEntered.promise;
    expect(discarded.readyState).toBe("ended");
    expect(discarded.enabled).toBe(false);
    expect(f.primary.replaceTrack).not.toHaveBeenCalledWith(discarded);
    const recovered = discarded.clone();
    fresh.resolve(new Stream([recovered]));
    await Promise.all([first, second]);
    expect(f.primary.track).toBe(recovered);
    expect(recovered.enabled).toBe(true);
  },
);

it("coalesces overlapping recovery calls and gives the newer signal cancellation ownership", async () => {
  vi.useFakeTimers();
  const f = await publishThroughRoom("audio");
  await browserMute(f);
  const started = Promise.withResolvers();
  const next = Promise.withResolvers();
  acquire.mockImplementationOnce(() => {
    started.resolve();
    return next.promise;
  });
  const firstSignal = new AbortController();
  const nextSignal = new AbortController();
  const first = f.participant.recoverCapture(
    f.track.source,
    firstSignal.signal,
  );
  const stale = expectRevoked(first);
  await started.promise;
  const second = f.participant.recoverCapture(
    f.track.source,
    nextSignal.signal,
  );
  await vi.advanceTimersByTimeAsync(0);
  firstSignal.abort();
  const candidate = new Capture("audio");
  next.resolve(new Stream([candidate]));
  await Promise.all([stale, second]);
  expect(acquire).toHaveBeenCalledOnce();
  expect(f.primary.track).toBe(candidate);
});

it("retires the sender of a superseded initial publication without announcing it", async () => {
  const room = roomFixture();
  const { localParticipant: participant, engine } = room;
  const started = Promise.withResolvers();
  const negotiated = Promise.withResolvers();
  engine.negotiate.mockImplementationOnce(() => {
    started.resolve();
    return negotiated.promise;
  });
  const announced = vi.fn();
  participant.on("localTrackPublished", announced);
  const raw = new Capture("audio");
  acquire.mockResolvedValue(new Stream([raw]));
  const first = participant.setMicrophoneEnabled(true);
  const ignored = expectRevoked(first);
  await started.promise;
  await participant.setMicrophoneEnabled(false);
  expect(raw.readyState).toBe("ended");
  expect(raw.enabled).toBe(false);
  negotiated.resolve();
  await ignored;
  expect(announced).not.toHaveBeenCalled();
  expect(participant.trackPublications.size).toBe(0);
  const sender = await engine.createSender.mock.results[0].value;
  expect(sender.track).toBeNull();
});

it("keeps the capture hold after a healthy sender fails to rebind", async () => {
  vi.useFakeTimers();
  const f = await publishThroughRoom("audio");
  await browserMute(f);
  f.raw.muted = false;
  f.primary.replaceTrack.mockRejectedValueOnce(new Error("sender unavailable"));
  await expect(f.participant.recoverCapture()).rejects.toThrow(
    "sender unavailable",
  );
  expect(f.track.isUpstreamPaused).toBe(true);
  await f.participant.recoverCapture();
  expect(f.primary.track).toBe(f.raw);
  expect(acquire).not.toHaveBeenCalled();
});

it("invalidates an acquisition when the room closes during automatic capture", async () => {
  vi.useFakeTimers();
  const room = roomFixture();
  const f = await publishThroughRoom("audio", room);
  await browserMute(f);
  const entered = Promise.withResolvers();
  const acquired = Promise.withResolvers();
  acquire.mockImplementationOnce(() => {
    entered.resolve();
    return acquired.promise;
  });
  const result = f.participant.recoverCapture().catch(() => undefined);
  await entered.promise;
  room.engine.emit("closing");
  const stale = new Capture("audio");
  acquired.resolve(new Stream([stale]));
  await result;
  expect(stale.readyState).toBe("ended");
  expect(stale.enabled).toBe(false);
  expect(f.primary.track).toBeNull();
});

it.each(["audio", "video"])(
  "completes %s sender recovery while the other source's sender is held",
  async (kind) => {
    vi.useFakeTimers();
    const room = roomFixture();
    const first = await publishThroughRoom(kind, room);
    const second = await publishThroughRoom(
      kind === "video" ? "audio" : "video",
      room,
    );
    await browserMute(first);
    await browserMute(second);
    const released = Promise.withResolvers();
    const entered = Promise.withResolvers();
    second.primary.replaceTrack.mockImplementationOnce(async (track) => {
      entered.resolve();
      await released.promise;
      second.primary.track = track;
    });
    acquire.mockImplementation(async ({ audio }) =>
      Promise.resolve(
        new Stream([
          new Capture(audio ? "audio" : "video", { width: 640, height: 360 }),
        ]),
      ),
    );
    const repair = first.participant.recoverCapture();
    await entered.promise;
    await vi.advanceTimersByTimeAsync(0);
    expect(first.primary.track).not.toBe(first.raw);
    expect(first.primary.track?.enabled).toBe(true);
    expect(second.primary.track).toBeNull();
    released.resolve();
    await repair;
    expect(second.primary.track?.enabled).toBe(true);
  },
);

it("continues the microphone in a joint camera and microphone request when camera Off wins", async () => {
  const room = roomFixture();
  const { localParticipant: participant } = room;
  const waiting = Promise.withResolvers();
  const complete = Promise.withResolvers();
  acquire.mockImplementationOnce(() => {
    waiting.resolve();
    return complete.promise;
  });
  const result = participant.enableCameraAndMicrophone();
  await waiting.promise;
  await participant.setCameraEnabled(false);
  const camera = new Capture("video", { width: 640, height: 360 });
  const microphone = new Capture("audio");
  complete.resolve(new Stream([camera, microphone]));
  await result;
  const published = participant.getTrackPublication(Track.Source.Microphone);
  tracks.push(published.track);
  expect(published.track.mediaStreamTrack).toBe(microphone);
  expect(participant.getTrackPublication(Track.Source.Camera)).toBeUndefined();
  expect(camera.readyState).toBe("ended");
  expect(camera.enabled).toBe(false);
  expect(acquire).toHaveBeenCalledOnce();
});

it.each(["audio", "video"])(
  "publishes a fresh %s On after revoked joint acquisition without polling",
  async (kind) => {
    vi.useFakeTimers();
    const room = roomFixture();
    const participant = room.localParticipant;
    const source =
      kind === "audio" ? Track.Source.Microphone : Track.Source.Camera;
    const siblingSource =
      kind === "audio" ? Track.Source.Camera : Track.Source.Microphone;
    const set = async (on) =>
      kind === "audio"
        ? participant.setMicrophoneEnabled(on)
        : participant.setCameraEnabled(on);
    const entered = Promise.withResolvers();
    const acquired = Promise.withResolvers();
    const stale = new Capture(kind, { width: 640, height: 360 });
    const sibling = new Capture(kind === "audio" ? "video" : "audio", {
      width: 640,
      height: 360,
    });
    const fresh = new Capture(kind, { width: 640, height: 360 });
    acquire
      .mockImplementationOnce(() => {
        entered.resolve();
        return acquired.promise;
      })
      .mockResolvedValue(new Stream([fresh]));
    const startup = participant.enableCameraAndMicrophone();
    await entered.promise;
    await set(false);
    let completedAt;
    const requestedAt = Date.now();
    const next = set(true).then((publication) => {
      completedAt = Date.now();
      return publication;
    });
    const sameRequest = set(true);
    expect(acquire).toHaveBeenCalledOnce();
    expect(room.engine.createSender).not.toHaveBeenCalled();
    acquired.resolve(new Stream([stale, sibling]));
    await startup;
    tracks.push(participant.getTrackPublication(siblingSource).track);
    await vi.advanceTimersByTimeAsync(10001);
    const publication = await next;
    if (publication?.track) tracks.push(publication.track);
    expect(publication).toBeDefined();
    expect(participant.getTrackPublication(source)).toBe(publication);
    expect(await sameRequest).toBe(publication);
    expect(publication.track.mediaStreamTrack).toBe(fresh);
    expect(
      participant.getTrackPublication(siblingSource).track.mediaStreamTrack,
    ).toBe(sibling);
    expect(stale.readyState).toBe("ended");
    expect(stale.enabled).toBe(false);
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(completedAt).toBe(requestedAt);
  },
);

it.each(["audio", "video"])(
  "does not delay fresh %s On behind the joint sibling's sender",
  async (kind) => {
    vi.useFakeTimers();
    const room = roomFixture();
    const participant = room.localParticipant;
    const source =
      kind === "audio" ? Track.Source.Microphone : Track.Source.Camera;
    const set = async (on) =>
      kind === "audio"
        ? participant.setMicrophoneEnabled(on)
        : participant.setCameraEnabled(on);
    const acquired = Promise.withResolvers();
    const senderEntered = Promise.withResolvers();
    const senderReleased = Promise.withResolvers();
    const createSender = room.engine.createSender.getMockImplementation();
    room.engine.createSender.mockImplementation(async (track) => {
      if (track.kind !== kind) {
        senderEntered.resolve();
        await senderReleased.promise;
      }
      return createSender(track);
    });
    const stale = new Capture(kind, { width: 640, height: 360 });
    const sibling = new Capture(kind === "audio" ? "video" : "audio", {
      width: 640,
      height: 360,
    });
    const fresh = new Capture(kind, { width: 640, height: 360 });
    acquire
      .mockReturnValueOnce(acquired.promise)
      .mockResolvedValue(new Stream([fresh]));
    const startup = participant.enableCameraAndMicrophone();
    await set(false);
    const next = set(true);
    expect(acquire).toHaveBeenCalledOnce();
    acquired.resolve(new Stream([stale, sibling]));
    await senderEntered.promise;
    await vi.advanceTimersByTimeAsync(0);
    const whileSiblingHeld = participant.getTrackPublication(source);
    senderReleased.resolve();
    await startup;
    await vi.advanceTimersByTimeAsync(10001);
    await next;
    tracks.push(
      ...[...participant.trackPublications.values()].map((p) => p.track),
    );
    expect(whileSiblingHeld?.track.mediaStreamTrack).toBe(fresh);
    expect(stale.readyState).toBe("ended");
    expect(stale.enabled).toBe(false);
    expect(acquire).toHaveBeenCalledTimes(2);
  },
);

it.each(["audio", "video"])(
  "keeps the latest %s Off when an intermediate On waits for joint acquisition",
  async (kind) => {
    vi.useFakeTimers();
    const room = roomFixture();
    const participant = room.localParticipant;
    const source =
      kind === "audio" ? Track.Source.Microphone : Track.Source.Camera;
    const siblingSource =
      kind === "audio" ? Track.Source.Camera : Track.Source.Microphone;
    const set = async (on) =>
      kind === "audio"
        ? participant.setMicrophoneEnabled(on)
        : participant.setCameraEnabled(on);
    const acquired = Promise.withResolvers();
    acquire.mockReturnValueOnce(acquired.promise);
    const startup = participant.enableCameraAndMicrophone();
    await set(false);
    const superseded = expectRevoked(set(true));
    await set(false);
    const camera = new Capture("video", { width: 640, height: 360 });
    const microphone = new Capture("audio");
    acquired.resolve(new Stream([camera, microphone]));
    await startup;
    await vi.advanceTimersByTimeAsync(0);
    await superseded;
    const sibling = participant.getTrackPublication(siblingSource);
    tracks.push(sibling.track);
    expect(participant.getTrackPublication(source)).toBeUndefined();
    expect((kind === "audio" ? microphone : camera).readyState).toBe("ended");
    expect(sibling.track.mediaStreamTrack.enabled).toBe(true);
    expect(acquire).toHaveBeenCalledOnce();
  },
);

it.each(["audio", "video"])(
  "admits fresh %s On after a hold revokes both sources of joint acquisition",
  async (kind) => {
    vi.useFakeTimers();
    const room = roomFixture();
    const participant = room.localParticipant;
    const source =
      kind === "audio" ? Track.Source.Microphone : Track.Source.Camera;
    const acquired = Promise.withResolvers();
    const camera = new Capture("video", { width: 640, height: 360 });
    const microphone = new Capture("audio");
    const fresh = new Capture(kind, { width: 640, height: 360 });
    acquire
      .mockReturnValueOnce(acquired.promise)
      .mockResolvedValue(new Stream([fresh]));
    const startup = expectRevoked(participant.enableCameraAndMicrophone());
    participant.setCaptureAllowed(false);
    participant.setCaptureAllowed(true);
    const next =
      kind === "audio"
        ? participant.setMicrophoneEnabled(true)
        : participant.setCameraEnabled(true);
    expect(acquire).toHaveBeenCalledOnce();
    acquired.resolve(new Stream([camera, microphone]));
    await startup;
    await vi.advanceTimersByTimeAsync(0);
    const publication = participant.getTrackPublication(source);
    await vi.advanceTimersByTimeAsync(10001);
    await next;
    if (publication?.track) tracks.push(publication.track);
    expect(publication?.track.mediaStreamTrack).toBe(fresh);
    expect(camera.readyState).toBe("ended");
    expect(microphone.readyState).toBe("ended");
    expect(camera.enabled).toBe(false);
    expect(microphone.enabled).toBe(false);
    expect(participant.trackPublications.size).toBe(1);
    expect(acquire).toHaveBeenCalledTimes(2);
  },
);

it.each(["audio", "video"])(
  "waits for revoked joint %s sender work before a fresh acquisition",
  async (kind) => {
    vi.useFakeTimers();
    const room = roomFixture();
    const participant = room.localParticipant;
    const source =
      kind === "audio" ? Track.Source.Microphone : Track.Source.Camera;
    const siblingSource =
      kind === "audio" ? Track.Source.Camera : Track.Source.Microphone;
    const set = async (on) =>
      kind === "audio"
        ? participant.setMicrophoneEnabled(on)
        : participant.setCameraEnabled(on);
    const senderEntered = Promise.withResolvers();
    const senderReleased = Promise.withResolvers();
    const stale = new Capture(kind, { width: 640, height: 360 });
    const sibling = new Capture(kind === "audio" ? "video" : "audio", {
      width: 640,
      height: 360,
    });
    const fresh = new Capture(kind, { width: 640, height: 360 });
    const createSender = room.engine.createSender.getMockImplementation();
    room.engine.createSender.mockImplementation(async (track) => {
      if (track.mediaStreamTrack === stale) {
        senderEntered.resolve();
        await senderReleased.promise;
      }
      return createSender(track);
    });
    acquire
      .mockResolvedValueOnce(new Stream([stale, sibling]))
      .mockResolvedValue(new Stream([fresh]));
    const startup = expectRevoked(participant.enableCameraAndMicrophone());
    await senderEntered.promise;
    await set(false);
    const next = set(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(acquire).toHaveBeenCalledOnce();
    expect(stale.readyState).toBe("ended");
    expect(stale.enabled).toBe(false);
    expect(
      participant.getTrackPublication(siblingSource)?.track.mediaStreamTrack,
    ).toBe(sibling);
    senderReleased.resolve();
    await startup;
    await vi.advanceTimersByTimeAsync(0);
    const publication = participant.getTrackPublication(source);
    await vi.advanceTimersByTimeAsync(10001);
    await next;
    tracks.push(
      ...[...participant.trackPublications.values()].map((p) => p.track),
    );
    expect(publication?.track.mediaStreamTrack).toBe(fresh);
    expect(
      participant.getTrackPublication(siblingSource).track.mediaStreamTrack,
    ).toBe(sibling);
    expect(acquire).toHaveBeenCalledTimes(2);
  },
);

it("keeps a permission change and foreground wake dormant during native hold", async () => {
  vi.useFakeTimers();
  const f = await publishThroughRoom("audio");
  permission.state = "denied";
  f.raw.stop();
  f.raw.dispatchEvent(new Event("ended"));
  await vi.advanceTimersByTimeAsync(0);
  expect(query).toHaveBeenCalled();
  f.participant.setCaptureAllowed(false);
  permission.state = "granted";
  permission.dispatchEvent(new Event("change"));
  foreground();
  await vi.advanceTimersByTimeAsync(3000);
  expect(acquire).not.toHaveBeenCalled();
  f.participant.setCaptureAllowed(true);
  const healthy = new Capture("audio");
  acquire.mockResolvedValue(new Stream([healthy]));
  await f.participant.recoverCapture();
  expect(f.primary.track).toBe(healthy);
});

it("keeps a browser-muted replacement out of the sender and reports unavailability", async () => {
  vi.useFakeTimers();
  const f = await publishThroughRoom("audio");
  await browserMute(f);
  const unavailable = new Capture("audio");
  unavailable.muted = true;
  acquire.mockResolvedValueOnce(new Stream([unavailable]));
  await expect(f.participant.recoverCapture()).rejects.toThrow("microphone");
  expect(unavailable.readyState).toBe("ended");
  expect(f.primary.track).toBeNull();
  expect(f.track.isUpstreamPaused).toBe(true);
});

it("leaves a healthy caller pause in place through native hold and release", async () => {
  const f = await publishThroughRoom("audio");
  await f.track.pauseUpstream();
  f.participant.setCaptureAllowed(false);
  expect(f.raw.enabled).toBe(false);
  f.participant.setCaptureAllowed(true);
  await f.participant.recoverCapture();
  expect(acquire).not.toHaveBeenCalled();
  expect(f.primary.track).toBeNull();
  await f.track.resumeUpstream();
  expect(f.primary.track).toBe(f.raw);
  expect(f.raw.enabled).toBe(true);
});

it("refuses new hardware work after engine Closing while publication cleanup is still held", async () => {
  vi.useFakeTimers();
  const room = roomFixture();
  const f = await publishThroughRoom("audio", room);
  await browserMute(f);
  const cleanupEntered = Promise.withResolvers();
  const cleanupDone = Promise.withResolvers();
  room.engine.cleanupPeerConnections = async () => {
    cleanupEntered.resolve();
    await cleanupDone.promise;
  };
  const closing = room.engine.close();
  await cleanupEntered.promise;
  try {
    expect(f.participant.getTrackPublication(f.track.source).track).toBe(
      f.track,
    );
    acquire.mockResolvedValue(new Stream([new Capture("audio")]));
    foreground();
    await vi.advanceTimersByTimeAsync(0);
    expect(acquire).not.toHaveBeenCalled();
    await expectRevoked(f.participant.recoverCapture());
    await expectRevoked(f.setEnabled(true));
    expect(acquire).not.toHaveBeenCalled();
  } finally {
    cleanupDone.resolve();
    await closing;
  }
});

it("a late Closing event from a replaced engine cannot revoke the successor's acquisition", async () => {
  const old = roomFixture();
  const next = roomFixture();
  const participant = old.localParticipant;
  const firstEntered = Promise.withResolvers();
  const firstResult = Promise.withResolvers();
  const nextEntered = Promise.withResolvers();
  const nextResult = Promise.withResolvers();
  acquire
    .mockImplementationOnce(() => {
      firstEntered.resolve();
      return firstResult.promise;
    })
    .mockImplementationOnce(() => {
      nextEntered.resolve();
      return nextResult.promise;
    });
  const first = participant.setMicrophoneEnabled(true);
  const revoked = expectRevoked(first);
  await firstEntered.promise;
  participant.setupEngine(next.engine);
  const replacement = participant.setMicrophoneEnabled(true);
  const former = new Capture("audio");
  firstResult.resolve(new Stream([former]));
  await nextEntered.promise;
  await revoked;
  expect(former.enabled).toBe(false);
  expect(former.readyState).toBe("ended");
  old.engine.emit("closing");
  const current = new Capture("audio");
  nextResult.resolve(new Stream([current]));
  const publication = await replacement;
  tracks.push(publication.track);
  expect(publication.track.sender.track).toBe(current);
  expect(current.enabled).toBe(true);
  expect(old.engine.createSender).not.toHaveBeenCalled();
});

it("distinguishes browser source events, sender decisions, capture admission and interrupted work in local debug logs", async () => {
  vi.useFakeTimers();
  const f = await publishThroughRoom("audio");
  const sourceLog = vi.spyOn(f.track.log, "debug");
  const participantLog = vi.spyOn(f.participant.log, "debug");
  await browserMute(f);
  expect(sourceLog).toHaveBeenCalledWith(
    "capture source event",
    expect.objectContaining({
      event: "mute",
      browserMuted: true,
      readyState: "live",
    }),
  );
  expect(sourceLog).toHaveBeenCalledWith(
    "upstream sender change completed",
    expect.objectContaining({
      reason: "capture",
      paused: true,
      senderAction: "detach",
      senderAttached: false,
    }),
  );
  await f.track.pauseUpstream();
  expect(sourceLog).toHaveBeenCalledWith(
    "upstream hold changed",
    expect.objectContaining({ reason: "caller", senderAction: "unchanged" }),
  );
  f.raw.muted = false;
  f.raw.dispatchEvent(new Event("unmute"));
  await vi.advanceTimersByTimeAsync(0);
  expect(sourceLog).toHaveBeenCalledWith(
    "capture source event",
    expect.objectContaining({ event: "unmute", browserMuted: false }),
  );
  await f.track.resumeUpstream();
  expect(sourceLog).toHaveBeenCalledWith(
    "upstream sender change completed",
    expect.objectContaining({
      reason: "caller",
      paused: false,
      senderAction: "attach",
      senderAttached: true,
    }),
  );
  f.participant.setCaptureAllowed(false);
  expect(participantLog).toHaveBeenCalledWith("capture admission changed", {
    allowed: false,
    interruptionAllowsCapture: false,
    engineRetired: false,
  });
  f.participant.setCaptureAllowed(true);
  await browserMute(f);
  acquire.mockResolvedValue(new Stream([new Capture("audio")]));
  await f.participant.recoverCapture();
  expect(sourceLog).toHaveBeenCalledWith(
    "capture recovery started",
    expect.objectContaining({ captureGeneration: expect.any(Number) }),
  );
  expect(sourceLog).toHaveBeenCalledWith(
    "capture sender replacement completed",
    expect.objectContaining({
      reason: "capture restart",
      currentSender: true,
      currentRequest: true,
      senderAttached: true,
    }),
  );
  expect(sourceLog).toHaveBeenCalledWith(
    "capture recovery finished",
    expect.objectContaining({ sourceChanged: true, needsRepair: false }),
  );
  const current = f.track.mediaStreamTrack;
  const started = Promise.withResolvers();
  const later = Promise.withResolvers();
  acquire.mockImplementationOnce(() => {
    started.resolve();
    return later.promise;
  });
  current.stop();
  current.dispatchEvent(new Event("ended"));
  await started.promise;
  expect(sourceLog).toHaveBeenCalledWith(
    "capture source event",
    expect.objectContaining({ event: "ended", readyState: "ended" }),
  );
  await f.setEnabled(false);
  expect(sourceLog).toHaveBeenCalledWith(
    "capture request revoked",
    expect.objectContaining({ reason: "track muted" }),
  );
  later.resolve(new Stream([new Capture("audio")]));
  await vi.advanceTimersByTimeAsync(0);
  expect(sourceLog).toHaveBeenCalledWith(
    "discarding capture candidates",
    expect.objectContaining({ count: 1 }),
  );
});

it.each(["audio", "video"])(
  "rejects a blocked %s unmute before its earlier unmute releases the lock",
  async (kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    await browserMute(f);
    await f.setEnabled(false);
    const started = Promise.withResolvers();
    const result = Promise.withResolvers();
    acquire.mockImplementationOnce(() => {
      started.resolve();
      return result.promise;
    });
    const first = f.setEnabled(true);
    const revoked = expectRevoked(first);
    await started.promise;
    f.participant.setCaptureAllowed(false);
    await expectRevoked(f.track.unmute());
    expect(acquire).toHaveBeenCalledOnce();
    result.resolve(
      new Stream([new Capture(kind, { width: 640, height: 360 })]),
    );
    await revoked;
  },
);

it.each(["audio", "video"])(
  "healthy rebind revokes %s before an awaited upstream lock",
  async (kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    await browserMute(f);
    f.raw.muted = false;
    const unlock = await f.track.pauseUpstreamLock.lock();
    f.primary.replaceTrack.mockClear();
    const controller = new AbortController();
    const repair = f.participant.recoverCapture(
      f.track.source,
      controller.signal,
    );
    const outcome = repair.then(
      () => "ready",
      (error) => error.name,
    );
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    const enabledAtAbort = f.raw.enabled;
    unlock();
    expect(await outcome).toBe("AbortError");
    expect(enabledAtAbort).toBe(false);
    expect(f.primary.replaceTrack).not.toHaveBeenCalled();
    expect(f.primary.track).toBeNull();
    expect(f.track.isUpstreamPaused).toBe(true);
    expect(acquire).not.toHaveBeenCalled();
  },
);

it.each(["audio", "video"])(
  "healthy rebind revokes current %s raw and processed output during sender acknowledgement",
  async (kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    await browserMute(f);
    f.raw.muted = false;
    const processed = new Capture(kind, { width: 640, height: 360 });
    f.track.processor = {
      processedTrack: processed,
      destroy: vi.fn().mockResolvedValue(),
    };
    const entered = Promise.withResolvers();
    const acknowledge = Promise.withResolvers();
    f.primary.replaceTrack.mockImplementationOnce(async (input) => {
      entered.resolve();
      await acknowledge.promise;
      f.primary.track = input;
    });
    const resumed = vi.fn();
    f.track.on("upstreamResumed", resumed);
    const controller = new AbortController();
    const repair = f.participant.recoverCapture(
      f.track.source,
      controller.signal,
    );
    const outcome = repair.then(
      () => "ready",
      (error) => error.name,
    );
    await entered.promise;
    controller.abort();
    const enabledAtAbort = [f.raw.enabled, processed.enabled];
    acknowledge.resolve();
    expect(await outcome).toBe("AbortError");
    expect(enabledAtAbort).toEqual([false, false]);
    expect(f.primary.track).toBe(processed);
    expect(f.primary.track.enabled).toBe(false);
    expect(f.track.isUpstreamPaused).toBe(true);
    expect(resumed).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
  },
);

it.each(["audio", "video"])(
  "healthy rebind retains newer %s Off through late acknowledgement and a fresh On",
  async (kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    await browserMute(f);
    f.raw.muted = false;
    const entered = Promise.withResolvers();
    const acknowledge = Promise.withResolvers();
    f.primary.replaceTrack.mockImplementationOnce(async (input) => {
      entered.resolve();
      await acknowledge.promise;
      f.primary.track = input;
    });
    const repair = f.participant.recoverCapture(f.track.source);
    const outcome = repair.then(
      () => "ready",
      (error) => error.name,
    );
    await entered.promise;
    await f.setEnabled(false);
    const enabledAtOff = f.raw.enabled;
    acknowledge.resolve();
    expect(await outcome).not.toBe("ready");
    expect(enabledAtOff).toBe(false);
    expect(f.track.isMuted).toBe(true);
    expect(f.primary.track.enabled).toBe(false);
    expect(f.track.isUpstreamPaused).toBe(true);
    const next = new Capture(kind, { width: 640, height: 360 });
    acquire.mockResolvedValue(new Stream([next]));
    await f.setEnabled(true);
    expect(f.primary.track).toBe(kind === "audio" ? f.raw : next);
    expect(f.primary.track.enabled).toBe(true);
    expect(f.track.isMuted).toBe(false);
    expect(f.track.isUpstreamPaused).toBe(false);
  },
);

it.each(["audio", "video"])(
  "healthy rebind keeps %s admission revocation after release until fresh recovery",
  async (kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    await browserMute(f);
    f.raw.muted = false;
    const entered = Promise.withResolvers();
    const acknowledge = Promise.withResolvers();
    f.primary.replaceTrack.mockImplementationOnce(async (input) => {
      entered.resolve();
      await acknowledge.promise;
      f.primary.track = input;
    });
    const repair = f.participant.recoverCapture(f.track.source);
    const outcome = repair.then(
      () => "ready",
      (error) => error.name,
    );
    await entered.promise;
    f.participant.setCaptureAllowed(false);
    expect(f.raw.enabled).toBe(false);
    f.participant.setCaptureAllowed(true);
    acknowledge.resolve();
    expect(await outcome).not.toBe("ready");
    expect(f.primary.track.enabled).toBe(false);
    expect(f.track.isUpstreamPaused).toBe(true);
    await f.participant.recoverCapture(f.track.source);
    expect(f.primary.track).toBe(f.raw);
    expect(f.raw.enabled).toBe(true);
    expect(f.track.isUpstreamPaused).toBe(false);
    expect(acquire).not.toHaveBeenCalled();
  },
);

it.each(["audio", "video"])(
  "healthy rebind keeps an independent caller hold through %s cancellation and recovery",
  async (kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    await browserMute(f);
    await f.track.pauseUpstream();
    f.raw.muted = false;
    const unlock = await f.track.pauseUpstreamLock.lock();
    const controller = new AbortController();
    const repair = f.participant.recoverCapture(
      f.track.source,
      controller.signal,
    );
    const outcome = repair.then(
      () => "ready",
      (error) => error.name,
    );
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    const enabledAtAbort = f.raw.enabled;
    unlock();
    expect(await outcome).toBe("AbortError");
    expect(enabledAtAbort).toBe(false);
    expect(f.track.isUpstreamPaused).toBe(true);
    await f.participant.recoverCapture(f.track.source);
    expect(f.raw.enabled).toBe(true);
    expect(f.primary.track).toBeNull();
    expect(f.track.isUpstreamPaused).toBe(true);
    await f.track.resumeUpstream();
    expect(f.primary.track).toBe(f.raw);
    expect(f.track.isUpstreamPaused).toBe(false);
    expect(acquire).not.toHaveBeenCalled();
  },
);

it.each(["audio", "video"])(
  "healthy rebind transfers %s cancellation to the current signal while preserving old deadline isolation",
  async (kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    await browserMute(f);
    f.raw.muted = false;
    const entered = Promise.withResolvers();
    const acknowledge = Promise.withResolvers();
    f.primary.replaceTrack.mockImplementationOnce(async (input) => {
      entered.resolve();
      await acknowledge.promise;
      f.primary.track = input;
    });
    const old = new AbortController();
    const current = new AbortController();
    const first = f.participant.recoverCapture(f.track.source, old.signal);
    const stale = expectRevoked(first);
    await entered.promise;
    const second = f.participant.recoverCapture(f.track.source, current.signal);
    await vi.advanceTimersByTimeAsync(0);
    old.abort();
    expect(f.raw.enabled).toBe(true);
    acknowledge.resolve();
    await Promise.all([stale, second]);
    expect(f.primary.track).toBe(f.raw);
    expect(f.raw.enabled).toBe(true);
    expect(f.track.isUpstreamPaused).toBe(false);
    expect(acquire).not.toHaveBeenCalled();
    current.abort();
    expect(f.raw.enabled).toBe(true);
  },
);

it.each(["audio", "video"])(
  "healthy rebind resumes %s without another acquisition and retains an independent caller hold",
  async (kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    await browserMute(f);
    await f.track.pauseUpstream();
    f.raw.muted = false;
    await f.participant.recoverCapture(f.track.source);
    expect(f.raw.enabled).toBe(true);
    expect(f.primary.track).toBeNull();
    expect(f.track.isUpstreamPaused).toBe(true);
    await f.track.resumeUpstream();
    expect(f.primary.track).toBe(f.raw);
    expect(f.track.isUpstreamPaused).toBe(false);
    expect(acquire).not.toHaveBeenCalled();
  },
);

it.each(["audio", "video"])(
  "healthy rebind keeps a queued %s browser unmute from escaping operation cancellation",
  async (kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    await browserMute(f);
    f.raw.muted = false;
    const entered = Promise.withResolvers();
    const acknowledge = Promise.withResolvers();
    f.primary.replaceTrack.mockImplementationOnce(async (input) => {
      entered.resolve();
      await acknowledge.promise;
      f.primary.track = input;
    });
    const controller = new AbortController();
    const repair = f.participant.recoverCapture(
      f.track.source,
      controller.signal,
    );
    const outcome = repair.then(
      () => "ready",
      (error) => error.name,
    );
    await entered.promise;
    f.raw.dispatchEvent(new Event("unmute"));
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    acknowledge.resolve();
    expect(await outcome).toBe("AbortError");
    await vi.advanceTimersByTimeAsync(0);
    expect(f.raw.enabled).toBe(false);
    expect(f.primary.track.enabled).toBe(false);
    expect(f.track.isUpstreamPaused).toBe(true);
    expect(acquire).not.toHaveBeenCalled();
  },
);

it("healthy rebind revokes a camera backup sender during its late acknowledgement", async () => {
  vi.useFakeTimers();
  const f = await publishThroughRoom("video");
  const sc = f.track.addSimulcastTrack("h264");
  const backup = sender();
  sc.sender = backup;
  backup.track = sc.mediaStreamTrack;
  backup.replaceTrack.mockImplementation(async (input) => {
    backup.track = input;
    return Promise.resolve();
  });
  await browserMute(f);
  f.raw.muted = false;
  const entered = Promise.withResolvers();
  const acknowledge = Promise.withResolvers();
  backup.replaceTrack.mockImplementationOnce(async (input) => {
    entered.resolve();
    await acknowledge.promise;
    backup.track = input;
  });
  const controller = new AbortController();
  const repair = f.participant.recoverCapture(
    f.track.source,
    controller.signal,
  );
  const outcome = repair.then(
    () => "ready",
    (error) => error.name,
  );
  await entered.promise;
  controller.abort();
  const enabledAtAbort = [f.raw.enabled, sc.mediaStreamTrack.enabled];
  acknowledge.resolve();
  expect(await outcome).toBe("AbortError");
  expect(enabledAtAbort).toEqual([false, false]);
  expect(f.primary.track.enabled).toBe(false);
  expect(backup.track.enabled).toBe(false);
  expect(f.track.isUpstreamPaused).toBe(true);
  expect(acquire).not.toHaveBeenCalled();
  await f.participant.recoverCapture(f.track.source);
  expect(f.primary.track.enabled).toBe(true);
  expect(backup.track.enabled).toBe(true);
  expect(f.track.isUpstreamPaused).toBe(false);
  expect(acquire).not.toHaveBeenCalled();
});

it.each(["audio", "video"])(
  "healthy rebind preserves fresh %s On queued behind a canceled sender acknowledgement",
  async (kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    await browserMute(f);
    f.raw.muted = false;
    const firstEntered = Promise.withResolvers();
    const firstAck = Promise.withResolvers();
    const nextEntered = Promise.withResolvers();
    const nextAck = Promise.withResolvers();
    f.primary.replaceTrack
      .mockImplementationOnce(async (input) => {
        firstEntered.resolve();
        await firstAck.promise;
        f.primary.track = input;
      })
      .mockImplementationOnce(async (input) => {
        nextEntered.resolve();
        await nextAck.promise;
        f.primary.track = input;
      });
    const controller = new AbortController();
    const repair = f.participant.recoverCapture(
      f.track.source,
      controller.signal,
    );
    const stale = expectRevoked(repair);
    await firstEntered.promise;
    controller.abort();
    const fresh = f.setEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.raw.enabled).toBe(false);
    firstAck.resolve();
    await nextEntered.promise;
    await stale;
    expect(f.raw.enabled).toBe(false);
    expect(f.track.isUpstreamPaused).toBe(true);
    nextAck.resolve();
    expect(await fresh).toBeDefined();
    expect(f.primary.track).toBe(f.raw);
    expect(f.raw.enabled).toBe(true);
    expect(f.track.isUpstreamPaused).toBe(false);
    expect(acquire).not.toHaveBeenCalled();
  },
);

it.each(["iPhone", "iPad"])(
  "awaits the bounded Apple-mobile NotReadableError retry when browser-muted capture restarts on %s",
  async (platform) => {
    vi.useFakeTimers();
    navigator.userAgent =
      platform === "iPad"
        ? "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15"
        : "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/23A";
    navigator.maxTouchPoints = 5;
    const f = await publishThroughRoom("audio");
    await browserMute(f);
    expect(f.raw.readyState).toBe("live");
    expect(f.raw.muted).toBe(true);

    const healthy = new Capture("audio");
    acquire
      .mockRejectedValueOnce(new DOMException("busy", "NotReadableError"))
      .mockRejectedValueOnce(new DOMException("busy", "NotReadableError"))
      .mockResolvedValueOnce(new Stream([healthy]));

    let settled = false;
    const controller = new AbortController();
    const repair = f.participant
      .recoverCapture(Track.Source.Microphone, controller.signal)
      .finally(() => {
        settled = true;
      });

    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    expect(acquire).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);
    await repair;
    expect(settled).toBe(true);
    expect(acquire).toHaveBeenCalledTimes(3);
    expect(f.primary.track).toBe(healthy);
    expect(f.track.mediaStreamTrack).toBe(healthy);
    expect(f.track.needsCaptureRepair).toBe(false);
  },
);

it("reports TrackInvalidError only after the bounded Apple-mobile NotReadableError retry also fails", async () => {
  vi.useFakeTimers();
  navigator.userAgent =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/23A";
  navigator.maxTouchPoints = 5;
  const f = await publishThroughRoom("audio");
  await browserMute(f);

  acquire.mockRejectedValue(new DOMException("still busy", "NotReadableError"));

  let outcome;
  const controller = new AbortController();
  const repair = f.participant
    .recoverCapture(Track.Source.Microphone, controller.signal)
    .then(
      () => {
        outcome = "resolved";
      },
      (error) => {
        outcome = error;
      },
    );

  await vi.advanceTimersByTimeAsync(999);
  expect(outcome).toBeUndefined();
  expect(acquire).toHaveBeenCalledTimes(2);

  await vi.advanceTimersByTimeAsync(1);
  await repair;
  expect(acquire).toHaveBeenCalledTimes(4);
  expect(outcome).toBeInstanceOf(Error);
  expect(outcome.message).toContain("microphone");
});

it("aborts immediately during the bounded Apple-mobile retry wait", async () => {
  vi.useFakeTimers();
  navigator.userAgent =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/23A";
  navigator.maxTouchPoints = 5;
  const f = await publishThroughRoom("audio");
  await browserMute(f);

  acquire.mockRejectedValue(new DOMException("busy", "NotReadableError"));

  const controller = new AbortController();
  const repair = f.participant.recoverCapture(
    Track.Source.Microphone,
    controller.signal,
  );
  const revoked = expectRevoked(repair);

  await vi.advanceTimersByTimeAsync(300);
  expect(acquire).toHaveBeenCalledTimes(2);
  controller.abort();
  await revoked;

  await vi.advanceTimersByTimeAsync(3000);
  expect(acquire).toHaveBeenCalledTimes(2);
});

it.each([
  ["iPhone", "audio"],
  ["iPad", "audio"],
  ["iPhone", "video"],
  ["iPad", "video"],
])(
  "awaits the bounded Apple-mobile retry on %s when restarted %s capture is browser-muted",
  async (platform, kind) => {
    vi.useFakeTimers();
    const f = await publishThroughRoom(kind);
    navigator.userAgent =
      platform === "iPad"
        ? "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15"
        : "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/23A";
    navigator.maxTouchPoints = 5;
    await browserMute(f);

    const mutedAttempts = kind === "audio" ? 2 : 1;
    const mutedCaptures = Array.from({ length: mutedAttempts }, () => {
      const muted = new Capture(kind, { width: 640, height: 360 });
      muted.muted = true;
      return muted;
    });
    const healthy = new Capture(kind, { width: 640, height: 360 });
    for (const muted of mutedCaptures)
      acquire.mockResolvedValueOnce(new Stream([muted]));
    acquire.mockResolvedValueOnce(new Stream([healthy]));

    let settled = false;
    const controller = new AbortController();
    const repair = f.participant
      .recoverCapture(f.track.source, controller.signal)
      .finally(() => {
        settled = true;
      });

    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    expect(acquire).toHaveBeenCalledTimes(mutedAttempts);

    await vi.advanceTimersByTimeAsync(1);
    if (kind === "video") {
      // jsdom does not fire video loadeddata, so advance past waitForFirstVideoFrame.
      await vi.advanceTimersByTimeAsync(1000);
    }
    await repair;
    expect(settled).toBe(true);
    expect(acquire).toHaveBeenCalledTimes(mutedAttempts + 1);
    for (const muted of mutedCaptures) expect(muted.readyState).toBe("ended");
    expect(f.primary.track).toBe(healthy);
    expect(f.track.mediaStreamTrack).toBe(healthy);
    expect(f.track.needsCaptureRepair).toBe(false);
  },
);

it("reports TrackInvalidError only after the bounded Apple-mobile retry after a browser-muted capture also fails", async () => {
  vi.useFakeTimers();
  const f = await publishThroughRoom("video");
  navigator.userAgent =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/23A";
  navigator.maxTouchPoints = 5;
  await browserMute(f);

  acquire.mockImplementation(async () => {
    const muted = new Capture("video", { width: 640, height: 360 });
    muted.muted = true;
    return Promise.resolve(new Stream([muted]));
  });

  let outcome;
  const controller = new AbortController();
  const repair = f.participant
    .recoverCapture(Track.Source.Camera, controller.signal)
    .then(
      () => {
        outcome = "resolved";
      },
      (error) => {
        outcome = error;
      },
    );

  await vi.advanceTimersByTimeAsync(999);
  expect(outcome).toBeUndefined();
  expect(acquire).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(1);
  await repair;
  expect(acquire).toHaveBeenCalledTimes(2);
  expect(outcome).toBeInstanceOf(Error);
  expect(outcome.message).toContain("camera");
});

it("aborts immediately during the bounded Apple-mobile retry wait after a browser-muted capture", async () => {
  vi.useFakeTimers();
  const f = await publishThroughRoom("video");
  navigator.userAgent =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/23A";
  navigator.maxTouchPoints = 5;
  await browserMute(f);

  acquire.mockImplementation(async () => {
    const muted = new Capture("video", { width: 640, height: 360 });
    muted.muted = true;
    return Promise.resolve(new Stream([muted]));
  });

  const controller = new AbortController();
  const repair = f.participant.recoverCapture(
    Track.Source.Camera,
    controller.signal,
  );
  const revoked = expectRevoked(repair);

  await vi.advanceTimersByTimeAsync(300);
  expect(acquire).toHaveBeenCalledTimes(1);
  controller.abort();
  await revoked;

  await vi.advanceTimersByTimeAsync(3000);
  expect(acquire).toHaveBeenCalledTimes(1);
});

it.each([
  [
    "OverconstrainedError",
    { deviceId: { exact: "rotated-cam" }, facingMode: "user" },
    { facingMode: "user" },
  ],
  [
    "NotFoundError",
    { deviceId: { exact: "rotated-cam" }, facingMode: "environment" },
    { facingMode: "environment" },
  ],
  ["OverconstrainedError", { deviceId: { exact: "rotated-cam" } }, true],
  ["NotFoundError", { deviceId: "rotated-cam" }, true],
])(
  "retries LocalVideoTrack recovery without deviceId constraint after %s (%j)",
  async (errorName, constraints, expectedFallbackVideo) => {
    vi.useFakeTimers();
    const room = roomFixture();
    const raw = new Capture("video", { width: 640, height: 360 });
    raw.getConstraints = () => constraints;
    const track = new LocalVideoTrack(raw, constraints, false);
    tracks.push(track);
    await room.localParticipant.publishTrack(track, {
      source: Track.Source.Camera,
      simulcast: false,
    });
    await browserMute({ raw });

    const healthy = new Capture("video", { width: 640, height: 360 });
    acquire
      .mockRejectedValueOnce(new DOMException("rotated device", errorName))
      .mockResolvedValueOnce(new Stream([healthy]));

    await room.localParticipant.recoverCapture(Track.Source.Camera);

    expect(acquire).toHaveBeenCalledTimes(2);
    expect(acquire).toHaveBeenNthCalledWith(1, {
      audio: false,
      video: constraints,
    });
    expect(acquire).toHaveBeenNthCalledWith(2, {
      audio: false,
      video: expectedFallbackVideo,
    });
    expect(track.sender.track).toBe(healthy);
    expect(track.mediaStreamTrack).toBe(healthy);
    expect(track.constraints.deviceId).toBeUndefined();
    expect(track.needsCaptureRepair).toBe(false);
  },
);

it("does not fall back without deviceId when video recovery is revoked before OverconstrainedError settles", async () => {
  vi.useFakeTimers();
  const room = roomFixture();
  const raw = new Capture("video", { width: 640, height: 360 });
  const constraints = { deviceId: { exact: "rotated-cam" } };
  raw.getConstraints = () => constraints;
  const track = new LocalVideoTrack(raw, constraints, false);
  tracks.push(track);
  await room.localParticipant.publishTrack(track, {
    source: Track.Source.Camera,
    simulcast: false,
  });
  await browserMute({ raw });

  const entered = Promise.withResolvers();
  const pending = Promise.withResolvers();
  acquire.mockImplementationOnce(() => {
    entered.resolve();
    return pending.promise;
  });

  const repair = room.localParticipant.recoverCapture(Track.Source.Camera);
  const revoked = expectRevoked(repair);
  await entered.promise;
  room.localParticipant.setCaptureAllowed(false);
  pending.reject(new DOMException("rotated device", "OverconstrainedError"));
  await revoked;
  expect(acquire).toHaveBeenCalledTimes(1);
});

async function browserMute({ raw }) {
  raw.muted = true;
  raw.dispatchEvent(new Event("mute"));
  await vi.advanceTimersByTimeAsync(5001);
}

async function publishThroughRoom(kind, room = roomFixture()) {
  const participant = room.localParticipant;
  const source =
    kind === "audio" ? Track.Source.Microphone : Track.Source.Camera;
  const raw = new Capture(kind, { width: 640, height: 360 });
  const track =
    kind === "audio"
      ? new LocalAudioTrack(raw, {}, false)
      : new LocalVideoTrack(raw, {}, false);
  tracks.push(track);
  await participant.publishTrack(track, { source, simulcast: false });
  return {
    track,
    raw,
    primary: track.sender,
    participant,
    setEnabled: async (enabled) =>
      kind === "audio"
        ? participant.setMicrophoneEnabled(enabled)
        : participant.setCameraEnabled(enabled),
  };
}

function roomFixture() {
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
    const primary = sender();
    primary.track = track.mediaStreamTrack;
    primary.replaceTrack.mockImplementation(async (next) => {
      primary.track = next;
      return Promise.resolve();
    });
    senders.push(primary);
    return Promise.resolve(primary);
  });
  engine.removeTrack = (primary) => {
    primary.track = null;
    return true;
  };
  engine.negotiate = vi.fn().mockResolvedValue(undefined);
  room.localParticipant.setPermissions({
    canPublish: true,
    canPublishSources: [],
  });
  return room;
}

function foreground() {
  visibility = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  visibility = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
}
