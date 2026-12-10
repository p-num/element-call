/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { expect, type MockedFunction, test, vi, afterEach } from "vitest";
import { act, render, cleanup } from "@testing-library/react";
import { BehaviorSubject } from "rxjs";

import { useAudioContext } from "../useAudioContext";
import { createRingingMedia } from "../state/media/RingingMediaViewModel";
import { alice, aliceId } from "../utils/test-fixtures";
import { constant } from "../state/Behavior";
import { RingingAudioRenderer } from "./RingingAudioRenderer";
import { prefetchSounds } from "../soundUtils";

vi.mock("../useAudioContext");
vi.mock("../soundUtils");

test("ringtone plays on loop only after remoteAlert confirms ringing", () => {
  (prefetchSounds as MockedFunction<typeof prefetchSounds>).mockResolvedValue({
    sound: new ArrayBuffer(0),
  });
  const endSoundLooping = vi.fn().mockReturnValue(Promise.resolve());
  const playSoundLooping = vi.fn().mockReturnValue(endSoundLooping);
  (useAudioContext as MockedFunction<typeof useAudioContext>).mockReturnValue({
    playSound: vi.fn(),
    playSoundLooping,
    soundDuration: {},
  });

  const pickupState$ = new BehaviorSubject<"ringing" | "timeout" | "decline">(
    "ringing",
  );
  const remoteAlert$ = new BehaviorSubject(false);
  const vm = createRingingMedia({
    id: aliceId,
    userId: alice.userId,
    displayName$: constant("Alice"),
    mxcAvatarUrl$: constant(undefined),
    intent: "audio",
    pickupState$,
    remoteAlert$,
  });

  // Calling… before org.letro.call.remote_alert arrives: no ringback tone
  render(<RingingAudioRenderer vm={vm} muted={false} />);
  expect(playSoundLooping).not.toHaveBeenCalled();
  expect(endSoundLooping).not.toHaveBeenCalled();

  // Remote alert confirms Ringing…: ringback tone starts looping
  act(() => remoteAlert$.next(true));
  expect(playSoundLooping).toHaveBeenCalledExactlyOnceWith(
    "ringtone",
    expect.any(Number),
  );
  expect(endSoundLooping).not.toHaveBeenCalled();
  vi.clearAllMocks();

  // End ringing
  act(() => pickupState$.next("decline"));
  expect(playSoundLooping).not.toHaveBeenCalled();
  expect(endSoundLooping).toHaveBeenCalledExactlyOnceWith();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test("stops ringback tone if remoteAlert returns to false while still ringing", () => {
  const stop = vi.fn().mockResolvedValue(undefined);
  vi.mocked(useAudioContext).mockReturnValue({
    playSound: vi.fn(),
    playSoundLooping: vi.fn().mockReturnValue(stop),
    soundDuration: { ringtone: 1 },
  });
  const remoteAlert$ = new BehaviorSubject(true);
  const vm = createRingingMedia({
    id: aliceId,
    userId: alice.userId,
    displayName$: constant("Alice"),
    mxcAvatarUrl$: constant(undefined),
    intent: "audio",
    pickupState$: constant("ringing" as const),
    remoteAlert$,
  });
  render(<RingingAudioRenderer vm={vm} muted={false} />);
  expect(stop).not.toHaveBeenCalled();
  act(() => remoteAlert$.next(false));
  expect(stop).toHaveBeenCalledOnce();
});

test("restarts ringing for changed audio and stops when muted", () => {
  const stop = vi.fn().mockResolvedValue(undefined);
  const first = {
    playSound: vi.fn(),
    playSoundLooping: vi.fn().mockReturnValue(stop),
    soundDuration: { ringtone: 1 },
  };
  const second = { ...first, playSoundLooping: vi.fn().mockReturnValue(stop) };
  vi.mocked(useAudioContext).mockReturnValue(null);
  const vm = createRingingMedia({
    id: aliceId,
    userId: alice.userId,
    displayName$: constant("Alice"),
    mxcAvatarUrl$: constant(undefined),
    intent: "audio",
    pickupState$: constant("ringing" as const),
    remoteAlert$: constant(true),
  });
  const view = render(<RingingAudioRenderer vm={vm} muted={false} />);
  vi.mocked(useAudioContext).mockReturnValue(first);
  view.rerender(<RingingAudioRenderer vm={vm} muted={false} />);
  expect(first.playSoundLooping).toHaveBeenCalledOnce();
  vi.mocked(useAudioContext).mockReturnValue(second);
  view.rerender(<RingingAudioRenderer vm={vm} muted={false} />);
  expect(stop).toHaveBeenCalledOnce();
  expect(second.playSoundLooping).toHaveBeenCalledOnce();
  vi.mocked(useAudioContext).mockReturnValue(null);
  view.rerender(<RingingAudioRenderer vm={vm} muted />);
  expect(stop).toHaveBeenCalledTimes(2);
});
