/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createHandsetPlayback } from "./HandsetPlayback";

class AudioNodeMock {
  public connect = vi.fn((next: AudioNodeMock) => next);
  public disconnect = vi.fn();
  public gain = { value: 1 };
}

class FakeAudioContext extends EventTarget {
  public state: AudioContextState | "interrupted" = "running";
  public destination = new AudioNodeMock();
  public createMediaStreamSource = vi.fn(() => new AudioNodeMock());
  public createGain = vi.fn(() => new AudioNodeMock());
  public resume = vi.fn(async () => {
    this.state = "running";
    await Promise.resolve();
  });
}

class FakeMediaStream {
  public constructor(public readonly tracks: MediaStreamTrack[] = []) {}
}

describe("createHandsetPlayback", () => {
  beforeEach(() => {
    vi.stubGlobal("MediaStream", FakeMediaStream);
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does not spend resume budget or unsettled slots while interrupted and resumes once suspended", async () => {
    vi.useFakeTimers();
    const context = new FakeAudioContext();
    const track = { id: "audio-1", kind: "audio" } as MediaStreamTrack;
    const playback = createHandsetPlayback(
      context as unknown as AudioContext,
      document,
      track,
      [],
      0.5,
    );

    context.state = "interrupted";
    context.dispatchEvent(new Event("statechange"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(context.resume).not.toHaveBeenCalled();

    // After an >8s iOS interruption, transitioning interrupted -> suspended
    // immediately calls context.resume() with a fresh budget.
    context.state = "suspended";
    context.dispatchEvent(new Event("statechange"));
    expect(context.resume).toHaveBeenCalledOnce();
    expect(context.state).toBe("running");

    playback.stop();
  });

  it("resets an exhausted episode when transitioning interrupted -> suspended after a long interruption", async () => {
    vi.useFakeTimers();
    const context = new FakeAudioContext();
    const track = { id: "audio-2", kind: "audio" } as MediaStreamTrack;
    const playback = createHandsetPlayback(
      context as unknown as AudioContext,
      document,
      track,
      [],
      1,
    );

    // Exhaust the initial suspended resume budget (>8s).
    context.resume.mockRejectedValue(new Error("busy"));
    context.state = "suspended";
    context.dispatchEvent(new Event("statechange"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(context.resume).toHaveBeenCalledTimes(4);

    // Enter a >8s iOS interruption: no resume calls during interrupted.
    context.state = "interrupted";
    context.dispatchEvent(new Event("statechange"));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(context.resume).toHaveBeenCalledTimes(4);

    // Transitioning interrupted -> suspended resets any exhausted episode and
    // cleanly resumes playback.
    context.resume.mockImplementation(async () => {
      context.state = "running";
      await Promise.resolve();
    });
    context.state = "suspended";
    context.dispatchEvent(new Event("statechange"));
    expect(context.resume).toHaveBeenCalledTimes(5);
    expect(context.state).toBe("running");

    playback.stop();
  });
});
