/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk";
import { logger as rootLogger } from "matrix-js-sdk/lib/logger";
import { EMPTY, filter, type Observable, switchMap, take, tap } from "rxjs";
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
  localUserId: string;
  membershipsAtJoin?: readonly { userId: string; eventId: string }[];
  callKind: "outgoing" | "incoming" | "group";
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
  callKind,
}: ObserveCallOutcomeProps): Observable<CallLeaveReason> {
  if (callKind === "group") return leave$;

  const invitationAtJoin =
    callKind === "incoming"
      ? findIncomingInvitation(room, localUserId, Date.now(), membershipsAtJoin)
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
        members.some((member) =>
          callKind === "incoming"
            ? member.userId === invitationAtJoin?.sender
            : member.userId !== localUserId,
        ),
      ),
      take(1),
    )
    .subscribe(() => {
      answeredAtMs = Date.now();
    });

  return leave$.pipe(
    take(1),
    tap((leaveReason) => {
      const decision = decideCallOutcome({
        isDirectCall: true,
        leaveReason,
        sentNotificationEventId,
        relatedNotificationEventId: invitationAtJoin?.eventId ?? null,
        wasAnswered: answeredAtMs !== null,
        didRing,
        answeredAtMs,
        endedAtMs: Date.now(),
      });
      // Start the widget request while the bridge is alive. Media teardown must
      // never depend on its reply.
      if (decision !== null) {
        void sendCallOutcomeEvent(client, room.roomId, decision).catch(() => {
          rootLogger.warn("Call ended without a confirmed history update");
        });
      }
    }),
    scope.share,
  );
}
