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
  type MuteJoinDecision,
  type MuteOutcome,
  type MutePolicyState,
} from "./bend/MutePolicy.mjs";

interface CaptureTrack {
  setEnabled(enabled: boolean): Promise<boolean>;
}

interface CaptureDriver {
  source?: "microphone" | "camera";
  publish(): Promise<{ track: CaptureTrack; enabled: boolean }>;
  initialTrack?: CaptureTrack;
  seed?: MuteJoinDecision;
}

export class MuteState<Label, Selected> {
  private state: MutePolicyState;
  private readonly events: {
    event: MuteEvent;
    acknowledge?: (enabled: boolean) => void;
  }[] = [];
  private dispatching = false;
  private nextResource = 0;
  private readonly publishers = new Map<
    number,
    {
      source: CaptureDriver["source"];
      publish: CaptureDriver["publish"];
      identify(track: CaptureTrack): number;
    }
  >();
  private readonly tracks = new Map<number, WeakRef<CaptureTrack>>();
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
    });
  }

  public captureJoinDecision(): MuteJoinDecision {
    return mutePolicy.view(this.state).join;
  }

  public requestEnabled(
    enabled: boolean,
    acknowledge: (enabled: boolean) => void,
  ): void {
    this.dispatch(
      { $: "Set", control: mutePolicy.view(this.state).control, enabled },
      acknowledge,
    );
  }

  public bindCapture({ source, publish, initialTrack, seed }: CaptureDriver): {
    trackChanged(track: CaptureTrack | undefined): void;
    dispose(): void;
  } {
    const handler = ++this.nextResource;
    const ids = new WeakMap<CaptureTrack, number>();
    const handles = new Set<number>();
    const identify = (value: CaptureTrack): number => {
      const id = ids.get(value) ?? ++this.nextResource;
      ids.set(value, id);
      if (this.publishers.has(handler)) {
        handles.add(id);
        this.tracks.set(id, new WeakRef(value));
      }
      return id;
    };
    this.publishers.set(handler, { source, publish, identify });
    this.dispatch({
      $: "Attach",
      handler,
      track: initialTrack ? identify(initialTrack) : 0,
      seed: seed ? { $: "Some", value: seed } : { $: "None" },
    });
    return {
      trackChanged: (value) => {
        this.dispatch({
          $: "TrackChanged",
          handler,
          track: value ? identify(value) : 0,
        });
      },
      dispose: () => {
        this.dispatch({ $: "Detach", handler });
        this.publishers.delete(handler);
        for (const id of handles) this.tracks.delete(id);
      },
    };
  }

  private dispatch(
    event: MuteEvent,
    acknowledge?: (enabled: boolean) => void,
  ): void {
    this.events.push({ event, acknowledge });
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      for (let next = this.events.shift(); next; next = this.events.shift()) {
        const result = mutePolicy.step(this.state, next.event);
        this.state = result.state;
        const effect = this.effect(result.command);
        this.project();
        if (result.command.$ !== "Idle" && effect) {
          const command = result.command;
          const { ticket } = command;
          const source =
            command.$ === "Lobby"
              ? undefined
              : this.publishers.get(command.handler)?.source;
          const settled = (outcome: MuteOutcome): void => {
            this.dispatch({ $: "Settled", ticket, outcome });
          };
          const failed = (error: unknown): void => {
            logger.error(
              "MuteState: capture effect failed",
              { source, command },
              error,
            );
            settled({ $: "Unknown" });
          };
          try {
            void effect().then(settled, failed);
          } catch (error) {
            failed(error);
          }
        }
        next.acknowledge?.(
          result.accepted.$ === "Some"
            ? result.accepted.value
            : mutePolicy.view(result.state).enabled,
        );
      }
    } finally {
      this.dispatching = false;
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
        const driver = this.publishers.get(command.handler);
        return async () => {
          if (!driver) throw new Error("Capture publisher is unavailable");
          const observation = await driver.publish();
          return {
            $: "Published",
            track: driver.identify(observation.track),
            enabled: observation.enabled,
          };
        };
      }
      case "SetTrack": {
        const track = this.tracks.get(command.track)?.deref();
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
          mute.requestEnabled(enabled, (acknowledged) => {
            newState[property] = acknowledged;
            if (--pending === 0) request.reply(newState);
          });
        };
        apply(this.audio, "audio_enabled", request.data.audio_enabled);
        apply(this.video, "video_enabled", request.data.video_enabled);
        if (--pending === 0) request.reply(newState);
      });
  }
}
