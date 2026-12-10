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
  decideCallOutcome,
  findRelatedRtcNotificationEventId,
  sendCallOutcomeEvent,
} from "./CallOutcome";

describe("decideCallOutcome", () => {
  const base = {
    sentNotificationEventId: "$notify" as string | null,
    relatedNotificationEventId: null as string | null,
    wasAnswered: false,
    answeredAtMs: null as number | null,
    endedAtMs: 1_700_000_120_000,
  };

  it("skips declines so m.rtc.decline stays authoritative", () => {
    expect(decideCallOutcome({ ...base, leaveReason: "decline" })).toBeNull();
  });

  it("skips errors", () => {
    expect(decideCallOutcome({ ...base, leaveReason: "error" })).toBeNull();
  });

  it("emits missed when the caller times out unanswered", () => {
    expect(decideCallOutcome({ ...base, leaveReason: "timeout" })).toEqual({
      notificationEventId: "$notify",
      outcome: "missed",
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

describe("findRelatedRtcNotificationEventId", () => {
  it("returns the latest notification from another user", () => {
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [
          {
            getType: () => EventType.RTCNotification,
            getSender: () => "@alice:example.org",
            getId: () => "$old",
          },
          {
            getType: () => EventType.RTCDecline,
            getSender: () => "@bob:example.org",
            getId: () => "$decline",
          },
          {
            getType: () => EventType.RTCNotification,
            getSender: () => "@alice:example.org",
            getId: () => "$latest",
          },
          {
            getType: () => EventType.RTCNotification,
            getSender: () => "@me:example.org",
            getId: () => "$mine",
          },
        ],
      }),
    };

    expect(findRelatedRtcNotificationEventId(room, "@me:example.org")).toBe(
      "$latest",
    );
  });

  it("returns null when none are present", () => {
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [],
      }),
    };
    expect(
      findRelatedRtcNotificationEventId(room, "@me:example.org"),
    ).toBeNull();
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
