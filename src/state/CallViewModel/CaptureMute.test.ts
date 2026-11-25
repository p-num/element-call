/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import { BehaviorSubject, Subject } from "rxjs";
import { createClient } from "matrix-js-sdk";
import {
  type LocalAudioMediaTrack,
  type LocalVideoMediaTrack,
} from "@element-hq/matrixrtc-sdk";

import { createCallViewModel$ } from "./CallViewModel";
import { MuteStates } from "../MuteStates";
import { type DeviceLabel } from "../MediaDevices";
import { constant } from "../Behavior";
import {
  type DeviceMuteRequest,
  type DeviceMuteState,
  type HostRequest,
  nullHostBridge,
} from "../../HostBridge";
import { E2eeType } from "../../e2ee/e2eeType";
import {
  flushPromises,
  mockAudioTrack,
  mockConfig,
  mockMatrixRoom,
  mockMediaDevices,
  mockRTCMember,
  mockRTCParticipation,
  mockVideoTrack,
  testScope,
} from "../../utils/test";
import { localRtcMember } from "../../utils/test-fixtures";

mockConfig({});

describe.each(["microphone", "camera"] as const)(
  "%s mute binding",
  (source) => {
    it.each([false, true])(
      "mutes a late track before obsolete publication settles (host request %s)",
      async (fromHost) => {
        const call = captureCall(source);
        const publication = Promise.withResolvers<typeof call.track>();
        vi.mocked(call.participation.publish).mockReturnValue(
          publication.promise,
        );
        const states: boolean[] = [];
        call.mute.enabled$.subscribe((enabled) => states.push(enabled));
        call.mute.setEnabled$.value?.(true);
        const reply = vi.fn();
        if (fromHost) {
          call.deviceMute$.next({
            data:
              source === "microphone"
                ? { audio_enabled: false }
                : { video_enabled: false },
            reply,
          });
          expect(reply).toHaveBeenCalledExactlyOnceWith({
            audio_enabled: false,
            video_enabled: false,
          });
        } else {
          call.mute.setEnabled$.value?.(false);
        }
        call.notifyDeviceMute.mockClear();
        call.tracks$.next([call.track]);
        expect.soft(call.track.setEnabled).toHaveBeenCalledWith(false);
        expect(states).not.toContain(true);
        expect(call.mute.enabled$.value).toBe(false);
        publication.resolve(call.track);
        await flushPromises();
        expect(states).not.toContain(true);
        expect(call.mute.enabled$.value).toBe(false);
        expect(call.notifyDeviceMute).not.toHaveBeenCalledWith(
          source === "microphone"
            ? { audio_enabled: true, video_enabled: false }
            : { audio_enabled: false, video_enabled: true },
        );
      },
    );

    it.each([false, true])(
      "lets fresh On win after both old publication and protective mute settle (mute first %s)",
      async (muteFirst) => {
        const call = captureCall(source);
        const publication = Promise.withResolvers<typeof call.track>();
        const protection = Promise.withResolvers<void>();
        vi.mocked(call.participation.publish).mockReturnValue(
          publication.promise,
        );
        vi.mocked(call.track.setEnabled).mockImplementation(async (enabled) => {
          if (!enabled) await protection.promise;
          call.muted$.next(!enabled);
          return enabled;
        });
        const states: boolean[] = [];
        call.mute.enabled$.subscribe((value) => states.push(value));
        call.mute.setEnabled$.value?.(true);
        call.mute.setEnabled$.value?.(false);
        call.tracks$.next([call.track]);
        expect(call.track.setEnabled).toHaveBeenCalledExactlyOnceWith(false);
        call.mute.setEnabled$.value?.(true);
        const finishPublish = (): void => {
          call.muted$.next(false);
          publication.resolve(call.track);
        };
        if (muteFirst) protection.resolve();
        else finishPublish();
        await flushPromises();
        expect(call.mute.enabled$.value).toBe(false);
        expect(states).not.toContain(true);
        expect(call.track.setEnabled).not.toHaveBeenCalledWith(true);
        if (muteFirst) finishPublish();
        else protection.resolve();
        await flushPromises();
        expect(call.track.setEnabled).toHaveBeenLastCalledWith(true);
        expect(call.muted$.value).toBe(false);
        expect(call.mute.enabled$.value).toBe(true);
        expect(call.mute.syncing$.value).toBe(false);
      },
    );

    it("repairs the current source after a replaced track's protective mute finishes", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      const protection = Promise.withResolvers<void>();
      vi.mocked(call.participation.publish).mockReturnValue(
        publication.promise,
      );
      vi.mocked(call.track.setEnabled).mockImplementation(async (enabled) => {
        await protection.promise;
        call.muted$.next(!enabled);
        return enabled;
      });
      call.mute.setEnabled$.value?.(true);
      call.mute.setEnabled$.value?.(false);
      call.tracks$.next([call.track]);
      call.mute.setEnabled$.value?.(true);
      const replacement = call.createTrack("replacement");
      call.tracks$.next([replacement]);
      publication.resolve(call.track);
      await flushPromises();
      expect(replacement.setEnabled).not.toHaveBeenCalledWith(true);
      expect(call.mute.enabled$.value).toBe(false);
      protection.resolve();
      await flushPromises();
      expect(replacement.setEnabled).toHaveBeenLastCalledWith(true);
      expect(call.muted$.value).toBe(false);
      expect(call.mute.enabled$.value).toBe(true);
    });

    it("controls each denied track when publish emits replacements synchronously", async () => {
      const call = captureCall(source);
      const replacement = call.createTrack("replacement");
      vi.mocked(call.participation.publish).mockImplementation(async () => {
        call.mute.setEnabled$.value?.(false);
        call.tracks$.next([call.track]);
        call.tracks$.next([replacement]);
        return Promise.resolve(replacement);
      });
      call.mute.setEnabled$.value?.(true);
      expect(call.track.setEnabled).toHaveBeenCalledWith(false);
      expect(replacement.setEnabled).toHaveBeenCalledWith(false);
      await flushPromises();
      expect(call.muted$.value).toBe(true);
      expect(call.mute.enabled$.value).toBe(false);
    });

    it("allows the published track to arrive before enable settles", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      vi.mocked(call.participation.publish).mockImplementation(async () => {
        call.tracks$.next([call.track]);
        return publication.promise;
      });

      call.mute.setEnabled$.value?.(true);
      expect(call.mute.enabled$.value).toBe(false);
      expect(call.track.setEnabled).not.toHaveBeenCalled();
      publication.resolve(call.track);
      await flushPromises();
      expect(call.mute.enabled$.value).toBe(true);
      expect(call.track.setEnabled).not.toHaveBeenCalled();
    });

    it("mutes tracks arriving after publication is refused", async () => {
      const call = captureCall(source);
      vi.mocked(call.participation.publish).mockRejectedValue(
        new Error("Capture permission denied"),
      );
      call.mute.setEnabled$.value?.(true);
      await flushPromises();

      call.tracks$.next([call.track]);
      await flushPromises();
      expect(call.track.setEnabled).toHaveBeenCalledExactlyOnceWith(false);
      expect(call.mute.enabled$.value).toBe(false);
    });

    it("accepts fresh On while a protective mute after refusal is still pending", async () => {
      const call = captureCall(source);
      vi.mocked(call.participation.publish).mockRejectedValue(
        new Error("Capture permission denied"),
      );
      call.mute.setEnabled$.value?.(true);
      await flushPromises();
      const protection = Promise.withResolvers<void>();
      vi.mocked(call.track.setEnabled).mockImplementation(async (enabled) => {
        if (!enabled) await protection.promise;
        call.muted$.next(!enabled);
        return enabled;
      });
      call.tracks$.next([call.track]);
      call.mute.setEnabled$.value?.(true);
      expect(call.track.setEnabled).not.toHaveBeenCalledWith(true);
      protection.resolve();
      await flushPromises();
      expect(call.track.setEnabled).toHaveBeenLastCalledWith(true);
      expect(call.muted$.value).toBe(false);
      expect(call.mute.enabled$.value).toBe(true);
      expect(call.mute.syncing$.value).toBe(false);
    });

    it("confirms fresh On after protecting a track during an older publication", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      vi.mocked(call.participation.publish).mockReturnValue(
        publication.promise,
      );
      call.mute.setEnabled$.value?.(true);
      call.mute.setEnabled$.value?.(false);
      call.tracks$.next([call.track]);
      call.mute.setEnabled$.value?.(true);
      publication.resolve(call.track);
      await flushPromises();

      expect(call.track.setEnabled).toHaveBeenCalledWith(false);
      expect(call.track.setEnabled).toHaveBeenLastCalledWith(true);
      expect(call.muted$.value).toBe(false);
      expect(call.mute.enabled$.value).toBe(true);
      expect(call.mute.syncing$.value).toBe(false);
    });

    it("applies a queued off choice after the pending publication settles", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      vi.mocked(call.participation.publish).mockReturnValue(
        publication.promise,
      );
      call.mute.setEnabled$.value?.(true);
      call.mute.setEnabled$.value?.(false);
      call.tracks$.next([call.track]);
      publication.resolve(call.track);
      await flushPromises();

      expect(call.track.setEnabled).toHaveBeenLastCalledWith(false);
      expect(call.muted$.value).toBe(true);
      expect(call.mute.enabled$.value).toBe(false);
      expect(call.mute.syncing$.value).toBe(false);
    });

    it("keeps an initially muted source off when its track arrives", async () => {
      const call = captureCall(source);
      call.tracks$.next([call.track]);
      await flushPromises();
      expect(call.track.setEnabled).toHaveBeenCalledExactlyOnceWith(false);
      expect(call.participation.publish).not.toHaveBeenCalled();
      expect(call.mute.enabled$.value).toBe(false);
    });

    it("mutes an arriving track immediately after its input becomes unavailable", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      vi.mocked(call.participation.publish).mockReturnValue(
        publication.promise,
      );
      call.mute.setEnabled$.value?.(true);
      call.available$.next(new Map());
      call.tracks$.next([call.track]);
      expect(call.track.setEnabled).toHaveBeenCalledExactlyOnceWith(false);

      publication.resolve(call.track);
      await flushPromises();
      expect(call.mute.enabled$.value).toBe(false);
      expect(call.mute.setEnabled$.value).toBeNull();
    });
  },
);

function captureCall(source: "microphone" | "camera") {
  const scope = testScope();
  const notifyDeviceMute = vi.fn(async () => {});
  const deviceMute$ = new Subject<
    HostRequest<DeviceMuteRequest, DeviceMuteState>
  >();
  const hostBridge = { ...nullHostBridge, notifyDeviceMute, deviceMute$ };
  const available$ = new BehaviorSubject(
    new Map<string, DeviceLabel>([["input", { type: "name", name: "Input" }]]),
  );
  const input = { available$, selected$: constant(undefined), select: vi.fn() };
  const mediaDevices = mockMediaDevices({
    audioInput: input,
    videoInput: input,
  });
  const muteStates = new MuteStates(
    scope,
    mediaDevices,
    { audioEnabled: false, videoEnabled: false },
    hostBridge,
  );
  const tracks$ = new BehaviorSubject<
    (LocalAudioMediaTrack | LocalVideoMediaTrack)[]
  >([]);
  const participation = mockRTCParticipation(scope, {
    localMember$: constant(
      mockRTCMember(true, { membership: localRtcMember, tracks$ }),
    ),
  });
  const client = createClient({
    baseUrl: "https://example.org",
    userId: localRtcMember.userId,
    deviceId: localRtcMember.deviceId,
  });
  createCallViewModel$(
    scope,
    participation,
    mockMatrixRoom({ client, getMembersWithMembership: () => [] }),
    mediaDevices,
    muteStates,
    {
      encryptionSystem: { kind: E2eeType.PER_PARTICIPANT },
      windowSize$: constant({ width: 1000, height: 800 }),
    },
    constant({}),
    constant({}),
  );
  const muted$ = new BehaviorSubject(false);
  const createTrack = (id: string) => {
    const properties = {
      id,
      muted$,
      setEnabled: vi.fn(async (enabled: boolean) => {
        muted$.next(!enabled);
        return Promise.resolve(enabled);
      }),
    };
    return source === "microphone"
      ? mockAudioTrack(properties)
      : mockVideoTrack(properties);
  };
  return {
    mute: source === "microphone" ? muteStates.audio : muteStates.video,
    track: createTrack("original"),
    createTrack,
    muted$,
    participation,
    tracks$,
    available$,
    notifyDeviceMute,
    deviceMute$,
  };
}
