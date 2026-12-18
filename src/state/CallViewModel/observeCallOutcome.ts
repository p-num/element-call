/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk";
import { logger as rootLogger } from "matrix-js-sdk/lib/logger";
import {
  EMPTY,
  filter,
  map,
  type Observable,
  shareReplay,
  switchMap,
  take,
  tap,
} from "rxjs";
import { type ObservableScope } from "@element-hq/matrixrtc-sdk";

import {
  type CallLeaveReason,
  type CallOutcomeRoom,
  decideCallOutcome,
  findIncomingInvitation,
  sendCallOutcomeEvent,
} from "./CallOutcome";
import { type CallNotificationWrapper } from "./CallNotificationLifecycle";

export interface ObserveCallOutcomeProps {
  scope: ObservableScope;
  client: Pick<MatrixClient, "sendEvent">;
  room: CallOutcomeRoom;
  leave$: Observable<CallLeaveReason>;
  sentCallNotification$: Observable<CallNotificationWrapper | null>;
  /** Emits current remote RTC memberships; own user's other devices are filtered out. */
  remoteMembers$: Observable<ReadonlyArray<{ userId: string }>>;
  /** Emits invitation event IDs that confirmed ringing on a peer device. */
  remoteAlertEventIds$?: Observable<ReadonlySet<string>>;
  localUserId: string | null;
  invitationEventId?: string | null;
  membershipsAtJoin?: readonly { userId: string; eventId: string }[];
  callKind: "outgoing" | "incoming" | "group";
}

export interface CallExit {
  reason: CallLeaveReason;
  history?: Promise<unknown>;
}

export function observeCallOutcome({
  scope,
  client,
  room,
  leave$,
  sentCallNotification$,
  remoteMembers$,
  remoteAlertEventIds$,
  localUserId,
  membershipsAtJoin,
  invitationEventId,
  callKind,
}: ObserveCallOutcomeProps): Observable<CallExit> {
  if (callKind === "group" || localUserId === null)
    return leave$.pipe(
      take(1),
      map((reason) => ({ reason })),
      scope.bind(),
      shareReplay(1),
    );

  // Only older hosts need the timeline. A selected invitation remains valid
  // across widget sync delays and membership event rotation.
  const legacyInvitation =
    callKind === "incoming" && invitationEventId == null
      ? findIncomingInvitation(room, localUserId, Date.now(), membershipsAtJoin)
      : null;
  const incomingId =
    callKind === "incoming"
      ? (invitationEventId ?? legacyInvitation?.eventId)
      : null;
  let sentNotificationEventId: string | null = null;
  let answeredAtMs: number | null = null;
  let didRing = false;

  if (callKind === "outgoing") {
    sentCallNotification$
      .pipe(
        filter(
          (notification): notification is CallNotificationWrapper =>
            !!notification?.event_id &&
            notification.notification_type === "ring" &&
            notification.lifetime > 0,
        ),
        take(1),
        tap((notification) => {
          sentNotificationEventId = notification.event_id;
        }),
        switchMap((notification) =>
          (remoteAlertEventIds$ ?? EMPTY).pipe(
            filter((ids) => ids.has(notification.event_id)),
            take(1),
          ),
        ),
        scope.bind(),
      )
      .subscribe(() => {
        didRing = true;
      });
  }

  remoteMembers$
    .pipe(
      scope.bind(),
      filter((members) =>
        members.some(
          (member) =>
            member.userId !== localUserId &&
            (!legacyInvitation || member.userId === legacyInvitation.sender),
        ),
      ),
      take(1),
    )
    .subscribe(() => {
      answeredAtMs = Date.now();
    });

  return leave$.pipe(
    take(1),
    map((leaveReason): CallExit => {
      const decision = decideCallOutcome({
        isDirectCall: true,
        leaveReason,
        sentNotificationEventId,
        relatedNotificationEventId:
          incomingId && /^\$\S+$/.test(incomingId) ? incomingId : null,
        wasAnswered: answeredAtMs !== null,
        didRing,
        answeredAtMs,
        endedAtMs: Date.now(),
      });
      if (!decision) return { reason: leaveReason };
      const history = sendCallOutcomeEvent(client, room.roomId, decision).catch(
        () => {
          rootLogger.warn("Call ended without a confirmed history update");
        },
      );
      return { reason: leaveReason, history };
    }),
    scope.bind(),
    shareReplay(1),
  );
}
