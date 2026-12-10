/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventType, RelationType, type MatrixClient } from "matrix-js-sdk";
import { logger as rootLogger } from "matrix-js-sdk/lib/logger";

/** Minimal room surface used to locate a related notification. */
export interface CallOutcomeRoom {
  roomId: string;
  getLiveTimeline: () => {
    getEvents: () => ReadonlyArray<{
      getType: () => string;
      getSender: () => string | undefined;
      getId: () => string | undefined;
    }>;
  };
}

/** Encrypted Direct-call disposition folded onto `m.rtc.notification`. */
export const CALL_OUTCOME_EVENT_TYPE = "org.letro.call.outcome";

export type CallOutcomeKind = "answered" | "missed" | "cancelled";

export type CallLeaveReason =
  | "user"
  | "timeout"
  | "decline"
  | "allOthersLeft"
  | "error";

export interface CallOutcomeEventContent {
  "m.relates_to": {
    rel_type: typeof RelationType.Reference;
    event_id: string;
  };
  outcome: CallOutcomeKind;
  answered_at?: number;
  ended_at?: number;
}

export interface CallOutcomeDecision {
  notificationEventId: string;
  outcome: CallOutcomeKind;
  answeredAtMs?: number;
  endedAtMs?: number;
}

export interface DecideCallOutcomeInput {
  leaveReason: CallLeaveReason;
  /** Event id of an `m.rtc.notification` this client sent (caller). */
  sentNotificationEventId: string | null;
  /** Event id of a related notification found in the room (callee). */
  relatedNotificationEventId: string | null;
  /** True once a remote participant was observed in the RTC session. */
  wasAnswered: boolean;
  answeredAtMs: number | null;
  endedAtMs: number;
}

/**
 * Choose whether to emit `org.letro.call.outcome` and which fields to send.
 *
 * Declines stay on `m.rtc.decline`. Caller emits cancelled/missed; answered is
 * emitted by the last leaver or caller, and the callee may emit answered too.
 */
export function decideCallOutcome(
  input: DecideCallOutcomeInput,
): CallOutcomeDecision | null {
  if (input.leaveReason === "decline" || input.leaveReason === "error")
    return null;

  const notificationEventId =
    input.sentNotificationEventId ?? input.relatedNotificationEventId;
  if (notificationEventId === null) return null;

  const isCaller = input.sentNotificationEventId !== null;

  if (input.wasAnswered) {
    return {
      notificationEventId,
      outcome: "answered",
      answeredAtMs: input.answeredAtMs ?? undefined,
      endedAtMs: input.endedAtMs,
    };
  }

  // cancelled / missed are caller-only
  if (!isCaller) return null;

  if (input.leaveReason === "timeout") {
    return { notificationEventId, outcome: "missed" };
  }

  // user hangup or auto-leave while still unanswered
  return { notificationEventId, outcome: "cancelled" };
}

export function buildCallOutcomeContent(
  decision: CallOutcomeDecision,
): CallOutcomeEventContent {
  const content: CallOutcomeEventContent = {
    "m.relates_to": {
      rel_type: RelationType.Reference,
      event_id: decision.notificationEventId,
    },
    outcome: decision.outcome,
  };
  if (decision.answeredAtMs !== undefined)
    content.answered_at = decision.answeredAtMs;
  if (decision.endedAtMs !== undefined) content.ended_at = decision.endedAtMs;
  return content;
}

/** Most recent `m.rtc.notification` in the live timeline not sent by us. */
export function findRelatedRtcNotificationEventId(
  room: Pick<CallOutcomeRoom, "getLiveTimeline">,
  localUserId: string,
): string | null {
  const events = room.getLiveTimeline().getEvents();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (
      event.getType() === EventType.RTCNotification &&
      event.getSender() !== localUserId
    ) {
      return event.getId() ?? null;
    }
  }
  return null;
}

export async function sendCallOutcomeEvent(
  client: Pick<MatrixClient, "sendEvent">,
  roomId: string,
  decision: CallOutcomeDecision,
): Promise<string | undefined> {
  const logger = rootLogger.getChild("[CallOutcome]");
  const content = buildCallOutcomeContent(decision);
  try {
    const result = await client
      // @ts-expect-error - org.letro.call.outcome is not part of TimelineEvents but custom events are allowed.
      .sendEvent(roomId, CALL_OUTCOME_EVENT_TYPE, content);
    logger.info("Sent call outcome", {
      outcome: decision.outcome,
      notificationEventId: decision.notificationEventId,
      eventId: result.event_id,
    });
    return result.event_id;
  } catch (error) {
    logger.error("Failed to send call outcome", error);
    throw error;
  }
}
