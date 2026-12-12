/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk";
import { logger as rootLogger } from "matrix-js-sdk/lib/logger";
import { concatMap, map, type Observable, type Subscription } from "rxjs";
import { type ObservableScope } from "@element-hq/matrixrtc-sdk";

import {
  type CallLeaveReason,
  type CallOutcomeRoom,
  decideCallOutcome,
  findRelatedRtcNotificationEventId,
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
  /** True only for Direct / 1:1 ringing calls; group calls never emit outcomes. */
  isDirectCall: boolean;
}

/**
 * Delays each leave emission until an `org.letro.call.outcome` send attempt
 * finishes (when one is warranted), so the widget client is still usable.
 */
export function observeCallOutcome({
  scope,
  client,
  room,
  leave$,
  sentCallNotification$,
  remoteMembers$,
  remoteAlertEventIds$,
  localUserId,
  isDirectCall,
}: ObserveCallOutcomeProps): Observable<CallLeaveReason> {
  if (!isDirectCall) return leave$;

  const logger = rootLogger.getChild("[CallOutcome]");
  const sessionStartedAtMs = Date.now();

  let sentNotificationEventId: string | null = null;
  let wasAnswered = false;
  let answeredAtMs: number | null = null;
  const alertedEventIds = new Set<string>();

  const remotePresent$ = remoteMembers$.pipe(
    map((members) => members.some((member) => member.userId !== localUserId)),
  );

  const tracking: Subscription[] = [];
  tracking.push(
    sentCallNotification$.subscribe((notification) => {
      if (
        notification?.event_id &&
        notification.notification_type === "ring" &&
        notification.lifetime > 0
      ) {
        sentNotificationEventId = notification.event_id;
      }
    }),
  );
  if (remoteAlertEventIds$) {
    tracking.push(
      remoteAlertEventIds$.subscribe((ids) => {
        for (const id of ids) alertedEventIds.add(id);
      }),
    );
  }
  tracking.push(
    remotePresent$.subscribe((present) => {
      if (wasAnswered || !present) return;
      wasAnswered = true;
      answeredAtMs = Date.now();
    }),
  );
  scope.onEnd(() => {
    for (const sub of tracking) sub.unsubscribe();
  });

  return leave$.pipe(
    concatMap(async (leaveReason) => {
      const decision = decideCallOutcome({
        isDirectCall,
        leaveReason,
        sentNotificationEventId,
        relatedNotificationEventId: findRelatedRtcNotificationEventId(
          room,
          localUserId,
          sessionStartedAtMs,
        ),
        wasAnswered,
        didRing:
          sentNotificationEventId !== null &&
          alertedEventIds.has(sentNotificationEventId),
        answeredAtMs,
        endedAtMs: Date.now(),
      });
      if (decision !== null) {
        try {
          await sendCallOutcomeEvent(client, room.roomId, decision);
        } catch (error) {
          // Leave still proceeds; clients keep a generic Call tile without outcome.
          logger.warn("Call outcome emit failed; continuing leave", error);
        }
      }
      return leaveReason;
    }),
  );
}
