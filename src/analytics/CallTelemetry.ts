/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MicrophonePublicationFailure } from "@element-hq/matrixrtc-sdk";
import { Subject } from "rxjs";

import { type CorrelationUpdate } from "./ParticipationGraph";

export type CallPhase =
  | "initiation"
  | "ringing"
  | "firstRemoteAudio"
  | "firstRemoteVideo"
  | "connected"
  | "disconnected"
  | "reconnected"
  | "failed"
  | "timedOut"
  | "terminated";
export type EndReason =
  | "left"
  | "othersLeft"
  | "declined"
  | "unanswered"
  | "ringNotSent"
  | "empty"
  | "slotClosed"
  | "connectionLost"
  | "unknown";
export type CallReason =
  | EndReason
  | "failed"
  | "permissionRefused"
  | "abandoned"
  | "replaced"
  | "widgetSetupFailed"
  | "joinTimedOut"
  | "widgetLoadTimedOut"
  | "webContentProcessTerminated"
  | "componentEnded";
export type FailureCause =
  | "joinTimedOut"
  | "joinRefused"
  | "slotClosed"
  | "noMediaServer"
  | "tokenEndpointUnsupported"
  | "connectionLostNeverConnected"
  | "connectionLostRefused"
  | "connectionLostBudget"
  | "microphoneFailed"
  | "other";
export type Failure = {
  cause: FailureCause;
  microphone?: MicrophonePublicationFailure;
  stage: "homeserver" | "media";
  step:
    | "transportDiscovery"
    | "membership"
    | "mediaToken"
    | "mediaConnection"
    | "unknown";
};
export type LifecycleReport = {
  phase: CallPhase;
  reason?: CallReason;
  componentAttemptId: string;
};
export type NativeCallHost = {
  platform: "ios" | "android";
  version: string;
  build: string;
};
export type LifecycleAcknowledgement = {
  hostAttemptId: string;
  host?: NativeCallHost;
};
export type TelemetryEvent = {
  eventName: string;
  [key: string]: string | number | undefined;
};

export interface CallTelemetryOptions {
  callKind: "dm" | "group";
  componentVersion: string;
  hostAppVersion: string;
  hostAppBuild: string;
  track(event: TelemetryEvent): void;
  reportLifecycle?(
    report: LifecycleReport,
  ): Promise<LifecycleAcknowledgement | undefined> | void;
  reportFailure?(event: TelemetryEvent): void;
  onHostAcknowledged?(acknowledgement: LifecycleAcknowledgement): void;
  attributeRtcError?(error: object): void;
  endAttribution?(): void;
  lifecycleOwner?: "component" | "host";
  isCurrent?(): boolean;
  canReportCorrelation?(): boolean;
  now?(): number;
  attemptId?: string;
}

/** One join attempt; the clock and sinks are owned by the caller, never by the page. */
export class CallTelemetry {
  private readonly now: () => number;
  private readonly started: number;
  private readonly common: TelemetryEvent;
  private sequence = 0;
  private terminal = false;
  private ending = false;
  private rang = false;
  private readonly receivedMedia = new Set<"audio" | "video">();
  private invitationObserved = false;
  private invitationId: string | undefined;
  private invitationReported = false;
  private connectedAt: number | undefined;
  private disconnected = false;
  private participantsMax = 1;
  private sessionId: string | undefined;
  private hostAttemptId: string | undefined;
  private host: NativeCallHost | undefined;
  private readonly correlationReady = new Subject<void>();
  public readonly correlationReady$ = this.correlationReady.asObservable();

  public constructor(private readonly options: CallTelemetryOptions) {
    this.now = options.now ?? (() => performance.now());
    this.started = this.now();
    this.common = {
      eventName: "",
      callImplementation: "embedded",
      callPlatform: "web",
      callComponentVersion: options.componentVersion,
      attemptId: options.attemptId ?? crypto.randomUUID(),
      callKind: options.callKind,
    };
    this.track("CallJoinAttempted");
    this.lifecycle("initiation");
  }

  public ringing(): void {
    if (!this.isCurrent() || this.terminal || this.ending || this.rang) return;
    this.rang = true;
    this.lifecycle("ringing");
  }

  public remoteMedia(kind: "audio" | "video"): void {
    if (
      !this.isCurrent() ||
      this.terminal ||
      this.ending ||
      this.receivedMedia.has(kind)
    )
      return;
    this.receivedMedia.add(kind);
    this.lifecycle(kind === "audio" ? "firstRemoteAudio" : "firstRemoteVideo");
  }

  public async invitationSent(eventId: string): Promise<void> {
    if (
      this.invitationObserved ||
      !this.isCurrent() ||
      this.options.canReportCorrelation?.() === false ||
      typeof eventId !== "string" ||
      !eventId.startsWith("$")
    )
      return;
    this.invitationObserved = true;
    const bytes = new TextEncoder().encode(
      `letro-call-invitation-v1\u0000${eventId}`,
    );
    const digest = await crypto.subtle
      ?.digest("SHA-256", bytes)
      .catch(() => undefined);
    if (digest === undefined) return;
    this.invitationId = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    this.publishInvitation();
  }

  public attributeRtcError(error: object): void {
    this.options.attributeRtcError?.(error);
  }

  public close(): void {
    this.options.endAttribution?.();
    this.end("unknown");
  }

  public connection(connected: boolean): void {
    if (!this.isCurrent() || this.terminal || this.ending) return;
    if (connected) {
      if (this.connectedAt === undefined) {
        this.connectedAt = this.now();
        this.track("CallJoinOutcome", { outcome: "connected" });
        this.lifecycle("connected");
      } else if (this.disconnected) {
        this.lifecycle("reconnected");
      }
      this.disconnected = false;
    } else if (this.connectedAt !== undefined && !this.disconnected) {
      this.disconnected = true;
      this.lifecycle("disconnected", "connectionLost");
    }
  }

  public participants(count: number): void {
    if (
      this.isCurrent() &&
      !this.terminal &&
      !this.ending &&
      Number.isSafeInteger(count)
    )
      this.participantsMax = Math.max(this.participantsMax, count);
  }

  public correlation(update: CorrelationUpdate): void {
    if (!this.canCorrelate()) return;
    this.sessionId = update.canonicalRoot;
    this.options.track({
      ...this.correlationSupplementary(),
      ...update,
      eventName: "CallCorrelation",
    });
  }

  public captureRecoveryFailed(source: "microphone" | "camera"): void {
    if (!this.isCurrent() || this.terminal || this.ending) return;
    const joining = this.connectedAt === undefined;
    this.options.reportFailure?.({
      ...this.common,
      eventName: "CallFailure",
      cause: `${source}RecoveryFailed`,
      phase: joining ? "joining" : "inCall",
      ...(joining && { stage: "media", step: "mediaConnection" }),
    });
  }

  public fail(failure: Failure): void {
    if (!this.isCurrent() || this.terminal || this.ending) return;
    this.ending = true;
    const phase = this.connectedAt === undefined ? "joining" : "inCall";
    const event = {
      ...this.common,
      eventName: "CallFailure",
      cause: failure.cause,
      phase,
      ...(phase === "joining"
        ? { stage: failure.stage, step: failure.step }
        : {}),
    };
    this.options.track(event);
    if (this.isCurrent()) {
      const microphone = failure.microphone;
      this.options.reportFailure?.(
        microphone
          ? {
              ...event,
              microphoneFailure: microphone.reason,
              microphonePublication: microphone.publication,
              mediaEngine: microphone.engine,
            }
          : event,
      );
    }
    if (this.connectedAt === undefined)
      this.track("CallJoinOutcome", { outcome: "failed" });
    this.lifecycle(
      failure.cause === "joinTimedOut" ? "timedOut" : "failed",
      failure.cause === "joinTimedOut" ? "joinTimedOut" : "failed",
    );
    this.finish(
      this.connectedAt === undefined ? undefined : "connectionLost",
      "failed",
    );
  }

  public end(reason: EndReason = "left"): void {
    if (!this.isCurrent() || this.terminal || this.ending) return;
    this.ending = true;
    if (this.connectedAt === undefined && reason !== "unknown") {
      this.track("CallJoinOutcome", {
        outcome: "abandoned",
        ...(reason === "left" ? {} : { endReason: reason }),
      });
    }
    if (reason === "unanswered") this.lifecycle("timedOut", reason);
    this.finish(reason, reason);
  }

  public permissionRefused(): void {
    if (!this.isCurrent() || this.terminal || this.ending) return;
    this.ending = true;
    if (this.connectedAt === undefined)
      this.track("CallJoinOutcome", { outcome: "permissionRefused" });
    this.finish(
      this.connectedAt === undefined ? undefined : "left",
      "permissionRefused",
    );
  }

  private finish(endReason: EndReason | undefined, reason: CallReason): void {
    if (this.connectedAt !== undefined)
      this.track("CallParticipationEnded", {
        endReason: endReason ?? "left",
        durationMs: Math.max(0, Math.floor(this.now() - this.connectedAt)),
        participantsMax: this.participantsMax,
      });
    this.lifecycle("terminated", reason);
    this.terminal = true;
    this.ending = false;
    this.correlationReady.complete();
  }

  public canCorrelate(): boolean {
    return (
      this.isCurrent() &&
      this.options.canReportCorrelation?.() !== false &&
      !this.terminal &&
      !this.ending &&
      (this.options.lifecycleOwner !== "host" ||
        this.hostAttemptId !== undefined)
    );
  }

  private publishInvitation(): void {
    if (
      !this.canCorrelate() ||
      this.invitationReported ||
      this.invitationId === undefined
    )
      return;
    this.invitationReported = true;
    this.options.track({
      ...this.correlationSupplementary(),
      eventName: "CallCorrelation",
      correlationKind: "invitation",
      invitationId: this.invitationId,
      invitationRole: "sent",
    });
  }

  private lifecycle(phase: CallPhase, reason?: CallReason): void {
    if (!this.isCurrent() || this.terminal) return;
    if (this.options.lifecycleOwner !== "host")
      this.options.track({
        ...this.supplementary(),
        eventName: "CallLifecycle",
        phase,
        ...(reason === undefined ? {} : { reason }),
        ...(phase === "connected" || phase === "reconnected"
          ? { connectionScope: "localMedia" }
          : {}),
      });
    if (!this.isCurrent() || this.terminal) return;
    const acknowledgement = this.options.reportLifecycle?.({
      phase,
      componentAttemptId: String(this.common.attemptId),
      ...(reason === undefined ? {} : { reason }),
    });
    if (acknowledgement !== undefined)
      void acknowledgement
        .then((reply) => {
          if (
            !this.isCurrent() ||
            this.terminal ||
            this.ending ||
            reply === undefined ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
              reply.hostAttemptId,
            )
          )
            return;
          const hostAttemptId = reply.hostAttemptId.toLowerCase();
          if (
            this.hostAttemptId !== undefined &&
            this.hostAttemptId !== hostAttemptId
          )
            return;
          const host = validNativeCallHost(reply.host);
          if (this.host === undefined && host !== undefined) {
            this.host = host;
            this.options.onHostAcknowledged?.({
              hostAttemptId,
              host,
            });
          }
          if (this.hostAttemptId === undefined) {
            this.hostAttemptId = hostAttemptId;
            this.publishInvitation();
            this.correlationReady.next();
          }
        })
        .catch(() => {});
  }

  private correlationSupplementary(): TelemetryEvent {
    return {
      ...this.supplementary(),
      ...(this.host === undefined
        ? {}
        : {
            callPlatform: this.host.platform,
            hostAppVersion: this.host.version,
            hostAppBuild: this.host.build,
          }),
    };
  }

  private supplementary(): TelemetryEvent {
    return {
      ...this.common,
      attemptId: this.hostAttemptId ?? this.common.attemptId,
      schemaVersion: 1,
      eventSource: "component",
      sequence: ++this.sequence,
      elapsedMs: Math.max(0, Math.floor(this.now() - this.started)),
      hostAppVersion: this.options.hostAppVersion,
      hostAppBuild: this.options.hostAppBuild,
      correlationState:
        this.sessionId === undefined ? "unbound" : "provisional",
      ...(this.sessionId === undefined ? {} : { sessionId: this.sessionId }),
    };
  }

  private track(
    eventName: string,
    properties: Omit<TelemetryEvent, "eventName"> = {},
  ): void {
    if (!this.isCurrent()) return;
    this.options.track({ ...this.common, ...properties, eventName });
  }

  private isCurrent(): boolean {
    return this.options.isCurrent?.() !== false;
  }
}

function validNativeCallHost(
  host: NativeCallHost | undefined,
): NativeCallHost | undefined {
  if (
    host &&
    (host.platform === "ios" || host.platform === "android") &&
    typeof host.version === "string" &&
    /^\d{1,8}(?:\.\d{1,8}){1,3}$/.test(host.version) &&
    typeof host.build === "string" &&
    /^\d{1,18}$/.test(host.build)
  )
    return {
      platform: host.platform,
      version: host.version,
      build: host.build,
    };
  return undefined;
}
