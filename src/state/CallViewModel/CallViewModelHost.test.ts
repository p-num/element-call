/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import { BehaviorSubject, Subject } from "rxjs";
import {
  type CallInterruption,
  constant,
  E2eeType,
  type ParticipationState,
} from "@element-hq/matrixrtc-sdk";

import { MatrixRTCMode } from "../../config/ConfigOptions";
import {
  type HangupReply,
  type HangupRequest,
  type HostRequest,
  nullHostBridge,
} from "../../HostBridge";
import {
  flushPromises,
  mockAudioTrack,
  mockMatrixRoom,
  mockMediaDevices,
  mockMuteStates,
  mockRTCMember,
  mockRTCParticipation,
  mockVideoTrack,
  testScope,
} from "../../utils/test";
import { createCallViewModel$ } from "./CallViewModel";
import { withCallViewModel } from "./CallViewModelTestUtils";
import {
  aliceRtcMember,
  localRtcMember,
  localRtcMemberDevice2,
} from "../../utils/test-fixtures";
import {
  type SelectedAudioInputDevice,
  type SelectedDevice,
} from "../MediaDevices";

const withViewModel = withCallViewModel(MatrixRTCMode.Compatibility);

describe("call view model host integration", () => {
  it.each(Object.values(MatrixRTCMode))(
    "keeps an outgoing call pending until another person picks up in %s",
    async (mode) => {
      const rtcMembers$ = new BehaviorSubject([localRtcMember]);
      const participationState$ = new BehaviorSubject<ParticipationState>({
        kind: "connecting",
      });
      const notifyConnectionState = vi.fn().mockResolvedValue(undefined);
      withCallViewModel(mode)({ rtcMembers$, participationState$ }, () => {}, {
        waitForCallPickup: true,
        hostBridge: { ...nullHostBridge, notifyConnectionState },
      });
      participationState$.next({ kind: "connected" });
      rtcMembers$.next([localRtcMember, localRtcMemberDevice2]);
      expect(notifyConnectionState.mock.calls).toEqual([
        [{ connected: false }],
      ]);
      rtcMembers$.next([localRtcMember, aliceRtcMember]);
      participationState$.next({ kind: "reconnecting", reason: "media" });
      participationState$.next({ kind: "connected" });
      rtcMembers$.next([localRtcMember]);
      await flushPromises();
      expect(notifyConnectionState.mock.calls).toEqual([
        [{ connected: false }],
        [{ connected: true }],
        [{ connected: false }],
        [{ connected: true }],
        [{ connected: false }],
      ]);
    },
  );

  it("keeps the call view alive until a correlated departure reply is delivered", async () => {
    const requests = new Subject<
      HostRequest<HangupRequest, HangupReply | void>
    >();
    const result = Promise.withResolvers<boolean>();
    const history = Promise.withResolvers<void>();
    const events: string[] = [];
    const reply = vi.fn(() => {
      events.push("reply");
    });
    withViewModel(
      {},
      (vm, _session, { rtcParticipation }) => {
        vi.mocked(rtcParticipation.leave).mockReturnValue(result.promise);
        vm.leave$.subscribe(() => {
          events.push("close");
        });
        requests.next({ data: { wait_for_leave: true }, reply });
      },
      {
        hostBridge: { ...nullHostBridge, hangUp$: requests },
        requestHangupHistory: async () => {
          events.push("history");
          return history.promise;
        },
      },
    );
    await flushPromises();
    expect(events).toEqual([]);
    result.resolve(true);
    await flushPromises();
    expect(events).toEqual(["history"]);
    history.resolve();
    await flushPromises();
    expect(reply).toHaveBeenCalledExactlyOnceWith({ left: true });
    expect(events).toEqual(["history", "reply", "close"]);
  });

  it.each([undefined, null])(
    "still leaves after a legacy request with %j data",
    async (data) => {
      const requests = new Subject<
        HostRequest<HangupRequest, HangupReply | void>
      >();
      const result: string[] = [];
      const reply = vi.fn();
      withViewModel(
        {},
        (vm) => {
          vm.leave$.subscribe((reason) => {
            result.push(reason);
          });
          requests.next({ data, reply });
        },
        { hostBridge: { ...nullHostBridge, hangUp$: requests } },
      );
      expect(reply).toHaveBeenCalledExactlyOnceWith();
      await flushPromises();
      expect(result).toEqual(["user"]);
    },
  );

  it("does not confuse a join notification with actual local connection", async () => {
    const participationState$ = new BehaviorSubject<ParticipationState>({
      kind: "connecting",
    });
    const notifyJoined = vi.fn().mockResolvedValue(undefined);
    const notifyConnectionState = vi.fn().mockResolvedValue(undefined);
    withViewModel({ participationState$ }, () => {}, {
      hostBridge: { ...nullHostBridge, notifyJoined, notifyConnectionState },
    });
    expect(notifyJoined).toHaveBeenCalledOnce();
    expect(notifyConnectionState).toHaveBeenCalledExactlyOnceWith({
      connected: false,
    });
    participationState$.next({ kind: "connected" });
    participationState$.next({ kind: "connected" });
    participationState$.next({ kind: "reconnecting", reason: "media" });
    await flushPromises();
    expect(notifyConnectionState.mock.calls).toEqual([
      [{ connected: false }],
      [{ connected: true }],
      [{ connected: false }],
    ]);
  });

  it("defers setDevice during interrupted and resuming states and re-applies once normal", () => {
    const scope = testScope();
    const interruption$ = new BehaviorSubject<CallInterruption>({
      kind: "normal",
    });
    const micSetDevice = vi.fn().mockResolvedValue(undefined);
    const camSetDevice = vi.fn().mockResolvedValue(undefined);
    const microphone = mockAudioTrack({ setDevice: micSetDevice });
    const camera = mockVideoTrack({
      source: "camera",
      setDevice: camSetDevice,
    });
    const localMember$ = constant(
      mockRTCMember(true, {
        membership: localRtcMember,
        tracks$: constant([microphone, camera]),
      }),
    );
    const rtcParticipation = {
      ...mockRTCParticipation(scope, { localMember$ }),
      interruption$,
    };
    const audioInputSelected$ = new BehaviorSubject<
      SelectedAudioInputDevice | undefined
    >({ id: "mic-1", hardwareDeviceChange$: new Subject() });
    const videoInputSelected$ = new BehaviorSubject<SelectedDevice | undefined>(
      { id: "cam-1" },
    );
    const mediaDevices = mockMediaDevices({
      audioInput: {
        available$: constant(new Map()),
        selected$: audioInputSelected$,
        select: vi.fn(),
      },
      videoInput: {
        available$: constant(new Map()),
        selected$: videoInputSelected$,
        select: vi.fn(),
      },
    });
    const room = mockMatrixRoom({
      client: {
        getUserId: () => localRtcMember.userId,
        getDeviceId: () => localRtcMember.deviceId,
      } as never,
      getMembersWithMembership: () => [],
    });

    createCallViewModel$(
      scope,
      rtcParticipation,
      room,
      mediaDevices,
      mockMuteStates(),
      {
        encryptionSystem: { kind: E2eeType.NONE },
        windowSize$: constant({ width: 1000, height: 800 }),
      },
      constant({}),
      constant({}),
    );

    expect(micSetDevice).toHaveBeenCalledExactlyOnceWith("mic-1");
    expect(camSetDevice).toHaveBeenCalledExactlyOnceWith("cam-1");
    micSetDevice.mockClear();
    camSetDevice.mockClear();

    // Bluetooth/AirPods devicechange during interrupted & resuming must not
    // invoke setDevice (which would cancel pendingRecovery / delayedRetry).
    interruption$.next({ kind: "interrupted" });
    audioInputSelected$.next({
      id: "airpods-held",
      hardwareDeviceChange$: new Subject(),
    });
    videoInputSelected$.next({ id: "cam-held" });
    expect(micSetDevice).not.toHaveBeenCalled();
    expect(camSetDevice).not.toHaveBeenCalled();

    interruption$.next({ kind: "resuming" });
    audioInputSelected$.next({
      id: "airpods-resuming",
      hardwareDeviceChange$: new Subject(),
    });
    videoInputSelected$.next({ id: "cam-resuming" });
    interruption$.next({ kind: "resuming", ready: ["microphone"] });
    expect(micSetDevice).not.toHaveBeenCalled();
    expect(camSetDevice).not.toHaveBeenCalled();

    // Partial recovery: microphone is ready while camera stays unavailable.
    interruption$.next({
      kind: "unavailable",
      sources: ["camera"],
      ready: ["microphone"],
    });
    expect(micSetDevice).toHaveBeenCalledExactlyOnceWith("airpods-resuming");
    expect(camSetDevice).not.toHaveBeenCalled();
    micSetDevice.mockClear();

    // Returning to normal re-applies the deferred camera device cleanly.
    interruption$.next({ kind: "normal" });
    expect(camSetDevice).toHaveBeenCalledExactlyOnceWith("cam-resuming");
    expect(micSetDevice).not.toHaveBeenCalled();
  });
});
