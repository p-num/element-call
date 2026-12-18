/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventType, RelationType } from "matrix-js-sdk";
import { describe, expect, it, vi } from "vitest";

import {
  buildCallOutcomeContent,
  CALL_OUTCOME_EVENT_TYPE,
  type CallOutcomeTimelineEvent,
  decideCallOutcome,
  findIncomingInvitation,
  MAX_RELATED_NOTIFICATION_AGE_MS,
  sendCallOutcomeEvent,
} from "./CallOutcome";

function timelineEvent({
  type = EventType.RTCNotification,
  sender = "@alice:example.org",
  id = "$notify",
  ts = 1_700_000_000_000,
  content = { notification_type: "ring", lifetime: 90_000 } as Record<
    string,
    unknown
  >,
}: {
  type?: string;
  sender?: string | undefined;
  id?: string | undefined;
  ts?: number;
  content?: Record<string, unknown>;
} = {}): CallOutcomeTimelineEvent {
  return {
    getType: () => type,
    getSender: () => sender,
    getId: () => id,
    getTs: () => ts,
    getContent: () => content,
  };
}

describe("decideCallOutcome", () => {
  const base = {
    isDirectCall: true,
    sentNotificationEventId: "$notify" as string | null,
    relatedNotificationEventId: null as string | null,
    wasAnswered: false,
    answeredAtMs: null as number | null,
    endedAtMs: 1_700_000_120_000,
  };

  it("never emits in non-direct (group) calls", () => {
    expect(
      decideCallOutcome({
        ...base,
        isDirectCall: false,
        leaveReason: "timeout",
      }),
    ).toBeNull();
    expect(
      decideCallOutcome({
        ...base,
        isDirectCall: false,
        leaveReason: "user",
        wasAnswered: true,
        answeredAtMs: 1_700_000_000_000,
      }),
    ).toBeNull();
    expect(
      decideCallOutcome({
        ...base,
        isDirectCall: false,
        leaveReason: "allOthersLeft",
        sentNotificationEventId: null,
        relatedNotificationEventId: "$their-notify",
        wasAnswered: true,
        answeredAtMs: 1_700_000_000_000,
      }),
    ).toBeNull();
  });

  it("skips declines so m.rtc.decline stays authoritative", () => {
    expect(decideCallOutcome({ ...base, leaveReason: "decline" })).toBeNull();
  });

  it("skips errors", () => {
    expect(decideCallOutcome({ ...base, leaveReason: "error" })).toBeNull();
  });

  it("emits missed when the caller times out after ringing reached a peer", () => {
    expect(
      decideCallOutcome({ ...base, leaveReason: "timeout", didRing: true }),
    ).toEqual({
      notificationEventId: "$notify",
      outcome: "missed",
    });
  });

  it("emits unavailable when the caller times out before ringing reached a peer", () => {
    expect(
      decideCallOutcome({ ...base, leaveReason: "timeout", didRing: false }),
    ).toEqual({
      notificationEventId: "$notify",
      outcome: "unavailable",
    });
    expect(decideCallOutcome({ ...base, leaveReason: "timeout" })).toEqual({
      notificationEventId: "$notify",
      outcome: "unavailable",
    });
  });

  it("emits cancelled when the caller hangs up unanswered", () => {
    expect(decideCallOutcome({ ...base, leaveReason: "user" })).toEqual({
      notificationEventId: "$notify",
      outcome: "cancelled",
    });
  });

  it("emits answered with timestamps after a remote join", () => {
    expect(
      decideCallOutcome({
        ...base,
        leaveReason: "user",
        wasAnswered: true,
        answeredAtMs: 1_700_000_000_000,
      }),
    ).toEqual({
      notificationEventId: "$notify",
      outcome: "answered",
      answeredAtMs: 1_700_000_000_000,
      endedAtMs: 1_700_000_120_000,
    });
  });

  it("lets the callee emit answered via a related notification", () => {
    expect(
      decideCallOutcome({
        ...base,
        leaveReason: "allOthersLeft",
        sentNotificationEventId: null,
        relatedNotificationEventId: "$their-notify",
        wasAnswered: true,
        answeredAtMs: 1_700_000_000_000,
      }),
    ).toEqual({
      notificationEventId: "$their-notify",
      outcome: "answered",
      answeredAtMs: 1_700_000_000_000,
      endedAtMs: 1_700_000_120_000,
    });
  });

  it("does not let the callee invent missed or cancelled", () => {
    expect(
      decideCallOutcome({
        ...base,
        leaveReason: "user",
        sentNotificationEventId: null,
        relatedNotificationEventId: "$their-notify",
        wasAnswered: false,
      }),
    ).toBeNull();
  });

  it("emits nothing without a notification to reference", () => {
    expect(
      decideCallOutcome({
        ...base,
        leaveReason: "timeout",
        sentNotificationEventId: null,
        relatedNotificationEventId: null,
      }),
    ).toBeNull();
  });

  it("prefers the locally sent notification id", () => {
    expect(
      decideCallOutcome({
        ...base,
        leaveReason: "user",
        wasAnswered: true,
        relatedNotificationEventId: "$other",
      })?.notificationEventId,
    ).toBe("$notify");
  });
});

describe("buildCallOutcomeContent", () => {
  it("serializes reference, outcome and optional timestamps", () => {
    expect(
      buildCallOutcomeContent({
        notificationEventId: "$notify:example.org",
        outcome: "answered",
        answeredAtMs: 1_700_000_000_000,
        endedAtMs: 1_700_000_120_000,
      }),
    ).toEqual({
      "m.relates_to": {
        rel_type: RelationType.Reference,
        event_id: "$notify:example.org",
      },
      outcome: "answered",
      answered_at: 1_700_000_000_000,
      ended_at: 1_700_000_120_000,
    });
  });

  it("omits timestamps for missed", () => {
    expect(
      buildCallOutcomeContent({
        notificationEventId: "$notify",
        outcome: "missed",
      }),
    ).toEqual({
      "m.relates_to": {
        rel_type: RelationType.Reference,
        event_id: "$notify",
      },
      outcome: "missed",
    });
  });
});

describe("findIncomingInvitation", () => {
  const now = 1_700_000_100_000;

  it("uses the caller's current membership to distinguish two live rings", () => {
    const events = ["$previous", "$current"].map((parent) =>
      timelineEvent({
        id: `$ring-${parent}`,
        ts: now - 500,
        content: {
          notification_type: "ring",
          lifetime: 90_000,
          "m.relates_to": { rel_type: "m.reference", event_id: parent },
        },
      }),
    );
    const room = { getLiveTimeline: () => ({ getEvents: () => events }) };
    const caller = { userId: "@alice:example.org", eventId: "$current" };
    expect(
      findIncomingInvitation(room, "@me:example.org", now, [caller]),
    ).toEqual({ eventId: "$ring-$current", sender: caller.userId });
    events.pop();
    expect(
      findIncomingInvitation(room, "@me:example.org", now, [caller]),
    ).toBeNull();
  });

  it("allows a modest server clock lead in a legacy widget", () => {
    const event = timelineEvent({ id: "$fast", ts: now + 500 });
    const room = { getLiveTimeline: () => ({ getEvents: () => [event] }) };
    expect(findIncomingInvitation(room, "@me:example.org", now)?.eventId).toBe(
      "$fast",
    );
  });

  it("does not guess between overlapping incoming rings", () => {
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [
          timelineEvent({ id: "$first", ts: now - 10_000 }),
          timelineEvent({ id: "$second", ts: now - 1_000 }),
        ],
      }),
    };

    expect(findIncomingInvitation(room, "@me:example.org", now)).toBeNull();
  });

  it("returns the single ring active when the session started", () => {
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [
          timelineEvent({ id: "$old", ts: now - 90_000 }),
          timelineEvent({
            type: EventType.RTCDecline,
            sender: "@bob:example.org",
            id: "$decline",
            ts: now - 25_000,
          }),
          timelineEvent({ id: "$latest", ts: now - 10_000 }),
          timelineEvent({ id: "$future", ts: now + 5_001 }),
          timelineEvent({
            sender: "@me:example.org",
            id: "$mine",
            ts: now - 5_000,
          }),
          timelineEvent({
            id: "$group-notify",
            ts: now - 2_000,
            content: { notification_type: "notification", lifetime: 90_000 },
          }),
        ],
      }),
    };

    expect(findIncomingInvitation(room, "@me:example.org", now)).toEqual({
      eventId: "$latest",
      sender: "@alice:example.org",
    });
  });

  it.each([
    EventType.RTCNotification,
    "m.rtc.notification",
    "org.matrix.msc4310.rtc.notification",
  ])("accepts %s ring notifications", (eventType) => {
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [
          timelineEvent({
            type: eventType,
            id: `$notify-${eventType}`,
            ts: now - 5_000,
          }),
        ],
      }),
    };

    expect(findIncomingInvitation(room, "@me:example.org", now)).toEqual({
      eventId: `$notify-${eventType}`,
      sender: "@alice:example.org",
    });
  });

  it("ignores non-ring notifications", () => {
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [
          timelineEvent({
            id: "$group-notify",
            ts: now - 5_000,
            content: { notification_type: "notification", lifetime: 90_000 },
          }),
          timelineEvent({
            id: "$missing-type",
            ts: now - 3_000,
            content: { lifetime: 90_000 },
          }),
        ],
      }),
    };

    expect(findIncomingInvitation(room, "@me:example.org", now)).toBeNull();
  });

  it("rejects notifications whose lifetime expired before the session started", () => {
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [
          timelineEvent({
            id: "$expired",
            ts: now - 61_000,
            content: { notification_type: "ring", lifetime: 60_000 },
          }),
        ],
      }),
    };

    expect(findIncomingInvitation(room, "@me:example.org", now)).toBeNull();
  });

  it("caps excessive lifetime and rejects notifications older than the max recency window", () => {
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [
          timelineEvent({
            id: "$ancient-huge-lifetime",
            ts: now - MAX_RELATED_NOTIFICATION_AGE_MS - 1_000,
            content: {
              notification_type: "ring",
              lifetime: 24 * 60 * 60 * 1000,
            },
          }),
          timelineEvent({
            id: "$ancient-no-lifetime",
            ts: now - MAX_RELATED_NOTIFICATION_AGE_MS - 1_000,
            content: { notification_type: "ring" },
          }),
        ],
      }),
    };

    expect(findIncomingInvitation(room, "@me:example.org", now)).toBeNull();
  });

  it("rejects notifications with zero/negative lifetime or missing timestamp", () => {
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [
          timelineEvent({
            id: "$zero-lifetime",
            ts: now - 5_000,
            content: { notification_type: "ring", lifetime: 0 },
          }),
          timelineEvent({
            id: "$no-ts",
            ts: 0,
            content: { notification_type: "ring", lifetime: 90_000 },
          }),
        ],
      }),
    };

    expect(findIncomingInvitation(room, "@me:example.org", now)).toBeNull();
  });

  it("returns null when none are present", () => {
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [],
      }),
    };
    expect(findIncomingInvitation(room, "@me:example.org", now)).toBeNull();
  });
});

describe("sendCallOutcomeEvent", () => {
  it("sends the Letro event type and content", async () => {
    const sendEvent = vi.fn().mockResolvedValue({ event_id: "$outcome" });
    const eventId = await sendCallOutcomeEvent(
      { sendEvent },
      "!room:example.org",
      {
        notificationEventId: "$notify",
        outcome: "cancelled",
      },
    );
    expect(eventId).toBe("$outcome");
    expect(sendEvent).toHaveBeenCalledWith(
      "!room:example.org",
      CALL_OUTCOME_EVENT_TYPE,
      {
        "m.relates_to": {
          rel_type: RelationType.Reference,
          event_id: "$notify",
        },
        outcome: "cancelled",
      },
    );
  });
});
