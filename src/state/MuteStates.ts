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
  distinctUntilChanged,
  map,
  type Observable,
  withLatestFrom,
} from "rxjs";

import { type MediaDevices, type MediaDevice } from "../state/MediaDevices";
import { type DeviceMuteState, type HostBridge } from "../HostBridge";
import { type ObservableScope } from "./ObservableScope";
import { type Behavior, constant } from "./Behavior";

export type Handler = (desired: boolean) => Promise<boolean>;
const defaultHandler: Handler = async (desired) => Promise.resolve(desired);

/** The user's capture choice and the device state allowed by this call. */
export class MuteState<Label, Selected> {
  private handler = { apply: defaultHandler };
  private readonly desired: BehaviorSubject<boolean>;
  public readonly captureIntent$: Behavior<boolean>;
  private controls?: object;
  private ended = false;
  private pending?: { readonly target: boolean };
  private needsRepair = false;
  private reportedUnavailable = false;

  private readonly enabled = new BehaviorSubject(false);
  private readonly syncing = new BehaviorSubject(false);
  public readonly enabled$: Behavior<boolean>;
  public readonly syncing$: Behavior<boolean>;
  public readonly setEnabled$: Behavior<((enabled: boolean) => void) | null>;
  public readonly toggle$: Behavior<(() => void) | null>;

  public constructor(
    scope: ObservableScope,
    device: MediaDevice<Label, Selected>,
    enabledByDefault: boolean,
    forceMute$: Observable<boolean>,
    private readonly interrupted$: Behavior<boolean> = constant(false),
  ) {
    this.desired = new BehaviorSubject(enabledByDefault);
    this.enabled$ = scope.behavior(this.enabled);
    this.syncing$ = scope.behavior(this.syncing);
    const controls$ = scope.behavior(
      combineLatest([device.available$, forceMute$, interrupted$]).pipe(
        map(
          ([available, forced, held]) =>
            !forced && (held || available.size > 0),
        ),
        distinctUntilChanged(),
        map((eligible) => {
          logger.info(
            `MuteState: canControlDevices: ${eligible}, enabled by default: ${enabledByDefault}`,
          );
          const controls = eligible ? {} : undefined;
          this.controls = controls;
          return controls;
        }),
      ),
    );
    this.captureIntent$ = scope.behavior(
      combineLatest(
        [controls$, this.desired],
        (controls, desired) => !!controls && desired,
      ),
    );
    controls$.pipe(scope.bind()).subscribe((controls) => {
      if (this.controls !== controls) return;
      if (!controls) {
        this.enabled.next(false);
        this.apply(false);
      } else if (interrupted$.value || this.handler.apply === defaultHandler) {
        this.enabled.next(this.desired.value);
      } else {
        this.reconcile();
      }
    });
    this.setEnabled$ = scope.behavior(
      controls$.pipe(
        map((controls) =>
          controls
            ? (enabled: boolean) => {
                if (this.controls !== controls) return;
                this.desired.next(enabled);
                if (interrupted$.value) this.enabled.next(enabled);
                else this.reconcile();
              }
            : null,
        ),
      ),
    );
    this.toggle$ = scope.behavior(
      this.setEnabled$.pipe(
        map((set) =>
          set
            ? () => {
                if (!this.syncing.value) set(!this.enabled.value);
              }
            : null,
        ),
      ),
    );
    interrupted$
      .pipe(distinctUntilChanged(), scope.bind())
      .subscribe((held) => {
        if (!held) return;
        this.handler = { apply: this.handler.apply };
        this.pending = undefined;
        this.needsRepair = false;
        this.reportedUnavailable = false;
        this.syncing.next(false);
        this.enabled.next(this.target);
      });
    scope.onEnd(() => {
      this.ended = true;
      this.controls = undefined;
    });
  }

  public get allowsEnabledTrack(): boolean {
    return !!this.controls && (this.pending?.target ?? this.enabled.value);
  }

  public captureUnavailable(): void {
    if (!this.ended && this.target && !this.interrupted$.value) {
      this.reportedUnavailable = true;
      this.enabled.next(false);
    }
  }

  public captureRecovered(): void {
    if (!this.reportedUnavailable) return;
    this.reportedUnavailable = false;
    if (!this.ended && this.target && !this.interrupted$.value)
      this.enabled.next(true);
  }

  public setHandler(handler: Handler): void {
    if (this.handler.apply !== defaultHandler)
      throw new Error("Multiple mute state handlers are not supported");
    this.replaceHandler(handler);
  }

  public unsetHandler(): void {
    this.replaceHandler(defaultHandler);
  }

  private replaceHandler(handler: Handler): void {
    const wasPending = !!this.pending;
    this.handler = { apply: handler };
    this.pending = undefined;
    this.needsRepair = false;
    this.syncing.next(false);
    if (wasPending && this.controls && !this.ended) this.reconcile();
  }

  private get target(): boolean {
    return !!this.controls && this.desired.value;
  }

  private reconcile(): void {
    if (
      !this.interrupted$.value &&
      !this.pending &&
      (this.needsRepair || this.enabled.value !== this.target)
    ) {
      this.apply(this.target);
    }
  }

  private apply(target: boolean): void {
    const request = { target };
    const handler = this.handler;
    this.pending = request;
    this.needsRepair = false;
    this.syncing.next(!!this.controls);
    const finish = (result: boolean | undefined): void => {
      if (this.ended || this.handler !== handler) return;
      // A failed enable can throw after it changed the physical device.
      const uncertainEnable = result === undefined && target && !this.target;
      if (this.pending !== request) {
        if (
          uncertainEnable ||
          (result !== undefined && result !== this.target)
        ) {
          this.needsRepair = true;
          this.reconcile();
        }
        return;
      }
      this.pending = undefined;
      if (target !== this.target) {
        this.needsRepair ||=
          uncertainEnable || (result !== undefined && result !== this.target);
      } else if (this.controls && result !== undefined) {
        this.enabled.next(result);
      }
      if (this.needsRepair || target !== this.target) this.reconcile();
      if (!this.pending) this.syncing.next(false);
    };
    void handler.apply(target).then(finish, (err: unknown) => {
      logger.error("MuteState: handler error", err);
      finish(undefined);
    });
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
    this.hostBridge.interrupted$,
  );
  public readonly video = new MuteState(
    this.scope,
    this.mediaDevices.videoInput,
    this.initialMuteState.videoEnabled,
    this.isEarpiece$,
    this.hostBridge.interrupted$,
  );

  public constructor(
    private readonly scope: ObservableScope,
    private readonly mediaDevices: MediaDevices,
    private readonly initialMuteState: {
      audioEnabled: boolean;
      videoEnabled: boolean;
    },
    private readonly hostBridge: HostBridge,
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

    // And apply the changes the host asks for
    hostBridge.deviceMute$
      .pipe(
        withLatestFrom(
          muteState$,
          this.audio.setEnabled$,
          this.video.setEnabled$,
        ),
        this.scope.bind(),
      )
      .subscribe(([request, state, setAudioEnabled, setVideoEnabled]) => {
        // First copy the current state into our new state
        const newState = { ...state };
        // Then apply whichever changes the host asked for
        if (
          typeof request.data.audio_enabled === "boolean" &&
          setAudioEnabled !== null
        ) {
          newState.audio_enabled = request.data.audio_enabled;
          setAudioEnabled(newState.audio_enabled);
        }
        if (
          typeof request.data.video_enabled === "boolean" &&
          setVideoEnabled !== null
        ) {
          newState.video_enabled = request.data.video_enabled;
          setVideoEnabled(newState.video_enabled);
        }
        request.reply(newState);
      });
  }
}
