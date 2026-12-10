/*
Copyright 2025-2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BehaviorSubject, NEVER, Subject } from "rxjs";
import { logger } from "matrix-js-sdk/lib/logger";

import {
  type DeviceMuteRequest,
  type DeviceMuteState,
  type HostBridge,
  type HostRequest,
  nullHostBridge,
} from "../HostBridge";
import { MuteStates, MuteState } from "./MuteStates";
import {
  type AudioOutputDeviceLabel,
  type DeviceLabel,
  type MediaDevice,
  type SelectedAudioInputDevice,
  type SelectedAudioOutputDevice,
  type SelectedDevice,
} from "./MediaDevices";
import { constant } from "./Behavior";
import { ObservableScope } from "./ObservableScope";
import { flushPromises, mockMediaDevices } from "../utils/test";
import { initializeWidget } from "../widget";
initializeWidget();

const getUrlParams = vi.hoisted(() => vi.fn(() => ({})));
vi.mock("../UrlParams", () => ({ getUrlParams }));

let testScope: ObservableScope;

beforeEach(() => {
  testScope = new ObservableScope();
});

afterEach(() => {
  testScope.end();
});

describe("MuteState", () => {
  test("accepts choices during a hold while an obsolete enable is outstanding", async () => {
    const held = new BehaviorSubject(false);
    const device = {
      ...mockMediaDevices({}).audioInput,
      available$: constant(
        new Map<string, DeviceLabel>([["mic", { type: "name", name: "Mic" }]]),
      ),
    };
    const mute = new MuteState(testScope, device, false, constant(false), held);
    const enabling = Promise.withResolvers<boolean>();
    const handler = vi.fn(async (on: boolean) =>
      on ? enabling.promise : Promise.resolve(false),
    );
    bindHandler(mute, handler);
    mute.setEnabled$.value?.(true);
    expect(handler).toHaveBeenCalledWith(true);

    held.next(true);
    mute.setEnabled$.value?.(false);
    expect(mute.syncing$.value).toBe(false);
    expect(mute.enabled$.value).toBe(false);
    expect(mute.captureIntent$.value).toBe(false);
    mute.toggle$.value?.();
    expect(mute.captureIntent$.value).toBe(true);
    expect(mute.enabled$.value).toBe(true);
    expect(handler.mock.calls.filter(([on]) => on)).toHaveLength(1);
    mute.toggle$.value?.();
    enabling.resolve(true);
    await flushPromises();
    held.next(false);
    expect(mute.captureIntent$.value).toBe(false);
    expect(mute.enabled$.value).toBe(false);
  });

  test.each([true, false])(
    "restores truthful capture display after SDK recovery with latest choice %s",
    (choice) => {
      const device = {
        ...mockMediaDevices({}).audioInput,
        available$: constant(
          new Map<string, DeviceLabel>([
            ["mic", { type: "name", name: "Mic" }],
          ]),
        ),
      };
      const mute = new MuteState(testScope, device, true, constant(false));
      const binding = mute.bindCapture({
        publish: async () => Promise.reject(new Error("Unexpected publish")),
        seed: mute.captureJoinDecision(),
      });
      binding.captureAvailable(false);
      expect(mute.enabled$.value).toBe(false);
      if (!choice) mute.setEnabled$.value?.(false);
      binding.captureAvailable(true);
      expect(mute.enabled$.value).toBe(choice);
      expect(mute.captureIntent$.value).toBe(choice);
    },
  );

  test("keeps a late device muted when capture is refused", async () => {
    const available$ = new BehaviorSubject(new Map<string, DeviceLabel>());
    const device = {
      available$,
      selected$: constant({ id: "late" }),
      select(): void {},
    } as unknown as MediaDevice<DeviceLabel, SelectedDevice>;
    const mute = new MuteState(testScope, device, true, constant(false));
    const handler = vi.fn(async () => Promise.resolve(false));
    bindHandler(mute, handler);
    available$.next(new Map([["late", { type: "name", name: "Late device" }]]));
    await flushPromises();
    expect(handler).toHaveBeenCalledExactlyOnceWith(true);
    expect(mute.enabled$.value).toBe(false);
    expect(mute.syncing$.value).toBe(false);
  });

  test("does not enable a late camera when the call starts with video muted", async () => {
    const available$ = new BehaviorSubject(new Map<string, DeviceLabel>());
    const device = {
      available$,
      selected$: constant({ id: "late" }),
      select(): void {},
    } as unknown as MediaDevice<DeviceLabel, SelectedDevice>;
    const mute = new MuteState(testScope, device, false, constant(false));
    const handler = vi.fn(async (enabled: boolean) => Promise.resolve(enabled));
    bindHandler(mute, handler);
    available$.next(new Map([["late", { type: "name", name: "Late camera" }]]));
    await flushPromises();
    expect(handler).not.toHaveBeenCalled();
    expect(mute.enabled$.value).toBe(false);
  });

  test("does not recapture when the available input list changes", async () => {
    const available$ = new BehaviorSubject(new Map<string, DeviceLabel>());
    const device = {
      available$,
      selected$: constant({ id: "late" }),
      select(): void {},
    } as unknown as MediaDevice<DeviceLabel, SelectedDevice>;
    const mute = new MuteState(testScope, device, true, constant(false));
    const handler = vi.fn(async (enabled: boolean) => Promise.resolve(enabled));
    bindHandler(mute, handler);
    available$.next(new Map([["late", { type: "name", name: "Late device" }]]));
    await flushPromises();
    available$.next(
      new Map([["late", { type: "name", name: "Renamed device" }]]),
    );
    await flushPromises();
    expect(handler).toHaveBeenCalledExactlyOnceWith(true);
    expect(mute.enabled$.value).toBe(true);
  });

  test("publishes a late-discovered device through the installed handler", async () => {
    const available$ = new BehaviorSubject(new Map<string, DeviceLabel>());
    const device = {
      available$,
      selected$: constant({ id: "late" }),
      select(): void {},
    } as unknown as MediaDevice<DeviceLabel, SelectedDevice>;
    const mute = new MuteState(testScope, device, true, constant(false));
    const publication = Promise.withResolvers<boolean>();
    const handler = vi.fn(async () => publication.promise);
    expect(mute.enabled$.value).toBe(false);
    bindHandler(mute, handler);

    available$.next(new Map([["late", { type: "name", name: "Late device" }]]));
    await flushPromises();
    expect(handler).toHaveBeenCalledExactlyOnceWith(true);
    expect(mute.enabled$.value).toBe(false);
    expect(mute.syncing$.value).toBe(true);

    publication.resolve(true);
    await flushPromises();
    expect(mute.enabled$.value).toBe(true);
    expect(mute.syncing$.value).toBe(false);
  });

  test("applies a pending lobby choice through the newly installed call handler", async () => {
    const device = {
      available$: constant(new Map([["mic", "Microphone"]])),
      selected$: constant(undefined),
      select: vi.fn(),
    };
    const mute = new MuteState(testScope, device, false, constant(false));
    mute.setEnabled$.value?.(true);
    const handler = vi.fn(async (desired: boolean) => Promise.resolve(desired));
    bindHandler(mute, handler);
    await flushPromises();
    expect(handler).toHaveBeenCalledExactlyOnceWith(true);
    expect(mute.enabled$.value).toBe(true);
  });

  test.each([false, true])(
    "reapplies off when an older capture rejects after changing the device (forced %s)",
    async (forced) => {
      const device = {
        available$: constant(new Map([["mic", "Microphone"]])),
        selected$: constant(undefined),
        select: vi.fn(),
      };
      const force$ = new BehaviorSubject(false);
      const mute = new MuteState(testScope, device, false, force$);
      const pending = Promise.withResolvers<void>();
      let capturing = false;
      bindHandler(mute, async (enabled) => {
        if (enabled) await pending.promise;
        capturing = enabled;
        if (enabled) throw new Error("failed after enabling the device");
        return capturing;
      });
      mute.setEnabled$.value?.(true);
      mute.setEnabled$.value?.(false);
      if (forced) force$.next(true);
      await flushPromises();
      pending.resolve();
      await flushPromises();
      expect(capturing).toBe(false);
      expect(mute.enabled$.value).toBe(false);
      expect(mute.syncing$.value).toBe(false);
    },
  );

  test("keeps the microphone off when its input disappears and returns", async () => {
    const input = new Map<string, DeviceLabel>([
      ["mic", { type: "name", name: "Microphone" }],
    ]);
    const available$ = new BehaviorSubject(input);
    const mute = new MuteState(
      testScope,
      { available$, selected$: constant(undefined), select: vi.fn() },
      true,
      constant(false),
    );
    const handler = vi.fn(async (enabled: boolean) => Promise.resolve(enabled));
    bindHandler(mute, handler);
    mute.setEnabled$.value?.(false);
    await flushPromises();
    available$.next(new Map());
    available$.next(input);
    await flushPromises();
    expect(handler).not.toHaveBeenCalledWith(true);
    expect(mute.enabled$.value).toBe(false);
  });

  test.each(["forced", "restored", "disposed"] as const)(
    "settles an old camera enable with controls %s",
    async (lifetime) => {
      const forced$ = new BehaviorSubject(false);
      const device = {
        available$: constant(new Map([["camera", "Camera"]])),
        selected$: constant(undefined),
        select: vi.fn(),
      };
      const mute = new MuteState(testScope, device, false, forced$);
      const first = Promise.withResolvers<void>();
      let capturing = false;
      const handler = vi.fn(async (enabled: boolean) => {
        if (enabled) await first.promise;
        capturing = enabled;
        return capturing;
      });
      bindHandler(mute, handler);
      mute.setEnabled$.value?.(true);
      mute.setEnabled$.value?.(false);
      forced$.next(true);
      if (lifetime === "restored") forced$.next(false);
      await flushPromises();
      expect(capturing).toBe(false);
      if (lifetime === "disposed") testScope.end();
      handler.mockClear();
      first.resolve();
      await flushPromises();
      if (lifetime === "disposed") expect(handler).not.toHaveBeenCalled();
      else {
        expect(capturing).toBe(false);
        expect(handler).toHaveBeenCalledExactlyOnceWith(false);
        expect(mute.enabled$.value).toBe(false);
      }
    },
  );

  test("rejects a retained control after eligibility is restored", async () => {
    const forced$ = new BehaviorSubject(false);
    const mute = new MuteState(
      testScope,
      {
        available$: constant(new Map([["mic", "Microphone"]])),
        selected$: constant(undefined),
        select: vi.fn(),
      },
      false,
      forced$,
    );
    const handler = vi.fn(async (enabled: boolean) => Promise.resolve(enabled));
    bindHandler(mute, handler);
    const stale = mute.setEnabled$.value;
    forced$.next(true);
    forced$.next(false);
    stale?.(true);
    await flushPromises();
    expect(mute.enabled$.value).toBe(false);
    expect(handler).not.toHaveBeenCalledWith(true);
    mute.setEnabled$.value?.(true);
    await flushPromises();
    expect(mute.enabled$.value).toBe(true);
  });

  test("ignores a retired participant's completion and track callback", async () => {
    const mute = new MuteState(
      testScope,
      {
        available$: constant(new Map([["mic", "Microphone"]])),
        selected$: constant(undefined),
        select: vi.fn(),
      },
      false,
      constant(false),
    );
    const pending = Promise.withResolvers<boolean>();
    const oldTrack = {
      setEnabled: vi.fn(async (enabled: boolean) => Promise.resolve(enabled)),
    };
    const old = mute.bindCapture({
      publish: async () => ({
        track: oldTrack,
        enabled: await pending.promise,
      }),
    });
    mute.setEnabled$.value?.(true);
    mute.setEnabled$.value?.(false);
    old.dispose();
    const current = vi.fn(async (enabled: boolean) => Promise.resolve(enabled));
    const currentTrack = { setEnabled: current };
    mute.bindCapture({
      initialTrack: currentTrack,
      publish: async () =>
        Promise.resolve({ track: currentTrack, enabled: true }),
    });
    await flushPromises();
    mute.setEnabled$.value?.(true);
    await flushPromises();
    expect(mute.enabled$.value).toBe(true);
    current.mockClear();
    const retiredTrack = {
      setEnabled: vi.fn(async (enabled: boolean) => Promise.resolve(enabled)),
    };
    old.trackChanged(retiredTrack);
    pending.resolve(true);
    await flushPromises();
    expect(mute.enabled$.value).toBe(true);
    expect(mute.syncing$.value).toBe(false);
    expect(current).not.toHaveBeenCalled();
    expect(retiredTrack.setEnabled).not.toHaveBeenCalled();
  });

  test("keeps Off when a syncing observer requests it during an enable dispatch", async () => {
    const mute = new MuteState(
      testScope,
      {
        available$: constant(new Map([["mic", "Microphone"]])),
        selected$: constant(undefined),
        select: vi.fn(),
      },
      false,
      constant(false),
    );
    const pending = Promise.withResolvers<void>();
    let capturing = false;
    const effect = vi.fn(async (enabled: boolean) => {
      if (enabled) await pending.promise;
      capturing = enabled;
      return enabled;
    });
    bindHandler(mute, effect);
    const states: boolean[] = [];
    mute.enabled$.subscribe((enabled) => states.push(enabled));
    mute.syncing$.subscribe((syncing) => {
      if (syncing) mute.setEnabled$.value?.(false);
    });
    mute.setEnabled$.value?.(true);
    expect(effect).toHaveBeenCalledWith(false);
    pending.resolve();
    await flushPromises();
    expect(capturing).toBe(false);
    expect(states).not.toContain(true);
    expect(mute.syncing$.value).toBe(false);
  });

  test("should automatically mute if force mute is set", async () => {
    const forceMute$ = new BehaviorSubject<boolean>(false);

    const deviceStub = {
      available$: constant(
        new Map<string, DeviceLabel>([
          ["fbac11", { type: "name", name: "HD Camera" }],
        ]),
      ),
      selected$: constant({ id: "fbac11" }),
      select(): void {},
    } as unknown as MediaDevice<DeviceLabel, SelectedDevice>;

    const muteState = new MuteState(testScope, deviceStub, true, forceMute$);
    let lastEnabled: boolean = false;
    muteState.enabled$.subscribe((enabled) => {
      lastEnabled = enabled;
    });
    let setEnabled: ((enabled: boolean) => void) | null = null;
    muteState.setEnabled$.subscribe((setter) => {
      setEnabled = setter;
    });

    await flushPromises();

    setEnabled!(true);
    await flushPromises();
    expect(lastEnabled).toBe(true);

    // Now force mute
    forceMute$.next(true);
    await flushPromises();
    // Should automatically mute
    expect(lastEnabled).toBe(false);

    // Try to unmute can not work
    expect(setEnabled).toBeNull();

    // Disable force mute
    forceMute$.next(false);
    await flushPromises();

    expect(lastEnabled).toBe(true);

    // But yet it can be unmuted now
    expect(setEnabled).not.toBeNull();

    setEnabled!(true);
    await flushPromises();
    expect(lastEnabled).toBe(true);
  });

  test("should ignore toggle while syncing but still process set requests", async () => {
    const deviceStub = {
      available$: constant(
        new Map<string, DeviceLabel>([
          ["mic", { type: "name", name: "Microphone" }],
        ]),
      ),
      selected$: constant({ id: "mic" }),
      select(): void {},
    } as unknown as MediaDevice<DeviceLabel, SelectedDevice>;

    const muteState = new MuteState(
      testScope,
      deviceStub,
      false,
      constant(false),
    );

    const first = Promise.withResolvers<boolean>();
    const second = Promise.withResolvers<boolean>();
    const handler = vi
      .fn<(desired: boolean) => Promise<boolean>>()
      .mockImplementationOnce(async () => first.promise)
      .mockImplementationOnce(async () => second.promise)
      .mockImplementation(async (enabled) => Promise.resolve(enabled));
    bindHandler(muteState, handler);

    const syncingValues: boolean[] = [];
    muteState.syncing$.subscribe((syncing) => {
      syncingValues.push(syncing);
    });

    let setEnabled: ((enabled: boolean) => void) | null = null;
    muteState.setEnabled$.subscribe((setter) => {
      setEnabled = setter;
    });
    let toggle: (() => void) | null = null;
    muteState.toggle$.subscribe((toggleFn) => {
      toggle = toggleFn;
    });

    await flushPromises();

    // Start syncing by requesting unmute.
    toggle!();
    await flushPromises();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenNthCalledWith(1, true);

    // Toggle requests are ignored while syncing.
    toggle!();
    await flushPromises();
    expect(handler).toHaveBeenCalledTimes(1);

    // setEnabled still updates latest desired state while syncing (push-to-talk).
    setEnabled!(false);
    await flushPromises();
    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenNthCalledWith(2, false);

    first.resolve(true);
    await flushPromises();
    expect(handler).toHaveBeenCalledTimes(2);
    expect(syncingValues.at(-1)).toBe(true);

    second.resolve(false);
    await flushPromises();
    expect(handler).toHaveBeenCalledTimes(3);
    expect(handler).toHaveBeenLastCalledWith(false);
    expect(syncingValues).toContain(true);
    expect(syncingValues.at(-1)).toBe(false);
  });
});

describe("MuteStates", () => {
  test.each(["footer", "eligibility"] as const)(
    "accepts a queued host choice before later %s input",
    async (laterInput) => {
      const deviceMute$ = new Subject<
        HostRequest<DeviceMuteRequest, DeviceMuteState>
      >();
      const available = new Map<string, DeviceLabel>([
        ["input", { type: "name", name: "Input" }],
      ]);
      const audioAvailable$ = new BehaviorSubject(available);
      const videoAvailable$ = new BehaviorSubject(available);
      const notifyDeviceMute = vi.fn(async (_state: DeviceMuteState) =>
        Promise.resolve(),
      );
      const mute = new MuteStates(
        testScope,
        mockMediaDevices({
          audioInput: { ...aAudioInput(), available$: audioAvailable$ },
          videoInput: { ...aVideoInput(), available$: videoAvailable$ },
        }),
        { audioEnabled: true, videoEnabled: false },
        { ...nullHostBridge, deviceMute$, notifyDeviceMute },
      );
      const camera = { enabled: false };
      bindHandler(mute.video, async (enabled) => {
        camera.enabled = enabled;
        return Promise.resolve(enabled);
      });
      await flushPromises();
      const reply = vi.fn();
      let reenter = true;
      notifyDeviceMute.mockImplementation(async (state) => {
        if (state.audio_enabled || !reenter) return Promise.resolve();
        reenter = false;
        deviceMute$.next({ data: { video_enabled: true }, reply });
        if (laterInput === "footer") mute.video.setEnabled$.value?.(false);
        else videoAvailable$.next(new Map());
        return Promise.resolve();
      });

      audioAvailable$.next(new Map());
      await flushPromises();
      if (laterInput === "eligibility") {
        videoAvailable$.next(available);
        await flushPromises();
      }

      expect.soft(reply).toHaveBeenCalledExactlyOnceWith({
        audio_enabled: false,
        video_enabled: true,
      });
      expect.soft(camera.enabled).toBe(laterInput === "eligibility");
      expect.soft(mute.video.enabled$.value).toBe(laterInput === "eligibility");
      expect(notifyDeviceMute).toHaveBeenLastCalledWith({
        audio_enabled: false,
        video_enabled: laterInput === "eligibility",
      });
    },
  );

  test("delivers a request queued by a throwing host reply", async () => {
    const deviceMute$ = new Subject<
      HostRequest<DeviceMuteRequest, DeviceMuteState>
    >();
    const mute = new MuteStates(
      testScope,
      mockMediaDevices({ videoInput: aVideoInput() }),
      { audioEnabled: false, videoEnabled: false },
      { ...nullHostBridge, deviceMute$ },
    );
    const nestedReply = vi.fn();
    const warn = vi.spyOn(logger, "warn");
    const failure = new Error("Host reply failed");
    const reply = vi.fn(() => {
      deviceMute$.next({ data: { video_enabled: false }, reply: nestedReply });
      throw failure;
    });

    deviceMute$.next({ data: { video_enabled: true }, reply });
    await flushPromises();

    expect(reply).toHaveBeenCalledExactlyOnceWith({
      audio_enabled: false,
      video_enabled: true,
    });
    expect(nestedReply).toHaveBeenCalledExactlyOnceWith({
      audio_enabled: false,
      video_enabled: false,
    });
    expect(warn).toHaveBeenCalledWith(
      "Could not reply to host mute request",
      failure,
    );
    warn.mockRestore();
    expect(mute.video.enabled$.value).toBe(false);
  });

  test("retains a queued camera effect until its later disposal", async () => {
    const deviceMute$ = new Subject<
      HostRequest<DeviceMuteRequest, DeviceMuteState>
    >();
    const mute = new MuteStates(
      testScope,
      mockMediaDevices({ videoInput: aVideoInput() }),
      { audioEnabled: true, videoEnabled: false },
      { ...nullHostBridge, deviceMute$ },
    );
    const videoTrack = {
      setEnabled: vi.fn(async (enabled: boolean) => Promise.resolve(enabled)),
    };
    const video = mute.video.bindCapture({
      initialTrack: videoTrack,
      seed: mute.video.captureJoinDecision(),
      publish: async () =>
        Promise.resolve({ track: videoTrack, enabled: true }),
    });
    video.trackChanged(videoTrack);
    bindHandler(mute.audio, async (enabled) => {
      if (!enabled) video.dispose();
      return Promise.resolve(enabled);
    });
    await flushPromises();
    videoTrack.setEnabled.mockClear();

    deviceMute$.next({
      data: { audio_enabled: false, video_enabled: true },
      reply: vi.fn(),
    });
    await flushPromises();

    expect(videoTrack.setEnabled).toHaveBeenCalledExactlyOnceWith(true);
  });

  test("keeps independent call instances responsive during a host reply", () => {
    const first$ = new Subject<
      HostRequest<DeviceMuteRequest, DeviceMuteState>
    >();
    const second$ = new Subject<
      HostRequest<DeviceMuteRequest, DeviceMuteState>
    >();
    for (const deviceMute$ of [first$, second$]) {
      new MuteStates(
        testScope,
        mockMediaDevices({ videoInput: aVideoInput() }),
        { audioEnabled: false, videoEnabled: false },
        { ...nullHostBridge, deviceMute$ },
      );
    }
    const secondReply = vi.fn();
    let repliesDuringFirstReply = 0;
    const firstReply = vi.fn(() => {
      second$.next({ data: { video_enabled: true }, reply: secondReply });
      repliesDuringFirstReply = secondReply.mock.calls.length;
    });

    first$.next({ data: {}, reply: firstReply });

    expect(firstReply).toHaveBeenCalledOnce();
    expect(repliesDuringFirstReply).toBe(1);
    expect(secondReply).toHaveBeenCalledExactlyOnceWith({
      audio_enabled: false,
      video_enabled: true,
    });
  });

  test.each([false, true])(
    "preserves newer camera Off during a reentrant combined request (host %s)",
    async (fromHost) => {
      const deviceMute$ = new Subject<
        HostRequest<DeviceMuteRequest, DeviceMuteState>
      >();
      const available$ = new BehaviorSubject(
        new Map<string, DeviceLabel>([
          ["mic", { type: "name", name: "Microphone" }],
        ]),
      );
      const notifyDeviceMute = vi.fn(async (_state: DeviceMuteState) => {});
      const mute = new MuteStates(
        testScope,
        mockMediaDevices({
          audioInput: { ...aAudioInput(), available$ },
          videoInput: aVideoInput(),
        }),
        { audioEnabled: true, videoEnabled: false },
        { ...nullHostBridge, deviceMute$, notifyDeviceMute },
      );
      const camera = { enabled: false };
      bindHandler(mute.audio, async (enabled) => {
        if (!enabled) available$.next(new Map());
        return Promise.resolve(enabled);
      });
      bindHandler(mute.video, async (enabled) => {
        camera.enabled = enabled;
        return Promise.resolve(enabled);
      });
      await flushPromises();
      const nestedReply = vi.fn();
      let reenter = true;
      notifyDeviceMute.mockImplementation(async (state) => {
        if (state.audio_enabled || !reenter) return Promise.resolve();
        reenter = false;
        if (fromHost) {
          deviceMute$.next({
            data: { video_enabled: false },
            reply: nestedReply,
          });
        } else {
          mute.video.setEnabled$.value?.(false);
        }
        return Promise.resolve();
      });

      deviceMute$.next({
        data: { audio_enabled: false, video_enabled: true },
        reply: vi.fn(),
      });
      await flushPromises();

      if (fromHost) {
        expect.soft(nestedReply).toHaveBeenCalledExactlyOnceWith({
          audio_enabled: false,
          video_enabled: false,
        });
      }
      expect.soft(camera.enabled).toBe(false);
      expect.soft(mute.video.enabled$.value).toBe(false);
      expect(notifyDeviceMute).toHaveBeenLastCalledWith({
        audio_enabled: false,
        video_enabled: false,
      });
    },
  );

  function aAudioOutputDevices(): MediaDevice<
    AudioOutputDeviceLabel,
    SelectedAudioOutputDevice
  > {
    const selected$ = new BehaviorSubject<
      SelectedAudioOutputDevice | undefined
    >({
      id: "default",
      virtualEarpiece: false,
    });
    return {
      available$: constant(
        new Map<string, AudioOutputDeviceLabel>([
          ["default", { type: "speaker" }],
          ["0000", { type: "speaker" }],
          ["1111", { type: "earpiece" }],
          ["222", { type: "name", name: "Bluetooth Speaker" }],
        ]),
      ),
      selected$,
      select(id: string): void {
        if (!this.available$.getValue().has(id)) {
          logger.warn(`Attempted to select unknown device id: ${id}`);
          return;
        }
        selected$.next({
          id,
          /** For test purposes we ignore this */
          virtualEarpiece: false,
        });
      },
    };
  }

  function aVideoInput(): MediaDevice<DeviceLabel, SelectedDevice> {
    const selected$ = new BehaviorSubject<SelectedDevice | undefined>(
      undefined,
    );
    return {
      available$: constant(
        new Map<string, DeviceLabel>([
          ["0000", { type: "name", name: "HD Camera" }],
          ["1111", { type: "name", name: "WebCam Pro" }],
        ]),
      ),
      selected$,
      select(id: string): void {
        if (!this.available$.getValue().has(id)) {
          logger.warn(`Attempted to select unknown device id: ${id}`);
          return;
        }
        selected$.next({ id });
      },
    };
  }

  function aAudioInput(): MediaDevice<DeviceLabel, SelectedAudioInputDevice> {
    return {
      available$: constant(
        new Map<string, DeviceLabel>([
          ["mic0", { type: "name", name: "Built-in Microphone" }],
        ]),
      ),
      selected$: constant({ id: "mic0", hardwareDeviceChange$: NEVER }),
      select(): void {},
    };
  }

  test("only reports the latest host choice while repairing an older camera enable", async () => {
    const deviceMute$ = new Subject<
      HostRequest<DeviceMuteRequest, DeviceMuteState>
    >();
    const notifyDeviceMute = vi.fn(async () => Promise.resolve());
    const mute = new MuteStates(
      testScope,
      mockMediaDevices({ videoInput: aVideoInput() }),
      { audioEnabled: false, videoEnabled: false },
      { ...nullHostBridge, deviceMute$, notifyDeviceMute },
    );
    const pending = Promise.withResolvers<void>();
    let capturing = false;
    const handler = vi.fn(async (enabled: boolean) => {
      if (enabled) await pending.promise;
      capturing = enabled;
      return capturing;
    });
    bindHandler(mute.video, handler);
    deviceMute$.next({ data: { video_enabled: true }, reply: vi.fn() });
    const reply = vi.fn();
    deviceMute$.next({ data: { video_enabled: false }, reply });
    expect(reply).toHaveBeenCalledExactlyOnceWith({
      audio_enabled: false,
      video_enabled: false,
    });
    notifyDeviceMute.mockClear();
    pending.resolve();
    await flushPromises();
    expect(notifyDeviceMute).not.toHaveBeenCalledWith({
      audio_enabled: false,
      video_enabled: true,
    });
    expect(handler).toHaveBeenLastCalledWith(false);
    expect(capturing).toBe(false);
  });

  test("acknowledges a reentrant host choice only after Bend accepts it", async () => {
    const output = aAudioOutputDevices();
    const deviceMute$ = new Subject<
      HostRequest<DeviceMuteRequest, DeviceMuteState>
    >();
    const mute = new MuteStates(
      testScope,
      mockMediaDevices({
        audioOutput: output,
        videoInput: aVideoInput(),
      }),
      { audioEnabled: false, videoEnabled: false },
      { ...nullHostBridge, deviceMute$ },
    );
    const publication = Promise.withResolvers<boolean>();
    bindHandler(mute.video, async (enabled) =>
      enabled ? publication.promise : false,
    );
    const reply = vi.fn();
    let requested = false;
    mute.video.syncing$.subscribe((syncing) => {
      if (!syncing || requested) return;
      requested = true;
      output.select("1111");
      deviceMute$.next({ data: { video_enabled: true }, reply });
    });
    mute.video.setEnabled$.value?.(true);
    expect(reply).toHaveBeenCalledExactlyOnceWith({
      audio_enabled: false,
      video_enabled: false,
    });
    publication.resolve(true);
    await flushPromises();
    expect(mute.video.enabled$.value).toBe(false);
    expect(mute.video.setEnabled$.value).toBeNull();
  });

  test("keeps the host informed and applies its mute requests", async () => {
    const deviceMute$ = new Subject<
      HostRequest<DeviceMuteRequest, DeviceMuteState>
    >();
    const notifyDeviceMute = vi.fn(async (): Promise<void> => {});
    const hostBridge: HostBridge = {
      ...nullHostBridge,
      notifyDeviceMute,
      deviceMute$,
    };
    const muteStates = new MuteStates(
      testScope,
      mockMediaDevices({
        audioInput: aAudioInput(),
        videoInput: aVideoInput(),
      }),
      { audioEnabled: true, videoEnabled: false },
      hostBridge,
    );
    await flushPromises();

    // The host hears the state we started in
    expect(notifyDeviceMute).toHaveBeenLastCalledWith({
      audio_enabled: true,
      video_enabled: false,
    });

    // The host asks for the camera on, saying nothing about the microphone,
    // which is left as it is
    const reply = vi.fn();
    deviceMute$.next({ data: { video_enabled: true }, reply });
    await flushPromises();
    expect(reply).toHaveBeenCalledExactlyOnceWith({
      audio_enabled: true,
      video_enabled: true,
    });
    expect(muteStates.audio.enabled$.value).toBe(true);
    expect(muteStates.video.enabled$.value).toBe(true);
    expect(notifyDeviceMute).toHaveBeenLastCalledWith({
      audio_enabled: true,
      video_enabled: true,
    });

    // Then for everything off
    const replyAgain = vi.fn();
    deviceMute$.next({
      data: { audio_enabled: false, video_enabled: false },
      reply: replyAgain,
    });
    await flushPromises();
    expect(replyAgain).toHaveBeenCalledExactlyOnceWith({
      audio_enabled: false,
      video_enabled: false,
    });
    expect(muteStates.audio.enabled$.value).toBe(false);
    expect(muteStates.video.enabled$.value).toBe(false);
    expect(notifyDeviceMute).toHaveBeenLastCalledWith({
      audio_enabled: false,
      video_enabled: false,
    });
  });

  test("should mute camera when in earpiece mode", async () => {
    const audioOutputDevice = aAudioOutputDevices();

    const mediaDevices = mockMediaDevices({
      audioOutput: audioOutputDevice,
      videoInput: aVideoInput(),
      // other devices are not relevant for this test
    });
    const muteStates = new MuteStates(
      testScope,
      mediaDevices,
      { audioEnabled: false, videoEnabled: false },
      nullHostBridge,
    );

    let latestSyncedState: boolean | null = null;
    bindHandler(
      muteStates.video,
      async (enabled: boolean): Promise<boolean> => {
        logger.info(`Video mute state set to: ${enabled}`);
        latestSyncedState = enabled;
        return Promise.resolve(enabled);
      },
    );

    let lastVideoEnabled: boolean = false;
    muteStates.video.enabled$.subscribe((enabled) => {
      lastVideoEnabled = enabled;
    });

    expect(muteStates.video.setEnabled$.value).toBeDefined();
    muteStates.video.setEnabled$.value?.(true);
    await flushPromises();

    expect(lastVideoEnabled).toBe(true);

    // Select earpiece audio output
    audioOutputDevice.select("1111");
    await flushPromises();
    // Video should be automatically muted
    expect(lastVideoEnabled).toBe(false);
    expect(latestSyncedState).toBe(false);

    // Try to switch to speaker
    audioOutputDevice.select("0000");
    await flushPromises();
    expect(lastVideoEnabled).toBe(true);
    expect(latestSyncedState).toBe(true);

    // But yet it can be unmuted now
    expect(muteStates.video.setEnabled$.value).toBeDefined();
    muteStates.video.setEnabled$.value?.(true);
    await flushPromises();
    expect(lastVideoEnabled).toBe(true);
  });
});

function bindHandler<Label, Selected>(
  mute: MuteState<Label, Selected>,
  handler: (enabled: boolean) => Promise<boolean>,
): void {
  const track = { setEnabled: handler };
  mute.bindCapture({
    initialTrack: track,
    seed: mute.captureJoinDecision(),
    publish: async () => ({ track, enabled: await handler(true) }),
  });
}
