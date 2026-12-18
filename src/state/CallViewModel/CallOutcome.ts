/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventType, RelationType, type MatrixClient } from "matrix-js-sdk";

/** Minimal timeline event surface used to locate a related notification. */
export interface CallOutcomeTimelineEvent {
  getType: () => string;
  getSender: () => string | undefined;
  getId: () => string | undefined;
  getTs: () => number;
  getContent: () => Record<string, unknown>;
}

/** Minimal room surface used to locate a related notification. */
export interface CallOutcomeRoom {
  roomId: string;
  getLiveTimeline: () => {
    getEvents: () => ReadonlyArray<CallOutcomeTimelineEvent>;
  };
}

/** Maximum age (relative to call session start) for matching a related ring notification. */
export const MAX_RELATED_NOTIFICATION_AGE_MS = 10 * 60 * 1000;

/** Encrypted Direct-call disposition folded onto `m.rtc.notification`. */
export const CALL_OUTCOME_EVENT_TYPE = "org.letro.call.outcome";

export type CallOutcomeKind =
  | "answered"
  | "missed"
  | "unavailable"
  | "cancelled";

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
  /** True only for Direct / 1:1 ringing calls; group calls never emit outcomes. */
  isDirectCall: boolean;
  leaveReason: CallLeaveReason;
  /** Event id of a ringing `m.rtc.notification` this client sent (caller). */
  sentNotificationEventId: string | null;
  /** Event id of a related ringing notification found in the room (callee). */
  relatedNotificationEventId: string | null;
  /** True once another user (excluding own other devices) was observed in the RTC session. */
  wasAnswered: boolean;
  /** True once a remote peer device confirmed ringing for the outgoing invitation. */
  didRing?: boolean;
  answeredAtMs: number | null;
  endedAtMs: number;
}

/**
 * Choose whether to emit `org.letro.call.outcome` and which fields to send.
 *
 * Only Direct / 1:1 ringing calls emit outcomes. Declines stay on
 * `m.rtc.decline`. Caller emits cancelled/missed/unavailable; answered is emitted by the
 * last leaver or caller, and the callee may emit answered too.
 */
export function decideCallOutcome(
  input: DecideCallOutcomeInput,
): CallOutcomeDecision | null {
  if (!input.isDirectCall) return null;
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

  // cancelled / missed / unavailable are caller-only
  if (!isCaller) return null;

  if (input.leaveReason === "timeout") {
    return {
      notificationEventId,
      outcome: input.didRing ? "missed" : "unavailable",
    };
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

// Only the legacy fallback compares local join time to server timestamps.
const MAX_CLOCK_SKEW_MS = 5_000;

const RTC_NOTIFICATION_EVENT_TYPES: ReadonlySet<string> = new Set([
  EventType.RTCNotification,
  "m.rtc.notification",
  "org.matrix.msc4310.rtc.notification",
]);

/**
 * Only unambiguous ringing `m.rtc.notification` in the live timeline not sent
 * by us, bounded by the notification's `lifetime` and a maximum recency window
 * relative to `referenceTimeMs` (when the call session started).
 */
export function findIncomingInvitation(
  room: Pick<CallOutcomeRoom, "getLiveTimeline">,
  localUserId: string,
  referenceTimeMs: number,
  memberships: readonly { userId: string; eventId: string }[] = [],
): { eventId: string; sender: string } | null {
  const events = room.getLiveTimeline().getEvents();
  let candidate: { eventId: string; sender: string } | null = null;
  for (const event of events) {
    if (!RTC_NOTIFICATION_EVENT_TYPES.has(event.getType())) continue;
    const sender = event.getSender();
    if (!sender || sender === localUserId) continue;

    const content = event.getContent();
    if (content?.notification_type !== "ring") continue;

    const eventTs = event.getTs();
    if (
      !Number.isFinite(eventTs) ||
      eventTs <= 0 ||
      eventTs > referenceTimeMs + MAX_CLOCK_SKEW_MS
    )
      continue;
    if (referenceTimeMs - eventTs > MAX_RELATED_NOTIFICATION_AGE_MS) continue;

    const lifetime = content.lifetime;
    if (lifetime !== undefined) {
      if (
        typeof lifetime !== "number" ||
        !Number.isFinite(lifetime) ||
        lifetime <= 0
      )
        continue;
      const effectiveLifetime = Math.min(
        lifetime,
        MAX_RELATED_NOTIFICATION_AGE_MS,
      );
      if (eventTs + effectiveLifetime <= referenceTimeMs) continue;
    }

    const eventId = event.getId();
    if (!eventId) continue;
    const parent = content["m.relates_to"];
    if (
      parent !== undefined &&
      !(
        parent &&
        typeof parent === "object" &&
        "event_id" in parent &&
        memberships.some(
          (member) =>
            member.userId === sender && member.eventId === parent.event_id,
        )
      )
    )
      continue;
    if (candidate !== null && candidate.eventId !== eventId) return null;
    candidate = { eventId, sender };
  }
  return candidate;
}

export async function sendCallOutcomeEvent(
  client: Pick<MatrixClient, "sendEvent">,
  roomId: string,
  decision: CallOutcomeDecision,
): Promise<string | undefined> {
  const content = buildCallOutcomeContent(decision);
  const result = await client
    // @ts-expect-error - org.letro.call.outcome is not part of TimelineEvents but custom events are allowed.
    .sendEvent(roomId, CALL_OUTCOME_EVENT_TYPE, content);
  return result.event_id;
}
