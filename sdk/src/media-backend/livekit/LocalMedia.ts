/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { observeParticipantEvents } from "@livekit/components-core";
import {
  LocalParticipant,
  type LocalTrackPublication,
  ParticipantEvent,
} from "livekit-client";
import { type Logger } from "matrix-js-sdk/lib/logger";
import {
  BehaviorSubject,
  combineLatest,
  distinctUntilChanged,
  filter,
  firstValueFrom,
  map,
  NEVER,
  type Observable,
  of,
  switchMap,
} from "rxjs";

import {
  type LocalAudioMediaTrack,
  type CallInterruption,
  type CaptureRequest,
  type CaptureSource,
  type InitialMicrophonePublication,
  type LocalVideoMediaTrack,
  type MediaSource,
  type PublishRequest,
} from "../../media-api";
import { type EncryptionSystem } from "../../encryption";
import { FailToStartLivekitConnection, toMatrixRTCError } from "../../errors";
import { type Behavior, constant } from "../../reactive/Behavior";
import {
  type Epoch,
  type ObservableScope,
} from "../../reactive/ObservableScope";
import { type LocalMediaBackend, MediaConnectionState } from "../api";
import { type TransportLocator } from "./auth";
import { type Connection } from "./Connection";
import { type ConnectionMap } from "./ConnectionMap";
import {
  createLocalLivekitMemberMedia,
  participantSourcesEqual,
} from "./LivekitMemberMedia";
import { type ParticipantSource } from "./ParticipantSource";
import { livekitSources } from "./LivekitMediaTrack";
import {
  type DesiredMedia,
  firstHardwareBusyRetryMs,
  Publisher,
} from "./Publisher";
import { toMediaConnectionState } from "./connectionState";

const captureSources = ["microphone", "camera"] as const;
// A hung browser promise keeps its SDK lock. The deadline revokes this attempt without starting another.
const captureRecoveryMs = 10_000;
// Bounded automatic retries when another OS call (e.g. WhatsApp/FaceTime) is still releasing hardware.
const hardwareBusyRetryDelaysMs = [
  firstHardwareBusyRetryMs,
  900,
  1800,
] as const;

function isTransientHardwareBusyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name =
    "name" in error && typeof error.name === "string" ? error.name : "";
  const message =
    "message" in error && typeof error.message === "string"
      ? error.message
      : "";
  if (name === "NotAllowedError" || name === "SecurityError") return false;
  return (
    name === "NotReadableError" ||
    name === "AbortError" ||
    name === "TrackInvalidError" ||
    message.includes("browser-muted") ||
    message.includes("Could not recover")
  );
}

interface Props {
  interrupted$?: Behavior<boolean>;
  scope: ObservableScope;
  connectionMap$: Behavior<Epoch<ConnectionMap>>;
  /** The transport we publish on; null until the session has found it. */
  localTransport$: Behavior<TransportLocator | null>;
  publish: PublishRequest[];
  /** Read by the connection factory for the rooms it creates from now on. */
  audioOutputDeviceId$: BehaviorSubject<string | undefined>;
  encryptionSystem: EncryptionSystem;
  logger: Logger;
}

export interface LivekitLocalMedia extends LocalMediaBackend {
  readonly interruption$: Behavior<CallInterruption>;
  setCaptureIntent(request: CaptureRequest, enabled: boolean): void;
  readonly initialMicrophonePublication$: Behavior<InitialMicrophonePublication>;
  /** The connection the local member publishes on; the data channel sends on it. */
  connection$: Behavior<Connection | null>;
  setAudioOutputDeviceId(deviceId: string): Promise<void>;
}

/**
 * The local member's side of the LiveKit backend: one `Publisher` per
 * connection to the local transport, driven by the publish intent and the
 * requests the host made, both of which outlive any one connection.
 */
export function createLivekitLocalMedia({
  scope,
  connectionMap$,
  localTransport$,
  publish: initialRequests,
  interrupted$: interruption,
  audioOutputDeviceId$,
  encryptionSystem,
  logger: parentLogger,
}: Props): LivekitLocalMedia {
  if (
    interruption !== undefined &&
    (typeof LocalParticipant.prototype.setCaptureAllowed !== "function" ||
      typeof LocalParticipant.prototype.recoverCapture !== "function")
  )
    throw new Error(
      "This LiveKit runtime does not support call interruption; omit interrupted$ or use the capture-control runtime",
    );
  const interrupted$ = interruption ?? constant(false);
  const logger = parentLogger.getChild("[LocalMedia]");

  const connection$ = scope.behavior(
    combineLatest(
      [connectionMap$, localTransport$],
      ({ value: connections }, transport) =>
        transport && connections.getConnectionForTransport(transport),
    ),
  );

  const connectionState$ = scope.behavior<MediaConnectionState | Error>(
    connection$.pipe(
      switchMap(
        (connection) =>
          connection?.state$.pipe(map(toMediaConnectionState)) ??
          of(MediaConnectionState.Initialized),
      ),
    ),
  );

  const desired: DesiredMedia = new Map(
    initialRequests.map((request) => [
      request.source,
      { request, enabled: true },
    ]),
  );
  const publishing$ = new BehaviorSubject(false);
  const publisher$ = new BehaviorSubject<Publisher | null>(null);
  const publishError$ = new BehaviorSubject<Error | null>(null);
  const initialMicrophonePublication =
    new BehaviorSubject<InitialMicrophonePublication>(
      initialRequests.some(({ source }) => source === "microphone")
        ? { kind: "pending" }
        : { kind: "notRequested" },
    );
  let active = true;
  let ownerConnection: Connection | null = null;
  scope.onEnd(() => {
    active = false;
  });

  scope.reconcile(connection$, async (connection) => {
    if (connection === null) return;
    const publisher = new Publisher(
      connection.livekitRoom,
      desired,
      logger.getChild(`[Publisher ${JSON.stringify(connection.transport)}]`),
      (status) => {
        if (
          !active ||
          publisher$.value !== publisher ||
          initialMicrophonePublication.value.kind !== "pending"
        )
          return;
        initialMicrophonePublication.next(status);
        if (status.kind === "failed" && publishError$.value === null)
          publishError$.next(status.error);
      },
    );
    ownerConnection = connection;
    publisher$.next(publisher);
    return Promise.resolve(async (): Promise<void> => {
      publisher$.next(null);
      await publisher.destroy();
    });
  });

  const interruption$ = new BehaviorSubject<CallInterruption>({
    kind: "normal",
  });
  type Repair =
    | {
        kind: "pending";
        controller: AbortController;
        publisher: Publisher;
        result: PromiseWithResolvers<boolean>;
      }
    | { kind: "ready" }
    | {
        kind: "failed";
        stopObserving?: () => void;
        retryTimer?: ReturnType<typeof setTimeout>;
      };
  const repairs = new Map<CaptureSource, Repair>();
  const retryAttempts = new Map<CaptureSource, number>();
  let requiresRecovery = false;
  let publisherDeadline: ReturnType<typeof setTimeout> | undefined;
  function cancel(source: CaptureSource): void {
    const repair = repairs.get(source);
    repairs.delete(source);
    retryAttempts.delete(source);
    if (repair?.kind === "failed") {
      repair.stopObserving?.();
      clearTimeout(repair.retryTimer);
    }
    if (repair?.kind === "pending") {
      repair.controller.abort();
      repair.publisher.logRecovery(source, "cancelled");
      repair.result.resolve(false);
    }
  }
  function cancelRepairs(): void {
    for (const source of captureSources) cancel(source);
  }
  function reportOutcome(): void {
    if (
      !active ||
      interrupted$.value ||
      !publishing$.value ||
      !publisher$.value
    )
      return;
    const failed = captureSources.filter(
      (source) => repairs.get(source)?.kind === "failed",
    );
    const ready = captureSources.filter(
      (source) => repairs.get(source)?.kind === "ready",
    );
    const healthy = ready.length ? { ready } : {};
    if (failed.length)
      interruption$.next({ kind: "unavailable", sources: failed, ...healthy });
    else if (
      captureSources.some((source) => repairs.get(source)?.kind === "pending")
    )
      interruption$.next({ kind: "resuming", ...healthy });
    else {
      requiresRecovery = false;
      repairs.clear();
      interruption$.next({ kind: "normal" });
    }
  }
  function clearPublisherDeadline(): void {
    clearTimeout(publisherDeadline);
    publisherDeadline = undefined;
  }

  function waitForPublisher(): void {
    const wanted = captureSources.filter(
      (source) => desired.get(source)?.enabled,
    );
    if (!wanted.length) {
      clearPublisherDeadline();
      requiresRecovery = false;
      interruption$.next({ kind: "normal" });
    } else if (interruption$.value.kind === "unavailable") {
      interruption$.next({ kind: "unavailable", sources: wanted });
    } else if (publisherDeadline === undefined) {
      interruption$.next({ kind: "resuming" });
      publisherDeadline = setTimeout(() => {
        publisherDeadline = undefined;
        const sources = captureSources.filter(
          (source) => desired.get(source)?.enabled,
        );
        logger.info("Capture recovery timed out waiting for a publisher", {
          sources,
        });
        interruption$.next({ kind: "unavailable", sources });
      }, captureRecoveryMs);
    }
  }

  function recoverWanted(publisher: Publisher): void {
    for (const source of captureSources) {
      const wanted = desired.get(source);
      if (
        !wanted?.enabled ||
        wanted.request.source === "screenShare" ||
        repairs.has(source)
      )
        continue;
      const controller = new AbortController();
      const operation = {
        kind: "pending",
        controller,
        publisher,
        result: Promise.withResolvers<boolean>(),
      } as const;
      publisher.logRecovery(source, "checking");
      repairs.set(source, operation);
      const finish = (
        outcome: "ready" | "failed" | "timeout",
        error?: unknown,
      ): void => {
        if (repairs.get(source) !== operation || publisher$.value !== publisher)
          return;
        publisher.logRecovery(source, outcome, error);
        operation.result.resolve(outcome === "ready");
        if (outcome === "ready") {
          retryAttempts.delete(source);
          repairs.set(source, { kind: "ready" });
        } else {
          const failed: Extract<Repair, { kind: "failed" }> = {
            kind: "failed",
          };
          repairs.set(source, failed);
          if (outcome === "failed" || outcome === "timeout") {
            failed.stopObserving = publisher.observeRecoveredCapture(
              source,
              () => {
                if (
                  repairs.get(source) !== failed ||
                  publisher$.value !== publisher ||
                  !active ||
                  interrupted$.value ||
                  !publishing$.value ||
                  !desired.get(source)?.enabled
                )
                  return;
                failed.stopObserving?.();
                clearTimeout(failed.retryTimer);
                retryAttempts.delete(source);
                publisher.logRecovery(source, "ready");
                repairs.set(source, { kind: "ready" });
                if (
                  source === "microphone" &&
                  initialMicrophonePublication.value.kind === "pending"
                )
                  initialMicrophonePublication.next({ kind: "published" });
                reportOutcome();
              },
            );
          }
          if (outcome === "failed" && isTransientHardwareBusyError(error)) {
            const attemptIndex = retryAttempts.get(source) ?? 0;
            const retryDelay = hardwareBusyRetryDelaysMs[attemptIndex];
            if (retryDelay !== undefined) {
              retryAttempts.set(source, attemptIndex + 1);
              failed.retryTimer = setTimeout(() => {
                if (
                  repairs.get(source) !== failed ||
                  publisher$.value !== publisher ||
                  !active ||
                  interrupted$.value ||
                  !publishing$.value ||
                  !desired.get(source)?.enabled
                )
                  return;
                failed.stopObserving?.();
                repairs.delete(source);
                recoverWanted(publisher);
              }, retryDelay);
            }
          }
        }
        reportOutcome();
      };
      const deadline = setTimeout(() => {
        controller.abort();
        finish("timeout");
      }, captureRecoveryMs);
      controller.signal.addEventListener(
        "abort",
        () => clearTimeout(deadline),
        { once: true },
      );
      void publisher
        .recoverCapture(
          wanted.request,
          controller.signal,
          source === "microphone" &&
            initialMicrophonePublication.value.kind === "pending",
        )
        .then(
          () => {
            clearTimeout(deadline);
            finish("ready");
          },
          (error: unknown) => {
            clearTimeout(deadline);
            if (!controller.signal.aborted) {
              finish("failed", error);
            }
          },
        );
    }
    reportOutcome();
  }

  function publishFailure(error: unknown): void {
    if (!active) return;
    if (publishError$.value === null)
      publishError$.next(
        new FailToStartLivekitConnection(
          error instanceof Error ? error.message : String(error),
        ),
      );
    else logger.error("Another publish error", error);
  }
  connection$.pipe(scope.bind()).subscribe((connection) => {
    if (ownerConnection && ownerConnection !== connection && publisher$.value) {
      publisher$.value.setCaptureAllowed(false);
      publisher$.next(null);
    }
  });
  combineLatest([publisher$, publishing$, interrupted$])
    .pipe(scope.bind())
    .subscribe(([publisher, publish, held]) => {
      // Membership is the sole publishing writer. Read the native fact too, as RxJS may still be delivering it.
      const allowed = publish && !held;
      publisher?.setCaptureAllowed(allowed);
      if (!allowed || !publisher) {
        cancelRepairs();
        if (!allowed) clearPublisherDeadline();
        if (held) {
          requiresRecovery = true;
          interruption$.next({ kind: "interrupted" });
        } else if (requiresRecovery) {
          if (allowed) waitForPublisher();
          else interruption$.next({ kind: "resuming" });
        }
        if (publisher?.shouldPublish)
          void publisher.stopPublishing().catch(publishFailure);
        return;
      }
      clearPublisherDeadline();
      // Losing membership revokes a pending start just like an interruption.
      // A reused publisher won't run start() again, so resume through recovery.
      if (
        publisher.started &&
        !publisher.shouldPublish &&
        initialMicrophonePublication.value.kind === "pending"
      )
        requiresRecovery = true;
      publisher.start(requiresRecovery);
      void publisher.startPublishing(requiresRecovery).catch(publishFailure);
      if (requiresRecovery) recoverWanted(publisher);
    });
  scope.onEnd(() => {
    publisher$.value?.setCaptureAllowed(false);
    clearPublisherDeadline();
    cancelRepairs();
  });

  function setCaptureIntent(request: CaptureRequest, enabled: boolean): void {
    const previous = desired.get(request.source);
    // Rebinding an unchanged On choice must not invalidate its pending start.
    if (previous?.enabled && enabled) {
      previous.request = request;
      previous.followsIntent = true;
    } else {
      desired.set(request.source, { request, enabled, followsIntent: true });
    }
    const publisher = publisher$.value;
    if (!enabled) {
      if (
        request.source === "microphone" &&
        initialMicrophonePublication.value.kind === "pending"
      )
        initialMicrophonePublication.next({ kind: "notRequested" });
      cancel(request.source);
      if (previous?.enabled) void publisher?.setEnabled(request.source, false);
    } else if (previous?.enabled === false) cancel(request.source);
    if (requiresRecovery && publishing$.value && !interrupted$.value) {
      if (publisher) recoverWanted(publisher);
      else waitForPublisher();
    }
  }

  const participant$ = scope.behavior(
    connection$.pipe(map((c) => c?.livekitRoom.localParticipant ?? null)),
  );

  const setEnabled = async (
    source: MediaSource,
    enabled: boolean,
  ): Promise<boolean> => {
    const wanted = desired.get(source);
    if (wanted?.followsIntent && enabled && !wanted.enabled) return false;
    if (wanted && !wanted.followsIntent) wanted.enabled = enabled;
    // Without a publisher the request waits for the tracks to be created
    const publisher = publisher$.value;
    if (publisher === null || (enabled && interrupted$.value)) return enabled;
    if (
      enabled &&
      requiresRecovery &&
      publishing$.value &&
      (source === "camera" || source === "microphone")
    ) {
      if (repairs.get(source)?.kind === "failed") cancel(source);
      recoverWanted(publisher);
      const repair = repairs.get(source);
      if (repair?.kind === "pending") return repair.result.promise;
      return repair?.kind !== "failed";
    }
    const result = await publisher.setEnabled(source, enabled);
    if (
      wanted &&
      !wanted.followsIntent &&
      desired.get(source) === wanted &&
      wanted.enabled === enabled &&
      result !== enabled
    )
      wanted.enabled = result;
    return result;
  };

  const { tracks$, encryptionError$ } = createLocalLivekitMemberMedia(
    scope,
    participantAndRoom$(scope, participant$, connection$),
    encryptionSystem,
    setEnabled,
  );

  const publish = async (
    request: PublishRequest,
  ): Promise<LocalAudioMediaTrack | LocalVideoMediaTrack> => {
    const existing = desired.get(request.source);
    if (existing?.followsIntent && !existing.enabled)
      throw new Error("Capture is disabled");
    const wanted = existing?.followsIntent
      ? existing
      : { request, enabled: true };
    desired.set(request.source, wanted);
    const publisher = publisher$.value;
    try {
      let publication: LocalTrackPublication | undefined;
      if (
        request.source !== "screenShare" &&
        requiresRecovery &&
        publishing$.value &&
        !interrupted$.value
      ) {
        if (!publisher || !(await setEnabled(request.source, true)))
          throw new Error("Requested capture is unavailable");
        publication = participant$.value?.getTrackPublication(
          livekitSources[request.source],
        );
        if (!publication)
          throw new Error("Requested capture has no current publication");
      } else {
        publication =
          publisher?.started && !interrupted$.value
            ? await publisher.publish(request)
            : undefined;
        // A direct SDK request can take over a pending initial microphone
        // and finish after its retry timer has yielded to this request.
        if (
          request.source === "microphone" &&
          initialMicrophonePublication.value.kind === "pending" &&
          active &&
          publisher === publisher$.value &&
          publisher?.shouldPublish &&
          desired.get("microphone") === wanted &&
          wanted.enabled &&
          publication?.track &&
          !publication.isMuted &&
          participant$.value?.getTrackPublication(livekitSources.microphone) ===
            publication
        )
          initialMicrophonePublication.next({ kind: "published" });
        publication ??= await firstValueFrom(
          publication$(participant$, request.source),
        );
      }
      return await firstValueFrom(trackWithId$(tracks$, publication.trackSid));
    } catch (e) {
      if (!existing?.followsIntent && desired.get(request.source) === wanted)
        desired.delete(request.source);
      throw toMatrixRTCError(e);
    }
  };

  const unpublish = async (source: MediaSource): Promise<void> => {
    const published = publishedSource(source);
    if (published === undefined) return;
    desired.delete(published);
    if (
      published === "microphone" &&
      initialMicrophonePublication.value.kind === "pending"
    )
      initialMicrophonePublication.next({ kind: "notRequested" });
    await publisher$.value?.unpublish(published);
  };

  const setAudioOutputDeviceId = async (deviceId: string): Promise<void> => {
    audioOutputDeviceId$.next(deviceId);
    await publisher$.value?.setAudioOutputDevice(deviceId);
  };

  return {
    connection$,
    connectionState$,
    tracks$,
    encryptionError$,
    interruption$: scope.behavior(interruption$),
    setCaptureIntent,
    setPublishing: (publish) => {
      if (publishing$.value !== publish) publishing$.next(publish);
    },
    publishError$,
    initialMicrophonePublication$: scope.behavior(initialMicrophonePublication),
    publish,
    unpublish,
    setAudioOutputDeviceId,
  };
}

/** The pair the local tracks are built on, changing only when one of the two does. */
function participantAndRoom$(
  scope: ObservableScope,
  participant$: Behavior<LocalParticipant | null>,
  connection$: Behavior<Connection | null>,
): Behavior<ParticipantSource<LocalParticipant>> {
  return scope.behavior(
    combineLatest([participant$, connection$]).pipe(
      map(([participant, connection]) =>
        participant && connection
          ? { participants: [participant], room: connection.livekitRoom }
          : null,
      ),
      distinctUntilChanged(participantSourcesEqual),
    ),
  );
}

/** The publication of a source, once the current participant has made it. */
function publication$(
  participant$: Behavior<LocalParticipant | null>,
  source: MediaSource,
): Observable<LocalTrackPublication> {
  return participant$.pipe(
    switchMap((participant) =>
      participant === null
        ? NEVER
        : observeParticipantEvents(
            participant,
            ParticipantEvent.LocalTrackPublished,
          ).pipe(
            map(() => participant.getTrackPublication(livekitSources[source])),
          ),
    ),
    filter((publication) => publication !== undefined),
  );
}

function trackWithId$(
  tracks$: Behavior<(LocalAudioMediaTrack | LocalVideoMediaTrack)[] | null>,
  id: string,
): Observable<LocalAudioMediaTrack | LocalVideoMediaTrack> {
  return tracks$.pipe(
    map((tracks) => tracks?.find((track) => track.id === id)),
    filter((track) => track !== undefined),
  );
}

/** The publication a source belongs to: the screen share audio goes with its video. */
function publishedSource(
  source: MediaSource,
): PublishRequest["source"] | undefined {
  switch (source) {
    case "screenShareAudio":
      return "screenShare";
    case "unknown":
      return undefined;
    default:
      return source;
  }
}
