/*
Copyright 2023-2025 New Vector Ltd.
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/lib/logger";
import {
  BehaviorSubject,
  combineLatest,
  map,
  type Observable,
  withLatestFrom,
} from "rxjs";

import { type MediaDevices, type MediaDevice } from "../state/MediaDevices";
import { type DeviceMuteState, type HostBridge } from "../HostBridge";
import { type ObservableScope } from "./ObservableScope";
import { type Behavior, constant } from "./Behavior";

import mutePolicy, {
  type MuteCommand,
  type MuteEvent,
  type MuteOutcome,
  type MutePolicyState,
} from "./bend/MutePolicy.mjs";

interface CaptureTrack {
  setEnabled(enabled: boolean): Promise<boolean>;
}

interface CaptureDriver {
  publish(): Promise<boolean>;
  initialTrack?: CaptureTrack;
}

export class MuteState<Label, Selected> {
  private state: MutePolicyState;
  private readonly events: {
    event: MuteEvent;
    accepted?: (enabled: boolean | null) => void;
  }[] = [];
  private dispatching = false;
  private nextResource = 0;
  private readonly publishers = new Map<number, CaptureDriver["publish"]>();
  private readonly tracks = new Map<number, CaptureTrack>();
  private readonly currentTracks = new Map<number, number>();
  private projectedControl = 0;

  private readonly enabled = new BehaviorSubject(false);
  private readonly syncing = new BehaviorSubject(false);
  private readonly setter = new BehaviorSubject<
    ((enabled: boolean) => void) | null
  >(null);
  private readonly toggle = new BehaviorSubject<(() => void) | null>(null);
  public readonly enabled$: Behavior<boolean>;
  public readonly syncing$: Behavior<boolean>;
  public readonly setEnabled$: Behavior<((enabled: boolean) => void) | null>;
  public readonly toggle$: Behavior<(() => void) | null>;

  public constructor(
    scope: ObservableScope,
    device: MediaDevice<Label, Selected>,
    enabledByDefault: boolean,
    forceMute$: Observable<boolean>,
  ) {
    this.state = mutePolicy.initial(enabledByDefault);
    this.enabled$ = scope.behavior(this.enabled);
    this.syncing$ = scope.behavior(this.syncing);
    this.setEnabled$ = scope.behavior(this.setter);
    this.toggle$ = scope.behavior(this.toggle);
    combineLatest([device.available$, forceMute$])
      .pipe(scope.bind())
      .subscribe(([available, forced]) => {
        this.dispatch({
          $: "Eligibility",
          available: available.size > 0,
          forced,
        });
      });
    scope.onEnd(() => {
      this.dispatch({ $: "End" });
      this.publishers.clear();
      this.tracks.clear();
      this.currentTracks.clear();
    });
  }

  public requestEnabled(
    enabled: boolean,
    accepted: (enabled: boolean | null) => void,
  ): void {
    this.dispatch(
      { $: "Set", control: mutePolicy.view(this.state).control, enabled },
      accepted,
    );
  }

  public bindCapture(driver: CaptureDriver): {
    trackChanged(track: CaptureTrack | undefined): void;
    dispose(): void;
  } {
    const handler = ++this.nextResource;
    const ids = new WeakMap<CaptureTrack, number>();
    let track = 0;
    const register = (value: CaptureTrack | undefined): number => {
      if (value === undefined) track = 0;
      else {
        track = ids.get(value) ?? ++this.nextResource;
        ids.set(value, track);
        this.tracks.set(track, value);
      }
      if (this.publishers.has(handler)) this.currentTracks.set(handler, track);
      return track;
    };
    this.publishers.set(handler, async () => driver.publish());
    this.dispatch({
      $: "Attach",
      handler,
      track: register(driver.initialTrack),
    });
    return {
      trackChanged: (value) => {
        this.dispatch({ $: "TrackChanged", handler, track: register(value) });
      },
      dispose: () => {
        this.currentTracks.delete(handler);
        this.dispatch({ $: "Detach", handler });
        this.publishers.delete(handler);
      },
    };
  }

  private dispatch(
    event: MuteEvent,
    accepted?: (enabled: boolean | null) => void,
  ): void {
    this.events.push({ event, accepted });
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      for (let next = this.events.shift(); next; next = this.events.shift()) {
        const result = mutePolicy.step(this.state, next.event);
        this.state = result.state;
        const effect = this.effect(result.command);
        this.project();
        if (result.command.$ !== "Idle" && effect) {
          const { ticket } = result.command;
          const settled = (outcome: MuteOutcome): void => {
            this.dispatch({ $: "Settled", ticket, outcome });
          };
          const failed = (error: unknown): void => {
            logger.error("MuteState: capture effect failed", error);
            settled({ $: "Unknown" });
          };
          try {
            void effect().then(settled, failed);
          } catch (error) {
            failed(error);
          }
        }
        next.accepted?.(
          result.accepted.$ === "Some" ? result.accepted.value : null,
        );
      }
    } finally {
      this.dispatching = false;
      const retained = new Set(this.currentTracks.values());
      for (const id of this.tracks.keys()) {
        if (!retained.has(id)) this.tracks.delete(id);
      }
    }
  }

  private project(): void {
    const { enabled, syncing, control } = mutePolicy.view(this.state);
    if (this.enabled.value !== enabled) this.enabled.next(enabled);
    if (this.syncing.value !== syncing) this.syncing.next(syncing);
    if (this.projectedControl !== control) {
      this.projectedControl = control;
      this.setter.next(
        control === 0
          ? null
          : (enabled) => {
              this.dispatch({ $: "Set", control, enabled });
            },
      );
      this.toggle.next(
        control === 0
          ? null
          : () => {
              this.dispatch({ $: "Toggle", control });
            },
      );
    }
  }

  private effect(
    command: MuteCommand,
  ): (() => Promise<MuteOutcome>) | undefined {
    switch (command.$) {
      case "Idle":
        return undefined;
      case "Lobby":
        return async () =>
          Promise.resolve({ $: "Observed", enabled: command.enabled });
      case "PublishOn": {
        const publish = this.publishers.get(command.handler);
        return async () => {
          if (!publish) throw new Error("Capture publisher is unavailable");
          return { $: "Published", enabled: await publish() };
        };
      }
      case "SetTrack": {
        const track = this.tracks.get(command.track);
        return async () => {
          if (!track) throw new Error("Capture track is unavailable");
          return {
            $: "Observed",
            enabled: await track.setEnabled(command.enabled),
          };
        };
      }
      default: {
        const exhaustive: never = command;
        return exhaustive;
      }
    }
  }
}

export class MuteStates {
  /**
   *  True if the selected audio output device is an earpiece.
   *  Used to force-disable video when on earpiece.
   */
  private readonly isEarpiece$ = combineLatest([
    this.mediaDevices.audioOutput.available$,
    this.mediaDevices.audioOutput.selected$,
  ]).pipe(
    map(([available, selected]) => {
      if (!selected?.id) return false;
      const device = available.get(selected.id);
      logger.info(`MuteStates: selected audio output device:`, device);
      return device?.type === "earpiece";
    }),
  );

  public readonly audio = new MuteState(
    this.scope,
    this.mediaDevices.audioInput,
    this.initialMuteState.audioEnabled,
    constant(false),
  );
  public readonly video = new MuteState(
    this.scope,
    this.mediaDevices.videoInput,
    this.initialMuteState.videoEnabled,
    this.isEarpiece$,
  );

  public constructor(
    private readonly scope: ObservableScope,
    private readonly mediaDevices: MediaDevices,
    private readonly initialMuteState: {
      audioEnabled: boolean;
      videoEnabled: boolean;
    },
    hostBridge: HostBridge,
  ) {
    // Keep the host informed of our mute state
    const muteState$ = combineLatest(
      [this.audio.enabled$, this.video.enabled$],
      (audio, video): DeviceMuteState => ({
        audio_enabled: audio,
        video_enabled: video,
      }),
    );
    muteState$.pipe(this.scope.bind()).subscribe((state) => {
      hostBridge
        .notifyDeviceMute(state)
        .catch((e) => logger.warn("Could not send mute state to the host", e));
    });

    hostBridge.deviceMute$
      .pipe(withLatestFrom(muteState$), this.scope.bind())
      .subscribe(([request, state]) => {
        const newState = { ...state };
        let pending = 1;
        const apply = <Label, Selected>(
          mute: MuteState<Label, Selected>,
          property: keyof DeviceMuteState,
          enabled: unknown,
        ): void => {
          if (typeof enabled !== "boolean") return;
          pending++;
          mute.requestEnabled(enabled, (accepted) => {
            if (accepted !== null) newState[property] = accepted;
            if (--pending === 0) request.reply(newState);
          });
        };
        apply(this.audio, "audio_enabled", request.data.audio_enabled);
        apply(this.video, "video_enabled", request.data.video_enabled);
        if (--pending === 0) request.reply(newState);
      });
  }
}
