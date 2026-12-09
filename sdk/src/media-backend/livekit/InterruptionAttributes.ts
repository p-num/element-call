/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { observeParticipantEvents } from "@livekit/components-core";
import {
  ConnectionState,
  ParticipantEvent,
  type Participant,
  RoomEvent,
  SignalRequestError,
} from "livekit-client";
import { type Logger } from "matrix-js-sdk/lib/logger";
import { deepCompare } from "matrix-js-sdk/lib/utils";
import {
  BehaviorSubject,
  combineLatest,
  distinctUntilChanged,
  fromEvent,
  map,
  merge,
  of,
  type Subscription,
  switchMap,
  tap,
  timer,
} from "rxjs";

import { type RTCMember } from "../../api";
import {
  type CallInterruption,
  type PeerInterruptionStatus,
} from "../../media-api";
import { type Behavior } from "../../reactive/Behavior";
import { type ObservableScope } from "../../reactive/ObservableScope";
import { mapScoped } from "../../utils/mapScoped";
import { type Connection } from "./Connection";
import { type ParticipantSource } from "./ParticipantSource";

const prefix = "io.letro.call.interruption.";
type Membership = Pick<RTCMember, "memberId" | "legacyJoinId">;
interface Snapshot {
  memberId: string;
  legacyJoinId: string | null;
  publisherSid: string;
  sequence: number;
  kind: CallInterruption["kind"];
}

export function followInterruptionAttributes({
  scope,
  connection$,
  membership$,
  interruption$,
  logger,
}: {
  scope: ObservableScope;
  connection$: Behavior<Connection | null>;
  membership$: Behavior<Membership | null>;
  interruption$: Behavior<CallInterruption>;
  logger: Logger;
}): Behavior<PeerInterruptionStatus> {
  const delivery = new BehaviorSubject<PeerInterruptionStatus>({
    kind: "inactive",
  });
  let sequence = 0;
  const owner$ = scope.behavior(
    combineLatest([connection$, membership$]).pipe(
      switchMap(([connection, member]) =>
        connection === null || member === null
          ? of(null)
          : connection.state$.pipe(
              map((state) =>
                state.state === "authenticated" &&
                state.livekitState === ConnectionState.Connected
                  ? {
                      participant: connection.livekitRoom.localParticipant,
                      sid: connection.livekitRoom.localParticipant.sid,
                      memberId: member.memberId,
                      legacyJoinId: member.legacyJoinId ?? null,
                    }
                  : null,
              ),
            ),
      ),
      distinctUntilChanged(
        (a, b) =>
          a === b ||
          (a !== null &&
            b !== null &&
            a.participant === b.participant &&
            a.sid === b.sid &&
            a.memberId === b.memberId &&
            a.legacyJoinId === b.legacyJoinId),
      ),
    ),
  );
  owner$.pipe(scope.bind()).subscribe((owner) => {
    if (owner === null) delivery.next({ kind: "inactive" });
  });
  mapScoped(scope, owner$, (ownerScope, owner) => {
    const { participant } = owner;
    let active = true;
    const isCurrent = (): boolean => active && participant.sid === owner.sid;
    let retry: Subscription | undefined;
    const retry$ = new BehaviorSubject(0);
    ownerScope.onEnd(() => {
      active = false;
      retry?.unsubscribe();
    });
    const desired$ = ownerScope.behavior(
      interruption$.pipe(
        map(({ kind }) => kind),
        distinctUntilChanged(),
        map((kind): Snapshot => ({
          memberId: owner.memberId,
          legacyJoinId: owner.legacyJoinId,
          publisherSid: owner.sid,
          sequence: ++sequence,
          kind,
        })),
      ),
    );
    const writes$ = ownerScope.behavior(
      combineLatest([
        desired$,
        observeParticipantEvents(
          participant,
          ParticipantEvent.AttributesChanged,
          ParticipantEvent.ParticipantPermissionsChanged,
        ),
        retry$,
      ]),
    );
    ownerScope.reconcile(writes$, async ([snapshot]) => {
      retry?.unsubscribe();
      if (!isCurrent()) return;
      const state = (
        kind: "pending" | "acknowledged" | "unavailable",
      ): void => {
        if (!isCurrent() || desired$.value !== snapshot) return;
        const next = {
          kind,
          sequence: snapshot.sequence,
          status: snapshot.kind,
        };
        if (deepCompare(delivery.value, next)) return;
        delivery.next(next);
        logger.info("[PeerInterruption] Publication", {
          ...next,
          publisherSid: owner.sid,
        });
      };
      if (!participant.permissions?.canUpdateMetadata) {
        delivery.next({ kind: "unsupported" });
        logger.warn(
          "Peer interruption status is unsupported by this participant's grant",
          {
            sequence: snapshot.sequence,
            status: snapshot.kind,
            publisherSid: owner.sid,
          },
        );
        return;
      }
      const key = attributeKey(snapshot);
      const value = JSON.stringify(snapshot);
      const attributes: Record<string, string> = {};
      if (participant.attributes[key] !== value) attributes[key] = value;
      for (const [oldKey, oldValue] of Object.entries(participant.attributes)) {
        const old = parseSnapshot(oldKey, oldValue);
        if (
          old !== null &&
          (old.publisherSid !== owner.sid || old.sequence < snapshot.sequence)
        )
          attributes[oldKey] = "";
      }
      if (Object.keys(attributes).length === 0) {
        state("acknowledged");
        return;
      }
      state("pending");
      try {
        // Freeze the delta before awaiting so obsolete cleanup cannot remove a newer revision.
        await participant.setAttributes(attributes);
        state("acknowledged");
      } catch (error) {
        if (!isCurrent()) return;
        state("unavailable");
        logger.warn("Peer interruption status was not acknowledged", {
          sequence: snapshot.sequence,
          status: snapshot.kind,
          reason: error instanceof Error ? error.name : "unknown",
        });
        if (
          error instanceof SignalRequestError &&
          error.reason !== "TimeoutError"
        )
          return;
        retry = timer(1_000)
          .pipe(ownerScope.bind())
          .subscribe(() => retry$.next(retry$.value + 1));
      }
    });
  });
  return delivery;
}

export function remoteInterruptionAttributes$(
  scope: ObservableScope,
  source$: Behavior<ParticipantSource>,
  member: Membership,
  logger?: Logger,
): Behavior<CallInterruption | null> {
  return scope.behavior(
    source$.pipe(
      switchMap((source) => {
        if (source === null) return of(null);
        return merge(
          of(null),
          fromEvent(source.room, RoomEvent.ConnectionStateChanged),
          ...source.participants.map((participant) =>
            observeParticipantEvents(
              participant,
              ParticipantEvent.AttributesChanged,
            ),
          ),
        ).pipe(
          map(() => {
            if (source.room.state !== ConnectionState.Connected) return null;
            let latest: Snapshot | null = null;
            for (const participant of source.participants) {
              for (const [key, value] of Object.entries(
                participant.attributes ?? {},
              )) {
                const snapshot = parseSnapshot(key, value);
                if (
                  snapshot !== null &&
                  matches(snapshot, participant, member) &&
                  (latest === null || snapshot.sequence > latest.sequence)
                )
                  latest = snapshot;
              }
            }
            return latest;
          }),
        );
      }),
      distinctUntilChanged(deepCompare),
      tap((snapshot) =>
        logger?.info(
          "[PeerInterruption] Received",
          snapshot === null
            ? { status: "unknown" }
            : {
                status: snapshot.kind,
                sequence: snapshot.sequence,
                publisherSid: snapshot.publisherSid,
              },
        ),
      ),
      map((snapshot) => (snapshot === null ? null : { kind: snapshot.kind })),
    ),
  );
}

function attributeKey(snapshot: Snapshot): string {
  return `${prefix}${snapshot.publisherSid}.${snapshot.sequence}`;
}

function matches(
  snapshot: Snapshot,
  participant: Participant,
  member: Membership,
): boolean {
  return (
    snapshot.publisherSid === participant.sid &&
    snapshot.memberId === member.memberId &&
    snapshot.legacyJoinId === (member.legacyJoinId ?? null)
  );
}

function parseSnapshot(key: string, value: string): Snapshot | null {
  if (!key.startsWith(prefix) || value.length > 2_048) return null;
  try {
    const data: unknown = JSON.parse(value);
    if (
      typeof data !== "object" ||
      data === null ||
      !("memberId" in data) ||
      typeof data.memberId !== "string" ||
      !("legacyJoinId" in data) ||
      (data.legacyJoinId !== null && typeof data.legacyJoinId !== "string") ||
      !("publisherSid" in data) ||
      typeof data.publisherSid !== "string" ||
      !data.publisherSid ||
      !("sequence" in data) ||
      typeof data.sequence !== "number" ||
      !Number.isSafeInteger(data.sequence) ||
      data.sequence <= 0 ||
      !("kind" in data) ||
      (data.kind !== "normal" &&
        data.kind !== "interrupted" &&
        data.kind !== "resuming" &&
        data.kind !== "unavailable")
    )
      return null;
    const snapshot: Snapshot = {
      memberId: data.memberId,
      legacyJoinId: data.legacyJoinId,
      publisherSid: data.publisherSid,
      sequence: data.sequence,
      kind: data.kind,
    };
    return key === attributeKey(snapshot) ? snapshot : null;
  } catch {
    return null;
  }
}
