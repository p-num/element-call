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

import { createCallViewModel$, captureJoinPlan } from "./CallViewModel";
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
    it("delivers accepted On before publishing a newly available input", async () => {
      const call = captureCall(source, {
        initiallyEnabled: true,
        inputAvailable: false,
      });
      const accepted = vi.mocked(call.participation.setCaptureIntent);
      const admissions: boolean[] = [];
      vi.mocked(call.participation.publish).mockImplementation(
        async (request) => {
          const current =
            accepted.mock.calls.findLast(
              ([capture]) => capture.source === request.source,
            )?.[1] === true;
          admissions.push(current);
          if (!current) throw new Error("Capture is disabled");
          call.tracks$.next([call.track]);
          return Promise.resolve(call.track);
        },
      );
      expect(call.mute.captureIntent$.value).toBe(false);
      call.available$.next(
        new Map([["input", { type: "name", name: "Input" }]]),
      );
      await flushPromises();
      expect(admissions).toEqual([true]);
      expect(call.mute.captureIntent$.value).toBe(true);
      expect(call.mute.enabled$.value).toBe(true);
      expect(call.track.setEnabled).not.toHaveBeenCalledWith(false);
    });

    it("keeps accepted Off after interruption and an obsolete publication return", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      vi.mocked(call.participation.publish).mockReturnValueOnce(
        publication.promise,
      );
      call.mute.setEnabled$.value?.(true);
      call.held$.next(true);
      call.available$.next(new Map());
      expect(call.mute.setEnabled$.value).not.toBeNull();
      call.mute.setEnabled$.value?.(false);
      expect(call.mute.captureIntent$.value).toBe(false);
      call.available$.next(
        new Map([["input", { type: "name", name: "Input" }]]),
      );
      call.held$.next(false);
      publication.resolve(call.track);
      await flushPromises();
      expect(call.track.setEnabled).toHaveBeenLastCalledWith(false);
      call.tracks$.next([call.track]);
      await flushPromises();
      expect(call.mute.enabled$.value).toBe(false);
      expect(call.participation.publish).toHaveBeenCalledTimes(1);
      call.mute.setEnabled$.value?.(true);
      await flushPromises();
      expect(call.track.setEnabled).toHaveBeenLastCalledWith(true);
      expect(call.mute.enabled$.value).toBe(true);
    });

    it("keeps accepted On in the SDK when hold clears before input enumeration", async () => {
      const call = captureCall(source, {
        initiallyEnabled: true,
        prepare: (fixture) =>
          captureJoinPlan(fixture.muteStates, fixture.mediaDevices, {}),
      });
      const accepted = vi.mocked(call.participation.setCaptureIntent);
      const ownValues = () =>
        accepted.mock.calls
          .filter(([request]) => request.source === source)
          .map(([, enabled]) => enabled);
      expect(ownValues()).toEqual([true]);
      call.held$.next(true);
      call.available$.next(new Map());
      call.held$.next(false);
      expect(ownValues()).toEqual([true]);
      expect(call.mute.enabled$.value).toBe(false);
      call.available$.next(
        new Map([["input", { type: "name", name: "Input" }]]),
      );
      expect(ownValues()).toEqual([true]);
      call.mute.setEnabled$.value?.(false);
      expect(ownValues()).toEqual([true, false]);
      await flushPromises();
    });

    it("honors only a fresh host Off before post-hold enumeration", async () => {
      const call = captureCall(source, {
        initiallyEnabled: true,
        prepare: (fixture) =>
          captureJoinPlan(fixture.muteStates, fixture.mediaDevices, {}),
      });
      const staleSetter = call.mute.setEnabled$.value;
      call.held$.next(true);
      call.available$.next(new Map());
      call.held$.next(false);
      staleSetter?.(false);
      expect(call.mute.captureIntent$.value).toBe(true);
      const setFromHost = (enabled: boolean) => {
        const reply = vi.fn();
        call.deviceMute$.next({
          data:
            source === "microphone"
              ? { audio_enabled: enabled }
              : { video_enabled: enabled },
          reply,
        });
        expect(reply).toHaveBeenCalledExactlyOnceWith({
          audio_enabled: false,
          video_enabled: false,
        });
      };
      setFromHost(false);
      expect(call.mute.captureIntent$.value).toBe(false);
      expect(call.participation.setCaptureIntent).toHaveBeenLastCalledWith(
        expect.objectContaining({ source }),
        false,
      );
      setFromHost(true);
      expect(call.mute.captureIntent$.value).toBe(false);
      call.available$.next(
        new Map([["input", { type: "name", name: "Input" }]]),
      );
      expect(call.participation.publish).not.toHaveBeenCalled();
      expect(call.mute.enabled$.value).toBe(false);
      vi.mocked(call.participation.publish).mockImplementation(async () => {
        call.tracks$.next([call.track]);
        return Promise.resolve(call.track);
      });
      call.mute.setEnabled$.value?.(true);
      await flushPromises();
      expect(call.participation.publish).toHaveBeenCalledTimes(1);
      expect(call.mute.enabled$.value).toBe(true);
    });

    it("projects SDK recovery without rewriting accepted capture intent", async () => {
      const call = captureCall(source, {
        initiallyEnabled: true,
        prepare: (fixture) =>
          captureJoinPlan(fixture.muteStates, fixture.mediaDevices, {}),
      });
      const other = source === "microphone" ? "camera" : "microphone";
      expect(call.mute.enabled$.value).toBe(true);
      call.interruption$.next({ kind: "unavailable", sources: [other] });
      expect(call.mute.enabled$.value).toBe(true);
      call.interruption$.next({ kind: "unavailable", sources: [source] });
      expect(call.mute.enabled$.value).toBe(false);
      expect(call.mute.captureIntent$.value).toBe(true);
      call.interruption$.next({ kind: "resuming", ready: [other] });
      expect(call.mute.enabled$.value).toBe(false);
      call.interruption$.next({ kind: "resuming", ready: [source] });
      expect(call.mute.enabled$.value).toBe(true);
      expect(call.participation.publish).not.toHaveBeenCalled();
      await flushPromises();
    });

    it("mutes an obsolete publication return before its track notification", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      vi.mocked(call.participation.publish).mockReturnValue(
        publication.promise,
      );
      const states: boolean[] = [];
      call.mute.enabled$.subscribe((enabled) => states.push(enabled));
      call.mute.setEnabled$.value?.(true);
      call.mute.setEnabled$.value?.(false);
      call.notifyDeviceMute.mockClear();

      publication.resolve(call.track);
      await flushPromises();

      expect.soft(call.track.setEnabled).toHaveBeenCalledWith(false);
      expect.soft(call.muted$.value).toBe(true);
      expect(call.mute.enabled$.value).toBe(false);
      expect(states).not.toContain(true);
      expect(call.notifyDeviceMute).not.toHaveBeenCalledWith(
        source === "microphone"
          ? { audio_enabled: true, video_enabled: false }
          : { audio_enabled: false, video_enabled: true },
      );
      call.tracks$.next([call.track]);
      await flushPromises();
      expect(call.muted$.value).toBe(true);
    });

    it("acknowledges seeded no-track Off and lets the next toggle restore On", async () => {
      const call = captureCall(source, {
        initiallyEnabled: true,
        prepare: (fixture) => {
          vi.mocked(fixture.participation.publish).mockResolvedValue(
            fixture.track,
          );
          return captureJoinPlan(fixture.muteStates, fixture.mediaDevices, {});
        },
      });
      expect(call.mute.enabled$.value).toBe(true);

      call.mute.toggle$.value?.();
      await flushPromises();
      expect.soft(call.mute.enabled$.value).toBe(false);
      expect(call.mute.syncing$.value).toBe(false);

      call.mute.toggle$.value?.();
      await flushPromises();
      call.tracks$.next([call.track]);
      await flushPromises();
      expect.soft(call.mute.enabled$.value).toBe(true);
      expect.soft(call.muted$.value).toBe(false);
      expect(call.mute.syncing$.value).toBe(false);
    });

    it("retries failed protection on the returned actuator before notification", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      vi.mocked(call.participation.publish).mockReturnValue(
        publication.promise,
      );
      vi.mocked(call.track.setEnabled).mockRejectedValueOnce(
        new Error("Mute failed"),
      );
      call.mute.setEnabled$.value?.(true);
      call.mute.setEnabled$.value?.(false);
      publication.resolve(call.track);
      await flushPromises();
      expect(call.track.setEnabled).toHaveBeenCalledExactlyOnceWith(false);
      expect(call.muted$.value).toBe(false);
      expect(call.mute.syncing$.value).toBe(false);

      call.mute.setEnabled$.value?.(false);
      await flushPromises();

      expect(call.track.setEnabled).toHaveBeenCalledTimes(2);
      expect(call.track.setEnabled).toHaveBeenLastCalledWith(false);
      expect(call.muted$.value).toBe(true);
      expect(call.mute.enabled$.value).toBe(false);
    });

    it("waits for returned-actuator protection before a fresh On", async () => {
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
      call.mute.setEnabled$.value?.(true);
      call.mute.setEnabled$.value?.(false);
      publication.resolve(call.track);
      await flushPromises();
      expect(call.track.setEnabled).toHaveBeenCalledExactlyOnceWith(false);

      call.mute.setEnabled$.value?.(true);
      await flushPromises();
      expect(call.track.setEnabled).not.toHaveBeenCalledWith(true);
      expect(call.mute.enabled$.value).toBe(false);

      protection.resolve();
      await flushPromises();
      expect(call.track.setEnabled).toHaveBeenLastCalledWith(true);
      expect(call.participation.publish).toHaveBeenCalledOnce();
      expect(call.muted$.value).toBe(false);
      expect(call.mute.enabled$.value).toBe(false);
      call.tracks$.next([call.track]);
      await flushPromises();
      expect(call.mute.enabled$.value).toBe(true);
      expect(call.mute.syncing$.value).toBe(false);
    });

    it("does not adopt a returned actuator after an intervening announcement and disappearance", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      vi.mocked(call.participation.publish).mockReturnValue(
        publication.promise,
      );
      call.mute.setEnabled$.value?.(true);
      call.tracks$.next([call.createTrack("intervening")]);
      call.tracks$.next([]);
      call.mute.setEnabled$.value?.(false);

      publication.resolve(call.track);
      await flushPromises();

      expect(call.track.setEnabled).not.toHaveBeenCalled();
      expect(call.mute.enabled$.value).toBe(false);
    });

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

    it("excludes accepted lobby Off from initial publications while its acknowledgment is pending", async () => {
      const input = {
        available$: constant(
          new Map<string, DeviceLabel>([
            ["input", { type: "name", name: "Input" }],
          ]),
        ),
        selected$: constant(undefined),
        select: vi.fn(),
      };
      const mediaDevices = mockMediaDevices({
        audioInput: input,
        videoInput: input,
      });
      const muteStates = new MuteStates(
        testScope(),
        mediaDevices,
        {
          audioEnabled: source === "microphone",
          videoEnabled: source === "camera",
        },
        nullHostBridge,
      );
      const mute =
        source === "microphone" ? muteStates.audio : muteStates.video;
      mute.setEnabled$.value?.(false);
      expect(mute.enabled$.value).toBe(true);
      expect(captureJoinPlan(muteStates, mediaDevices, {}).requests).toEqual(
        [],
      );
      await flushPromises();
    });

    it("reports a successful current protection after an earlier Off was refused", async () => {
      const call = captureCall(source);
      call.tracks$.next([call.track]);
      await flushPromises();
      call.mute.setEnabled$.value?.(true);
      await flushPromises();
      vi.mocked(call.track.setEnabled).mockResolvedValue(true);
      call.mute.setEnabled$.value?.(false);
      await flushPromises();
      expect(call.mute.enabled$.value).toBe(true);
      const replacement = call.createTrack("replacement");
      call.notifyDeviceMute.mockClear();
      call.tracks$.next([replacement]);
      await flushPromises();
      expect(replacement.setEnabled).toHaveBeenCalledWith(false);
      expect(call.muted$.value).toBe(true);
      expect(call.mute.enabled$.value).toBe(false);
      expect(call.notifyDeviceMute).toHaveBeenLastCalledWith({
        audio_enabled: false,
        video_enabled: false,
      });
    });

    it("excludes accepted Off from the next join after its mute effect is refused", async () => {
      const call = captureCall(source);
      call.tracks$.next([call.track]);
      await flushPromises();
      call.mute.setEnabled$.value?.(true);
      await flushPromises();
      vi.mocked(call.track.setEnabled).mockResolvedValue(true);
      call.mute.setEnabled$.value?.(false);
      await flushPromises();
      expect(call.mute.enabled$.value).toBe(true);
      expect(
        captureJoinPlan(call.muteStates, call.mediaDevices, {}).requests,
      ).toEqual([]);
    });

    it("mutes a known track when Off follows publication rejection after track arrival", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      vi.mocked(call.participation.publish).mockReturnValue(
        publication.promise,
      );
      call.mute.setEnabled$.value?.(true);
      call.tracks$.next([call.track]);
      expect(call.track.setEnabled).not.toHaveBeenCalled();
      publication.reject(new Error("Failed after enabling capture"));
      await flushPromises();
      call.mute.setEnabled$.value?.(false);
      await flushPromises();
      expect(call.track.setEnabled).toHaveBeenCalledWith(false);
      expect(call.muted$.value).toBe(true);
      expect(call.mute.enabled$.value).toBe(false);
    });

    it("waits for current-track confirmation after an old wrapper's enable succeeds", async () => {
      const call = captureCall(source);
      call.tracks$.next([call.track]);
      await flushPromises();
      const oldEnable = Promise.withResolvers<void>();
      vi.mocked(call.track.setEnabled).mockImplementation(async (enabled) => {
        await oldEnable.promise;
        call.muted$.next(!enabled);
        return enabled;
      });
      call.mute.setEnabled$.value?.(true);
      const newMuted$ = new BehaviorSubject(true);
      const freshEnable = Promise.withResolvers<void>();
      const properties = {
        id: "new-publisher",
        muted$: newMuted$,
        setEnabled: vi.fn(async (enabled: boolean) => {
          await freshEnable.promise;
          newMuted$.next(!enabled);
          return enabled;
        }),
      };
      const replacement =
        source === "microphone"
          ? mockAudioTrack(properties)
          : mockVideoTrack(properties);
      call.tracks$.next([replacement]);
      oldEnable.resolve();
      await flushPromises();
      expect(replacement.setEnabled).toHaveBeenCalledWith(true);
      expect(call.mute.enabled$.value).toBe(false);
      expect(newMuted$.value).toBe(true);
      freshEnable.resolve();
      await flushPromises();
      expect(newMuted$.value).toBe(false);
      expect(call.mute.enabled$.value).toBe(true);
    });

    it("ignores a previous replacement's mute result until the current track acknowledges Off", async () => {
      const call = captureCall(source);
      call.tracks$.next([call.track]);
      await flushPromises();
      call.mute.setEnabled$.value?.(true);
      await flushPromises();
      vi.mocked(call.track.setEnabled).mockResolvedValue(true);
      call.mute.setEnabled$.value?.(false);
      await flushPromises();
      const previous = Promise.withResolvers<void>();
      const current = Promise.withResolvers<void>();
      const trackFor = (id: string, done: Promise<void>) => {
        const muted$ = new BehaviorSubject(false);
        const properties = {
          id,
          muted$,
          setEnabled: vi.fn(async (enabled: boolean) => {
            await done;
            muted$.next(!enabled);
            return enabled;
          }),
        };
        return source === "microphone"
          ? mockAudioTrack(properties)
          : mockVideoTrack(properties);
      };
      const old = trackFor("previous-publisher", previous.promise);
      const replacement = trackFor("current-publisher", current.promise);
      call.tracks$.next([old]);
      call.tracks$.next([replacement]);
      previous.resolve();
      await flushPromises();
      expect(call.mute.enabled$.value).toBe(true);
      expect(replacement.muted$.value).toBe(false);
      current.resolve();
      await flushPromises();
      expect(replacement.muted$.value).toBe(true);
      expect(call.mute.enabled$.value).toBe(false);
    });

    it("does not let an old publication confirm a different arriving track", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      vi.mocked(call.participation.publish).mockReturnValue(
        publication.promise,
      );
      call.mute.setEnabled$.value?.(true);
      call.tracks$.next([call.track]);
      const currentMuted$ = new BehaviorSubject(true);
      const confirmation = Promise.withResolvers<void>();
      const properties = {
        id: "replacement",
        muted$: currentMuted$,
        setEnabled: vi.fn(async (enabled: boolean) => {
          await confirmation.promise;
          currentMuted$.next(!enabled);
          return enabled;
        }),
      };
      const replacement =
        source === "microphone"
          ? mockAudioTrack(properties)
          : mockVideoTrack(properties);
      call.tracks$.next([replacement]);
      publication.resolve(call.track);
      await flushPromises();
      expect(replacement.setEnabled).toHaveBeenCalledWith(true);
      expect(call.mute.enabled$.value).toBe(false);
      confirmation.resolve();
      await flushPromises();
      expect(currentMuted$.value).toBe(false);
      expect(call.mute.enabled$.value).toBe(true);
    });

    it("keeps a settled On join batched without a second publication", async () => {
      const call = captureCall(source, {
        initiallyEnabled: true,
        prepare: (fixture) =>
          captureJoinPlan(fixture.muteStates, fixture.mediaDevices, {}),
      });
      call.tracks$.next([call.track]);
      await flushPromises();
      expect(call.participation.publish).not.toHaveBeenCalled();
      expect(call.track.setEnabled).not.toHaveBeenCalled();
      expect(call.mute.enabled$.value).toBe(true);
    });

    it("hands pending lobby On to the attached participant exactly once", async () => {
      const call = captureCall(source, {
        prepare: (fixture) => {
          vi.mocked(fixture.participation.publish).mockImplementation(
            async () => {
              fixture.tracks$.next([fixture.track]);
              return Promise.resolve(fixture.track);
            },
          );
          fixture.mute.setEnabled$.value?.(true);
          const plan = captureJoinPlan(
            fixture.muteStates,
            fixture.mediaDevices,
            {},
          );
          expect(plan.requests).toEqual([]);
          return plan;
        },
      });
      await flushPromises();
      expect(call.participation.publish).toHaveBeenCalledTimes(1);
      expect(call.track.setEnabled).not.toHaveBeenCalled();
      expect(call.mute.enabled$.value).toBe(true);
    });

    it("protects an issued On seed when Off is accepted before attachment", async () => {
      const call = captureCall(source, {
        initiallyEnabled: true,
        prepare: (fixture) => {
          const plan = captureJoinPlan(
            fixture.muteStates,
            fixture.mediaDevices,
            {},
          );
          expect(plan.requests.map((request) => request.source)).toEqual([
            source,
          ]);
          fixture.mute.setEnabled$.value?.(false);
          return plan;
        },
      });
      call.tracks$.next([call.track]);
      expect(call.track.setEnabled).toHaveBeenCalledWith(false);
      await flushPromises();
      expect(call.participation.publish).not.toHaveBeenCalled();
      expect(call.muted$.value).toBe(true);
      expect(call.mute.enabled$.value).toBe(false);
    });

    it("applies On accepted after an Off join seed was captured", async () => {
      const call = captureCall(source, {
        prepare: (fixture) => {
          const plan = captureJoinPlan(
            fixture.muteStates,
            fixture.mediaDevices,
            {},
          );
          expect(plan.requests).toEqual([]);
          fixture.mute.setEnabled$.value?.(true);
          vi.mocked(fixture.participation.publish).mockImplementation(
            async () => {
              fixture.tracks$.next([fixture.track]);
              return Promise.resolve(fixture.track);
            },
          );
          return plan;
        },
      });
      await flushPromises();
      expect(call.participation.publish).toHaveBeenCalledTimes(1);
      expect(call.mute.enabled$.value).toBe(true);
    });

    it("matches a publication receipt received before its first track notification", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      vi.mocked(call.participation.publish).mockReturnValue(
        publication.promise,
      );
      call.mute.setEnabled$.value?.(true);
      publication.resolve(call.track);
      await flushPromises();
      expect(call.mute.enabled$.value).toBe(false);
      expect(call.participation.publish).toHaveBeenCalledTimes(1);
      call.tracks$.next([call.track]);
      await flushPromises();
      expect(call.mute.enabled$.value).toBe(true);
      expect(call.track.setEnabled).not.toHaveBeenCalled();
    });

    it("keeps Off after a publication receipt precedes track notification", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      vi.mocked(call.participation.publish).mockReturnValue(
        publication.promise,
      );
      call.mute.setEnabled$.value?.(true);
      publication.resolve(call.track);
      await flushPromises();
      call.mute.setEnabled$.value?.(false);
      call.tracks$.next([call.track]);
      expect(call.track.setEnabled).toHaveBeenCalledWith(false);
      await flushPromises();
      expect(call.muted$.value).toBe(true);
      expect(call.mute.enabled$.value).toBe(false);
    });

    it("requires the announced wrapper to acknowledge On after a mismatched deferred publication", async () => {
      const call = captureCall(source);
      const publication = Promise.withResolvers<typeof call.track>();
      const confirmation = Promise.withResolvers<void>();
      vi.mocked(call.participation.publish).mockReturnValue(
        publication.promise,
      );
      vi.mocked(call.track.setEnabled).mockImplementation(async (enabled) => {
        await confirmation.promise;
        call.muted$.next(!enabled);
        return enabled;
      });
      call.mute.setEnabled$.value?.(true);
      const other = call.createTrack("returned-before-announcement");
      publication.resolve(other);
      await flushPromises();
      call.muted$.next(true);
      call.tracks$.next([call.track]);
      await flushPromises();
      expect(call.track.setEnabled).toHaveBeenCalledWith(true);
      expect(call.mute.enabled$.value).toBe(false);
      confirmation.resolve();
      await flushPromises();
      expect(call.muted$.value).toBe(false);
      expect(call.mute.enabled$.value).toBe(true);
    });

    it("revokes a pending acknowledgment across A to B to A notifications", async () => {
      const call = captureCall(source);
      call.tracks$.next([call.track]);
      await flushPromises();
      const previous = Promise.withResolvers<void>();
      const confirmation = Promise.withResolvers<void>();
      let writes = 0;
      vi.mocked(call.track.setEnabled)
        .mockClear()
        .mockImplementation(async (enabled) => {
          writes++;
          if (writes === 1) await previous.promise;
          else {
            await confirmation.promise;
            call.muted$.next(!enabled);
          }
          return enabled;
        });
      call.mute.setEnabled$.value?.(true);
      const other = call.createTrack("middle-wrapper");
      call.tracks$.next([other]);
      call.tracks$.next([call.track]);
      previous.resolve();
      await flushPromises();
      expect(call.track.setEnabled).toHaveBeenCalledTimes(2);
      expect(call.mute.enabled$.value).toBe(false);
      confirmation.resolve();
      await flushPromises();
      expect(call.mute.enabled$.value).toBe(true);
    });

    it("rechecks the current track after an old source-wide Off finishes following a current refusal", async () => {
      const call = captureCall(source);
      call.tracks$.next([call.track]);
      await flushPromises();
      call.mute.setEnabled$.value?.(true);
      await flushPromises();
      const previous = Promise.withResolvers<void>();
      vi.mocked(call.track.setEnabled).mockImplementation(async (enabled) => {
        await previous.promise;
        call.muted$.next(!enabled);
        return enabled;
      });
      call.mute.setEnabled$.value?.(false);
      const setEnabled = vi
        .fn(async (enabled: boolean) => {
          call.muted$.next(!enabled);
          return Promise.resolve(enabled);
        })
        .mockResolvedValueOnce(true);
      const properties = { id: "current", muted$: call.muted$, setEnabled };
      const replacement =
        source === "microphone"
          ? mockAudioTrack(properties)
          : mockVideoTrack(properties);
      call.tracks$.next([replacement]);
      await flushPromises();
      expect(call.mute.enabled$.value).toBe(true);
      expect(setEnabled).toHaveBeenCalledTimes(1);
      previous.resolve();
      await flushPromises();
      expect(replacement.muted$.value).toBe(true);
      expect(setEnabled).toHaveBeenCalledTimes(2);
      expect(call.mute.enabled$.value).toBe(false);
      expect(call.mute.syncing$.value).toBe(false);
    });

    it.each(["publication", "track"] as const)(
      "protects known capture after a rejected %s On without waiting for another choice",
      async (route) => {
        const call = captureCall(source);
        await partiallyFailOn(call, route, "none");
        expect(call.track.setEnabled).toHaveBeenCalledWith(false);
        expect(call.muted$.value).toBe(true);
        expect(call.mute.enabled$.value).toBe(false);
        expect(call.mute.syncing$.value).toBe(false);
        expect(
          vi
            .mocked(call.track.setEnabled)
            .mock.calls.filter(([enabled]) => !enabled),
        ).toHaveLength(1);
      },
    );

    it.each([
      ["publication", "unknown"],
      ["publication", "refused"],
      ["track", "unknown"],
      ["track", "refused"],
    ] as const)(
      "stops after %s On and corrective Off is %s, then accepts explicit Off",
      async (route, correction) => {
        const call = captureCall(source);
        await partiallyFailOn(call, route, correction);
        expect(call.muted$.value).toBe(false);
        expect(call.mute.enabled$.value).toBe(correction === "refused");
        expect(call.mute.syncing$.value).toBe(false);
        expect(
          vi
            .mocked(call.track.setEnabled)
            .mock.calls.filter(([enabled]) => !enabled),
        ).toHaveLength(1);
        call.mute.setEnabled$.value?.(false);
        await flushPromises();
        expect(call.muted$.value).toBe(true);
        expect(call.mute.enabled$.value).toBe(false);
        expect(call.mute.syncing$.value).toBe(false);
        expect(
          vi
            .mocked(call.track.setEnabled)
            .mock.calls.filter(([enabled]) => !enabled),
        ).toHaveLength(2);
        expect(
          vi
            .mocked(call.track.setEnabled)
            .mock.calls.filter(([enabled]) => enabled),
        ).toHaveLength(route === "track" ? 1 : 0);
        expect(call.participation.publish).toHaveBeenCalledTimes(
          route === "publication" ? 1 : 0,
        );
      },
    );

    it.each([false, true])(
      "reapplies saved intent %s on eligibility restoration after protective Off fails",
      async (enabled) => {
        const call = captureCall(source);
        call.tracks$.next([call.track]);
        await flushPromises();
        call.mute.setEnabled$.value?.(true);
        await flushPromises();
        let attempts = 0;
        const failures = enabled ? 1 : 2;
        vi.mocked(call.track.setEnabled)
          .mockClear()
          .mockImplementation(async (target) => {
            if (!target && ++attempts <= failures)
              return Promise.reject(
                new Error("Mute failed with unknown state"),
              );
            call.muted$.next(!target);
            return Promise.resolve(target);
          });
        if (!enabled) {
          call.mute.setEnabled$.value?.(false);
          await flushPromises();
        }
        const available = call.available$.value;
        call.available$.next(new Map());
        await flushPromises();
        expect(call.mute.enabled$.value).toBe(false);
        expect(call.mute.setEnabled$.value).toBeNull();
        expect(call.muted$.value).toBe(false);
        call.available$.next(available);
        await flushPromises();
        expect(call.track.setEnabled).toHaveBeenLastCalledWith(enabled);
        expect(call.muted$.value).toBe(!enabled);
        expect(call.mute.enabled$.value).toBe(enabled);
        expect(call.mute.setEnabled$.value).toBeTypeOf("function");
        expect(call.mute.syncing$.value).toBe(false);
      },
    );

    it("replies with current Off when a queued host request is rejected after eligibility changes", async () => {
      const call = captureCall(source);
      call.tracks$.next([call.track]);
      await flushPromises();
      call.mute.setEnabled$.value?.(true);
      await flushPromises();
      const pending = Promise.withResolvers<void>();
      vi.mocked(call.track.setEnabled).mockImplementation(async (enabled) => {
        await pending.promise;
        call.muted$.next(!enabled);
        return enabled;
      });
      const reply = vi.fn();
      let requested = false;
      call.mute.syncing$.subscribe((syncing) => {
        if (!syncing || requested) return;
        requested = true;
        call.available$.next(new Map());
        call.deviceMute$.next({
          data:
            source === "microphone"
              ? { audio_enabled: true }
              : { video_enabled: true },
          reply,
        });
      });
      call.mute.setEnabled$.value?.(false);
      expect(reply).toHaveBeenCalledExactlyOnceWith({
        audio_enabled: false,
        video_enabled: false,
      });
      pending.resolve();
      await flushPromises();
      expect(call.mute.enabled$.value).toBe(false);
      expect(call.muted$.value).toBe(true);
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

function captureCall(
  source: "microphone" | "camera",
  options: {
    initiallyEnabled?: boolean;
    inputAvailable?: boolean;
    prepare?: (
      fixture: ReturnType<typeof captureFixture>,
    ) => ReturnType<typeof captureJoinPlan>;
  } = {},
) {
  const call = captureFixture(
    source,
    options.initiallyEnabled ?? false,
    options.inputAvailable ?? true,
  );
  const plan = options.prepare?.(call);
  createCallViewModel$(
    call.scope,
    call.participation,
    call.matrixRoom,
    call.mediaDevices,
    call.muteStates,
    {
      encryptionSystem: { kind: E2eeType.PER_PARTICIPANT },
      captureJoin: plan?.seeds,
      windowSize$: constant({ width: 1000, height: 800 }),
    },
    constant({}),
    constant({}),
  );
  return call;
}

function captureFixture(
  source: "microphone" | "camera",
  initiallyEnabled: boolean,
  inputAvailable: boolean,
) {
  const scope = testScope();
  const notifyDeviceMute = vi.fn(async () => {});
  const deviceMute$ = new Subject<
    HostRequest<DeviceMuteRequest, DeviceMuteState>
  >();
  const held$ = new BehaviorSubject(false);
  const hostBridge = {
    ...nullHostBridge,
    notifyDeviceMute,
    deviceMute$,
    interrupted$: held$,
  };
  const available$ = new BehaviorSubject(
    new Map<string, DeviceLabel>(
      inputAvailable ? [["input", { type: "name", name: "Input" }]] : [],
    ),
  );
  const input = { available$, selected$: constant(undefined), select: vi.fn() };
  const mediaDevices = mockMediaDevices({
    audioInput: input,
    videoInput: input,
  });
  const muteStates = new MuteStates(
    scope,
    mediaDevices,
    {
      audioEnabled: initiallyEnabled && source === "microphone",
      videoEnabled: initiallyEnabled && source === "camera",
    },
    hostBridge,
  );
  const tracks$ = new BehaviorSubject<
    (LocalAudioMediaTrack | LocalVideoMediaTrack)[]
  >([]);
  const interruption$ = new BehaviorSubject<
    ReturnType<typeof mockRTCParticipation>["interruption$"]["value"]
  >({ kind: "normal" });
  const participation = {
    ...mockRTCParticipation(scope, {
      localMember$: constant(
        mockRTCMember(true, { membership: localRtcMember, tracks$ }),
      ),
    }),
    interruption$,
  };
  const client = createClient({
    baseUrl: "https://example.org",
    userId: localRtcMember.userId,
    deviceId: localRtcMember.deviceId,
  });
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
    scope,
    matrixRoom: mockMatrixRoom({ client, getMembersWithMembership: () => [] }),
    mute: source === "microphone" ? muteStates.audio : muteStates.video,
    track: createTrack("original"),
    createTrack,
    muted$,
    participation,
    muteStates,
    mediaDevices,
    tracks$,
    available$,
    notifyDeviceMute,
    deviceMute$,
    held$,
    interruption$,
  };
}

async function partiallyFailOn(
  call: ReturnType<typeof captureCall>,
  route: "publication" | "track",
  correction: "none" | "unknown" | "refused",
): Promise<void> {
  if (route === "track") {
    call.tracks$.next([call.track]);
    await flushPromises();
  }
  let attempts = 0;
  vi.mocked(call.track.setEnabled)
    .mockClear()
    .mockImplementation(async (enabled) => {
      if (enabled) {
        call.muted$.next(false);
        return Promise.reject(new Error("Failed after enabling capture"));
      }
      attempts++;
      if (attempts === 1 && correction === "unknown")
        return Promise.reject(new Error("Corrective mute failed"));
      if (attempts === 1 && correction === "refused")
        return Promise.resolve(true);
      call.muted$.next(true);
      return Promise.resolve(false);
    });
  if (route === "publication") {
    vi.mocked(call.participation.publish).mockImplementation(async () => {
      call.muted$.next(false);
      call.tracks$.next([call.track]);
      return Promise.reject(new Error("Failed after enabling capture"));
    });
  }
  call.mute.setEnabled$.value?.(true);
  await flushPromises();
}
