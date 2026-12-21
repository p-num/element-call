/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type LocalTrackPublication,
  ParticipantEvent,
  PublishTrackError,
  TrackEvent,
  UnexpectedConnectionState,
  type Room as LivekitRoom,
  type Track,
} from "livekit-client";
import { type Logger } from "matrix-js-sdk/lib/logger";

import {
  type CaptureRequest,
  type CaptureSource,
  type InitialMicrophonePublication,
  type MediaSource,
  type MicrophonePublicationFailure,
  type PublishRequest,
} from "../../media-api";
import { toMatrixRTCError } from "../../errors";
import { livekitSources, mediaSources } from "./LivekitMediaTrack";
import {
  audioCaptureOptions,
  screenShareCaptureOptions,
  screenSharePublishOptions,
  videoCaptureOptions,
  videoPublishOptions,
} from "./publishOptions";

// Match the first hardware-release interval used by interruption recovery.
export const firstHardwareBusyRetryMs = 300;

/** What the host asked to publish, kept across publishers for a reconnection. */
export interface DesiredPublication {
  request: PublishRequest;
  enabled: boolean;
  followsIntent?: boolean;
}

export type DesiredMedia = Map<MediaSource, DesiredPublication>;

/**
 * Publishes the local media on one LiveKit room, following the host's
 * requests.
 *
 * LiveKit publishes a track the moment it is created, but a member must not be
 * heard before it has joined the MatrixRTC session, nor after it has left. The
 * tracks are therefore kept, and their upstream paused, while `shouldPublish`
 * is false: the local preview stays live while nothing reaches the room.
 */
export class Publisher {
  public shouldPublish = false;
  /** Whether the initial requests have been published; `publish` is immediate from then on. */
  public started = false;
  private readonly room: LivekitRoom;
  private captureAdmission: object | undefined = {};

  public constructor(
    room: LivekitRoom,
    private readonly desired: DesiredMedia,
    private readonly logger: Logger,
    private readonly onInitialMicrophonePublication?: (
      status: InitialMicrophonePublication,
    ) => void,
  ) {
    this.room = room;
    room.setE2EEEnabled(room.options.e2ee !== undefined)?.catch((e: Error) => {
      this.logger.error("Failed to enable E2EE on the room", e);
    });
    this.onLocalTrackPublished = this.onLocalTrackPublished.bind(this);
    room.localParticipant.on(
      ParticipantEvent.LocalTrackPublished,
      this.onLocalTrackPublished,
    );
  }

  public async destroy(): Promise<void> {
    this.setCaptureAllowed(false);
    this.room.localParticipant.off(
      ParticipantEvent.LocalTrackPublished,
      this.onLocalTrackPublished,
    );
    try {
      for (const { track } of this.publications())
        if (track) await this.room.localParticipant.unpublishTrack(track, true);
    } catch (e) {
      this.logger.error("Failed to stop the local tracks", e);
    }
  }

  /** Publishes what the host asked for, less what it has muted since. Safe to call more than once. */
  public start(recovering = false): void {
    if (this.started) return;
    this.started = true;
    const admission = this.captureAdmission;
    const requests = [...this.desired.values()]
      .filter(
        ({ enabled, request }) =>
          enabled && (!recovering || request.source === "screenShare"),
      )
      .map(({ request }) => request);
    const sources = new Set(requests.map((request) => request.source));
    // Microphone and camera in one call so that the browser asks for
    // permission once; the room defaults carry their options. LiveKit
    // resolves these once the track is published, which may block on the
    // connection; LocalTrackPublished is what tells us a track exists.
    if (sources.has("microphone") && sources.has("camera"))
      void this.room.localParticipant.enableCameraAndMicrophone().then(
        () => {
          if (admission && this.captureAdmission === admission)
            this.recordMicrophonePublication(
              this.room.localParticipant.getTrackPublication(
                livekitSources.microphone,
              ),
            );
        },
        async (error: unknown) => {
          if (!admission || this.captureAdmission !== admission) return;
          this.logger.error(
            "Failed to publish the camera and microphone",
            error,
          );
          // A camera refusal must not turn an available microphone into a failed join.
          const microphone = this.desired.get("microphone");
          if (microphone?.enabled)
            await this.publishInitial(microphone.request, admission);
        },
      );
    for (const request of requests)
      if (
        request.source === "screenShare" ||
        !(sources.has("microphone") && sources.has("camera"))
      )
        void this.publishInitial(request, admission);
  }

  public logRecovery(
    source: CaptureSource,
    outcome: "checking" | "ready" | "failed" | "timeout" | "cancelled",
    error?: unknown,
  ): void {
    const publication = this.room.localParticipant.getTrackPublication(
      livekitSources[source],
    );
    const track = publication?.track;
    this.logger.info("Capture recovery", {
      source,
      outcome,
      publication: publication?.trackSid,
      track: track?.mediaStreamTrack?.id,
      readyState: track?.mediaStreamTrack?.readyState,
      browserMuted: track?.mediaStreamTrack?.muted,
      upstreamPaused: track?.isUpstreamPaused,
      sender: track?.sender?.track?.id,
      error: error instanceof Error ? error.name : undefined,
    });
  }

  public setCaptureAllowed(allowed: boolean): void {
    this.captureAdmission = allowed ? (this.captureAdmission ?? {}) : undefined;
    const participant = this.room.localParticipant;
    if (typeof participant.setCaptureAllowed === "function")
      participant.setCaptureAllowed(allowed);
  }

  public observeRecoveredCapture(
    source: CaptureSource,
    onReady: () => void,
  ): () => void {
    const participant = this.room.localParticipant;
    const livekitSource = livekitSources[source];
    let disposed = false;
    let observedPublication: LocalTrackPublication | undefined;
    let observedTrack: LocalTrackPublication["track"] | undefined;

    const detachTrack = (): void => {
      if (!observedTrack) return;
      observedTrack.off(TrackEvent.Restarted, check);
      observedTrack.off(TrackEvent.UpstreamResumed, check);
      observedTrack = undefined;
      observedPublication = undefined;
    };

    const check = (): void => {
      if (disposed) return;
      const publication = observedPublication;
      const track = observedTrack;
      if (!publication || !track) return;
      const output = track.mediaStreamTrack;
      const raw = track.mediaStream?.getTracks()[0] ?? output;
      if (
        this.shouldPublish &&
        this.captureAdmission &&
        participant.getTrackPublication(livekitSource) === publication &&
        publication.track === track &&
        !track.isStopped &&
        !track.isMuted &&
        !track.isUpstreamPaused &&
        output?.readyState === "live" &&
        output.enabled &&
        !output.muted &&
        raw?.readyState === "live" &&
        raw.enabled &&
        !raw.muted &&
        track.sender?.track === output &&
        track.sender.transport?.state !== "closed"
      )
        onReady();
    };

    const attachPublication = (
      publication: LocalTrackPublication | undefined,
    ): void => {
      const track = publication?.track;
      if (publication === observedPublication && track === observedTrack) {
        if (track) check();
        return;
      }
      detachTrack();
      if (!publication || !track) return;
      observedPublication = publication;
      observedTrack = track;
      track.on(TrackEvent.Restarted, check);
      track.on(TrackEvent.UpstreamResumed, check);
      queueMicrotask(check);
    };

    const onPublished = (publication: LocalTrackPublication): void => {
      if (disposed || publication.source !== livekitSource) return;
      attachPublication(publication);
    };

    participant.on(ParticipantEvent.LocalTrackPublished, onPublished);
    attachPublication(participant.getTrackPublication(livekitSource));
    return () => {
      disposed = true;
      participant.off(ParticipantEvent.LocalTrackPublished, onPublished);
      detachTrack();
    };
  }

  public async recoverCapture(
    request: CaptureRequest,
    signal: AbortSignal,
    confirmInitialMicrophone = false,
  ): Promise<void> {
    const participant = this.room.localParticipant;
    const source = livekitSources[request.source];
    let publication = participant.getTrackPublication(source);
    if (
      !publication?.track ||
      publication.isMuted ||
      confirmInitialMicrophone
    ) {
      const revokeStartup = (): void => {
        void this.setEnabled(request.source, false);
      };
      signal.addEventListener("abort", revokeStartup, { once: true });
      try {
        signal.throwIfAborted();
        publication = await this.publish(request);
        signal.throwIfAborted();
        if (
          !publication?.track ||
          publication !== participant.getTrackPublication(source)
        )
          throw new Error("Requested capture has no current publication");
      } finally {
        signal.removeEventListener("abort", revokeStartup);
      }
    }
    const current = publication;
    const track = current.track!;
    const muteUnsettledSender = (): void => {
      if (
        this.captureAdmission &&
        participant.getTrackPublication(source) === current &&
        current.track === track
      )
        void current
          .mute()
          .catch((error: unknown) =>
            this.logger.warn("Could not mute interrupted sender", error),
          );
    };
    signal.throwIfAborted();
    signal.addEventListener("abort", muteUnsettledSender, { once: true });
    try {
      await track.resumeUpstream();
    } finally {
      signal.removeEventListener("abort", muteUnsettledSender);
    }
    signal.throwIfAborted();
    await participant.recoverCapture(source, signal);
    signal.throwIfAborted();
    if (
      participant.getTrackPublication(source) !== current ||
      current.track !== track ||
      current.isMuted
    )
      throw new Error("Recovered capture has no current enabled publication");
    if (request.source === "microphone")
      this.recordMicrophonePublication(current);
  }

  private async publishInitial(
    request: PublishRequest,
    admission: object | undefined,
    retryBusy = true,
  ): Promise<void> {
    try {
      const publication = await this.publish(request);
      if (
        request.source === "microphone" &&
        admission &&
        this.captureAdmission === admission
      )
        this.recordMicrophonePublication(publication);
    } catch (error) {
      if (
        request.source !== "screenShare" &&
        (!admission || this.captureAdmission !== admission)
      )
        return;
      const participant = this.room.localParticipant;
      // WebKit can reject both the combined request and its mic-only fallback
      // in one turn. Give the input time to become available once.
      if (
        retryBusy &&
        request.source === "microphone" &&
        error instanceof DOMException &&
        error.name === "NotReadableError" &&
        participant.lastMicrophoneError === error &&
        !participant.engine?.isClosed &&
        !participant.getTrackPublication(livekitSources.microphone)
      ) {
        const intent = this.desired.get("microphone");
        if (!intent?.enabled) return;
        await new Promise<void>((resolve) =>
          setTimeout(resolve, firstHardwareBusyRetryMs),
        );
        const wanted = this.desired.get("microphone");
        if (
          this.captureAdmission !== admission ||
          !this.shouldPublish ||
          !wanted?.enabled
        )
          return;
        const current = participant.getTrackPublication(
          livekitSources.microphone,
        );
        if (!participant.engine?.isClosed && current?.track && !current.isMuted)
          return this.recordMicrophonePublication(current);
        if (wanted !== intent) return;
        if (!participant.engine?.isClosed && !current)
          return this.publishInitial(intent.request, admission, false);
      }
      this.logger.error(`Failed to publish the ${request.source}`, error);
      if (request.source === "microphone")
        this.failMicrophonePublication(
          error,
          microphoneRejection(
            error,
            this.room.localParticipant.lastMicrophoneError,
          ),
        );
    }
  }

  private recordMicrophonePublication(
    publication: LocalTrackPublication | undefined,
  ): void {
    if (publication === undefined)
      this.failMicrophonePublication(
        new Error("The microphone was not published"),
        "missingPublication",
      );
    else this.onInitialMicrophonePublication?.({ kind: "published" });
  }

  private failMicrophonePublication(
    error: unknown,
    reason: MicrophonePublicationFailure["reason"],
  ): void {
    const participant = this.room.localParticipant;
    const closed = participant.engine?.isClosed;
    this.onInitialMicrophonePublication?.({
      kind: "failed",
      error: toMatrixRTCError(error),
      detail: {
        reason,
        publication: participant.getTrackPublication(livekitSources.microphone)
          ? "present"
          : "absent",
        engine: closed === undefined ? "unknown" : closed ? "closed" : "open",
      },
    });
  }

  /** Publishes one request and resolves with its publication once LiveKit has it. */
  public async publish(
    request: PublishRequest,
  ): Promise<LocalTrackPublication | undefined> {
    const participant = this.room.localParticipant;
    let publication: LocalTrackPublication | undefined;
    if (request.source === "microphone")
      publication = await participant.setMicrophoneEnabled(
        true,
        audioCaptureOptions(request),
      );
    else if (request.source === "camera")
      publication = await participant.setCameraEnabled(
        true,
        videoCaptureOptions(request),
        videoPublishOptions(request.capture),
      );
    else
      publication = await participant.setScreenShareEnabled(
        true,
        screenShareCaptureOptions(request),
        screenSharePublishOptions(request.capture),
      );
    // Until the member has joined, the upstream has to stay paused
    if (!this.shouldPublish) await this.pauseUpstreams();
    return publication;
  }

  public async unpublish(source: MediaSource): Promise<void> {
    const participant = this.room.localParticipant;
    // Takes the screen share audio with it
    if (source === "screenShare") {
      await participant.setScreenShareEnabled(false);
      return;
    }
    const track = participant.getTrackPublication(
      livekitSources[source],
    )?.track;
    if (track) await participant.unpublishTrack(track, true);
  }

  /**
   * Mutes or unmutes a source and reports what resulted: the request where
   * it succeeded, the state LiveKit is left in where it did not (a denied
   * permission, a missing device).
   */
  public async setEnabled(
    source: MediaSource,
    enabled: boolean,
  ): Promise<boolean> {
    const participant = this.room.localParticipant;
    const livekitSource = livekitSources[source];
    try {
      if (source === "microphone")
        await participant.setMicrophoneEnabled(enabled);
      else if (source === "camera") await participant.setCameraEnabled(enabled);
      else {
        const publication = participant.getTrackPublication(livekitSource);
        if (!publication) return false;
        if (enabled) await publication.unmute();
        else await publication.mute();
      }
      // Unmuting restarts the upstream; until the member has joined, it has
      // to stay paused
      if (enabled && !this.shouldPublish) await this.pauseUpstreams();
      return enabled;
    } catch (e) {
      this.logger.error(`Failed to set ${source} enabled=${enabled}`, e);
      return !(participant.getTrackPublication(livekitSource)?.isMuted ?? true);
    }
  }

  public async startPublishing(recovering = false): Promise<void> {
    if (this.shouldPublish) return;
    this.shouldPublish = true;
    // Enabling a track does not resume an upstream that was paused while it
    // was already enabled, so it is done explicitly
    await Promise.all(
      this.publications().map(async ({ track, source }) => {
        const media = mediaSources[source];
        if (
          recovering &&
          (media === "microphone" || media === "camera") &&
          this.desired.get(media)?.enabled
        )
          return;
        if (track?.isUpstreamPaused) await track.resumeUpstream();
      }),
    );
  }

  public async stopPublishing(): Promise<void> {
    this.shouldPublish = false;
    await this.pauseUpstreams();
  }

  private onLocalTrackPublished(publication: LocalTrackPublication): void {
    this.logger.info(`Local ${publication.source} track published`);
    if (!this.shouldPublish)
      this.pauseUpstreams().catch((e) => {
        this.logger.error("Failed to pause the upstream", e);
      });
    // The host may have changed its mind while the track was being created
    const source = mediaSources[publication.source as Track.Source];
    if (this.desired.get(source)?.enabled === false)
      void this.setEnabled(source, false);
  }

  private async pauseUpstreams(): Promise<void> {
    await Promise.all(
      this.publications().map(async ({ track }) => {
        if (track) await track.pauseUpstream();
      }),
    );
  }

  private publications(): LocalTrackPublication[] {
    return [...this.room.localParticipant.trackPublications.values()];
  }

  /**
   * Works on a room that is still connecting too: LiveKit keeps the device
   * in the room's options and gives it to every participant that arrives.
   */
  public async setAudioOutputDevice(deviceId: string): Promise<void> {
    if (this.room.getActiveDevice("audiooutput") === deviceId) return;
    await this.room.switchActiveDevice("audiooutput", deviceId);
  }
}

function microphoneRejection(
  error: unknown,
  lastCaptureError: Error | undefined,
): MicrophonePublicationFailure["reason"] {
  if (error instanceof DOMException) {
    if (error.name === "NotReadableError") return "notReadable";
    if (error.name === "AbortError") return "aborted";
  }
  if (lastCaptureError !== undefined && lastCaptureError === error)
    return "captureError";
  if (error instanceof UnexpectedConnectionState) return "connectionState";
  if (error instanceof PublishTrackError) return "publishError";
  return "rejected";
}
