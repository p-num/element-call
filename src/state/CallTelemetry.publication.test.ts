/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import { type MatrixClient, SyncState } from "matrix-js-sdk";
import { logger } from "matrix-js-sdk/lib/logger";
import { type MatrixRTCSession } from "matrix-js-sdk/lib/matrixrtc";
import {
  type LocalParticipant,
  type Room as LivekitRoom,
  ConnectionState,
  PublishTrackError,
  UnexpectedConnectionState,
} from "livekit-client";
import { BehaviorSubject, EMPTY, NEVER } from "rxjs";
import {
  constant,
  E2eeType,
  Epoch,
  MatrixRTCMode,
  type RTCSlot,
} from "@element-hq/matrixrtc-sdk";

import { createRTCParticipation } from "../../sdk/src/RTCParticipation";
import { createLivekitLocalMedia } from "../../sdk/src/media-backend/livekit/LocalMedia";
import { ConnectionMap } from "../../sdk/src/media-backend/livekit/ConnectionMap";
import { type Connection } from "../../sdk/src/media-backend/livekit/Connection";
import { CallTelemetry, type TelemetryEvent } from "../analytics/CallTelemetry";
import { callFailureDiagnostic } from "../analytics/CallFailureDiagnostic";
import {
  mockEmitter,
  mockMatrixRoom,
  MockRTCSession,
  testScope,
  flushPromises,
} from "../utils/test";
import { observeCallTelemetry } from "./CallTelemetry";

describe("real microphone publication telemetry", () => {
  const captureError = new Error("private capture error");
  it.each([
    [
      new DOMException("private permission detail", "NotAllowedError"),
      "permissionRefused",
      undefined,
    ],
    [new Error("private publication detail"), "failed", "rejected"],
    [captureError, "failed", "captureError"],
    [undefined, "failed", "missingPublication"],
    [
      new DOMException("private device", "NotReadableError"),
      "failed",
      "notReadable",
    ],
    [new DOMException("private abort", "AbortError"), "failed", "aborted"],
    [new PublishTrackError("private rejection", 403), "failed", "publishError"],
    [
      new UnexpectedConnectionState("private connection"),
      "failed",
      "connectionState",
    ],
  ])(
    "preserves the initial microphone failure without reporting connected: %s",
    async (error, outcome, reason) => {
      const scope = testScope();
      const room = mockMatrixRoom({});
      const session = new MockRTCSession(room);
      const rejected = Promise.withResolvers<undefined>();
      const microphone = vi.fn(async () => rejected.promise);
      const transport = {
        type: "livekit" as const,
        livekit_service_url: "https://media.example.org",
      };
      const localParticipant = {
        ...mockEmitter(),
        identity: "local-member",
        isLocal: true,
        trackPublications: new Map(),
        engine: { isClosed: error instanceof UnexpectedConnectionState },
        lastMicrophoneError: captureError,
        setMicrophoneEnabled: microphone,
        setCaptureAllowed: vi.fn(),
        getTrackPublication: () =>
          error instanceof PublishTrackError
            ? { trackSid: "private track" }
            : undefined,
      } as unknown as LocalParticipant;
      const connection = {
        transport,
        serverName: "example.org",
        state$: constant({
          state: "authenticated",
          livekitState: ConnectionState.Connected,
        } as const),
        livekitRoom: {
          ...mockEmitter(),
          options: {},
          setE2EEEnabled: vi.fn(),
          localParticipant,
        } as unknown as LivekitRoom,
      } as Connection;
      const connections = new ConnectionMap();
      connections.add(connection, []);
      const client = {
        ...mockEmitter(),
        getUserId: () => "@alice:example.org",
        getDeviceId: () => "AAAA",
        getSyncState: () => SyncState.Syncing,
      } as unknown as MatrixClient;
      const { participation } = createRTCParticipation(
        scope,
        {
          client,
          room,
          slot: {} as RTCSlot,
          jsSdkSession: session as unknown as MatrixRTCSession,
          members$: constant([]),
          transports: { get: vi.fn(), connected$: constant([]) },
          slotOptions: {
            matrixRTCMode: MatrixRTCMode.Compatibility,
            encryptionSystem: { kind: E2eeType.NONE },
          },
          logger,
        },
        {
          transport,
          publish: [{ source: "microphone" }],
          backend: (backendScope, context) => ({
            transportType: "livekit",
            prepareLocalTransport: async () =>
              Promise.resolve({
                canDelegateDelayedLeave: false,
              }),
            delegateDelayedLeave: vi.fn(),
            local: createLivekitLocalMedia({
              scope: backendScope,
              connectionMap$: constant(new Epoch(connections)),
              localTransport$: constant({
                transport,
                serverName: "example.org",
              }),
              publish: context.publish,
              audioOutputDeviceId$: new BehaviorSubject<string | undefined>(
                undefined,
              ),
              encryptionSystem: context.encryptionSystem,
              logger,
            }),
            mediaFor: () => ({
              tracks$: constant(null),
              encryptionError$: EMPTY,
            }),
            connections$: constant([]),
            setAudioOutputDeviceId: vi.fn(),
            sendData: vi.fn(),
            data$: NEVER,
          }),
        },
      );
      const events: TelemetryEvent[] = [];
      const reportFailure = vi.fn<(event: TelemetryEvent) => void>();
      const telemetry = new CallTelemetry({
        callKind: "dm",
        componentVersion: "test",
        hostAppVersion: "test",
        hostAppBuild: "test",
        track: (event) => events.push(event),
        reportFailure,
      });
      observeCallTelemetry(
        scope,
        telemetry,
        participation,
        session as unknown as MatrixRTCSession,
        room,
      );
      await flushPromises();
      expect(participation.state$.value.kind).toBe("connected");
      expect(microphone).toHaveBeenCalledOnce();
      expect(
        events.filter((event) => event.eventName === "CallJoinOutcome"),
      ).toEqual([]);
      if (error === undefined) rejected.resolve(undefined);
      else rejected.reject(error);
      await flushPromises();
      expect(
        events
          .filter((event) => event.eventName === "CallJoinOutcome")
          .map((event) => event.outcome),
      ).toEqual([outcome]);
      expect(events.some((event) => event.phase === "connected")).toBe(false);
      if (outcome === "failed") {
        const failure = events.find(
          (event) => event.eventName === "CallFailure",
        )!;
        expect(failure).not.toHaveProperty("microphoneFailure");
        expect(reportFailure).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining(failure),
        );
        const diagnostic = callFailureDiagnostic(
          reportFailure.mock.calls[0][0],
        );
        expect(diagnostic).toMatchObject({
          fingerprint: ["call-failure", "microphoneFailed", "joining"],
          contexts: {
            call: {
              microphoneFailure: reason,
              microphonePublication:
                error instanceof PublishTrackError ? "present" : "absent",
              mediaEngine:
                error instanceof UnexpectedConnectionState ? "closed" : "open",
            },
          },
        });
        expect(JSON.stringify(diagnostic)).not.toContain("private");
      } else expect(reportFailure).not.toHaveBeenCalled();
      scope.end();
      expect(
        events.filter((event) => event.eventName === "CallJoinOutcome"),
      ).toHaveLength(1);
    },
  );
});
