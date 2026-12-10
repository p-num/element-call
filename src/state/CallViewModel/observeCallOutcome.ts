/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk";
import { logger as rootLogger } from "matrix-js-sdk/lib/logger";
import { concatMap, type Observable, type Subscription } from "rxjs";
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
  /** Emits true once a remote RTC participant has been observed. */
  remotePresent$: Observable<boolean>;
  localUserId: string;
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
  remotePresent$,
  localUserId,
}: ObserveCallOutcomeProps): Observable<CallLeaveReason> {
  const logger = rootLogger.getChild("[CallOutcome]");

  let sentNotificationEventId: string | null = null;
  let wasAnswered = false;
  let answeredAtMs: number | null = null;

  const tracking: Subscription[] = [];
  tracking.push(
    sentCallNotification$.subscribe((notification) => {
      if (notification?.event_id)
        sentNotificationEventId = notification.event_id;
    }),
  );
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
        leaveReason,
        sentNotificationEventId,
        relatedNotificationEventId: findRelatedRtcNotificationEventId(
          room,
          localUserId,
        ),
        wasAnswered,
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
