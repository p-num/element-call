/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventType } from "matrix-js-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BehaviorSubject, firstValueFrom, map, Subject, toArray } from "rxjs";

import { testScope } from "../../utils/test";
import { observeCallOutcome } from "./observeCallOutcome";
import {
  CALL_OUTCOME_EVENT_TYPE,
  type CallOutcomeTimelineEvent,
} from "./CallOutcome";
import { type CallNotificationWrapper } from "./CallNotificationLifecycle";

function mockNotification(
  eventId: string,
  notificationType: "ring" | "notification" = "ring",
  lifetime = 30_000,
): CallNotificationWrapper {
  return {
    event_id: eventId,
    lifetime,
    notification_type: notificationType,
  } as unknown as CallNotificationWrapper;
}

function mockTimelineNotification({
  id = "$notify",
  sender = "@alice:example.org",
  ts = Date.now() - 5_000,
  notificationType = "ring" as "ring" | "notification",
  lifetime = 90_000,
} = {}): CallOutcomeTimelineEvent {
  return {
    getType: () => EventType.RTCNotification,
    getSender: () => sender,
    getId: () => id,
    getTs: () => ts,
    getContent: () => ({
      notification_type: notificationType,
      lifetime,
    }),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("observeCallOutcome", () => {
  it("uses the selected invitation despite missing sync, a rotated membership and a redial", () => {
    const scope = testScope();
    const leave$ = new Subject<"user">();
    const sendEvent = vi.fn().mockResolvedValue({ event_id: "$outcome" });
    const events: CallOutcomeTimelineEvent[] = [];
    observeCallOutcome({
      scope,
      client: { sendEvent },
      room: {
        roomId: "!r:example.org",
        getLiveTimeline: () => ({ getEvents: () => events }),
      },
      invitationEventId: "$selected",
      membershipsAtJoin: [{ eventId: "$updated", userId: "@peer:example.org" }],
      leave$,
      sentCallNotification$: new BehaviorSubject(null),
      remoteMembers$: new BehaviorSubject([{ userId: "@peer:example.org" }]),
      localUserId: "@me:example.org",
      callKind: "incoming",
    }).subscribe();
    events.push(mockTimelineNotification({ id: "$redial" }));
    leave$.next("user");
    expect(sendEvent).toHaveBeenCalledWith(
      "!r:example.org",
      CALL_OUTCOME_EVENT_TYPE,
      expect.objectContaining({
        outcome: "answered",
        "m.relates_to": expect.objectContaining({ event_id: "$selected" }),
      }),
    );
    scope.end();
  });

  it("leaves once while the history send is still pending", () => {
    const scope = testScope();
    const leave$ = new Subject<"user" | "timeout">();
    const sendEvent = vi.fn(async () => new Promise<never>(() => {}));
    const onLeft = vi.fn();
    const sentCallNotification$ = new BehaviorSubject(
      mockNotification("$first"),
    );
    const reasons = observeCallOutcome({
      scope,
      client: { sendEvent },
      room: {
        roomId: "!dm:example.org",
        getLiveTimeline: () => ({ getEvents: () => [] }),
      },
      leave$,
      sentCallNotification$,
      remoteMembers$: new BehaviorSubject([{ userId: "@alice:example.org" }]),
      localUserId: "@me:example.org",
      callKind: "outgoing",
    });
    reasons.subscribe(onLeft);
    reasons.subscribe();
    sentCallNotification$.next(mockNotification("$redial"));
    leave$.next("user");
    leave$.next("timeout");
    const late = vi.fn();
    reasons.subscribe(late);
    expect(late).toHaveBeenCalledExactlyOnceWith(onLeft.mock.calls[0][0]);

    expect(onLeft.mock.calls).toEqual([
      [{ reason: "user", history: expect.any(Promise) }],
    ]);
    expect(sendEvent).toHaveBeenCalledExactlyOnceWith(
      "!dm:example.org",
      CALL_OUTCOME_EVENT_TYPE,
      expect.objectContaining({
        "m.relates_to": expect.objectContaining({ event_id: "$first" }),
      }),
    );
    scope.end();
  });

  it.each([
    { original: true, peer: "@alice:example.org", sends: true },
    { original: true, peer: "@bob:example.org", sends: false },
    { original: false, peer: "@alice:example.org", sends: false },
  ])(
    "keeps a redial separate from an incoming answer ($original, $peer)",
    ({ original, peer, sends }) => {
      const scope = testScope();
      const events = original
        ? [mockTimelineNotification({ id: "$original" })]
        : [];
      const leave$ = new Subject<"allOthersLeft">();
      const sendEvent = vi.fn().mockResolvedValue({ event_id: "$result" });
      observeCallOutcome({
        scope,
        client: { sendEvent },
        room: {
          roomId: "!dm:example.org",
          getLiveTimeline: () => ({ getEvents: () => events }),
        },
        leave$,
        sentCallNotification$: new BehaviorSubject(null),
        remoteMembers$: new BehaviorSubject([{ userId: peer }]),
        localUserId: "@me:example.org",
        callKind: "incoming",
      }).subscribe();

      events.push(mockTimelineNotification({ id: "$redial" }));
      leave$.next("allOthersLeft");

      if (!sends) {
        expect(sendEvent).not.toHaveBeenCalled();
      } else
        expect(sendEvent).toHaveBeenCalledWith(
          "!dm:example.org",
          CALL_OUTCOME_EVENT_TYPE,
          expect.objectContaining({
            outcome: "answered",
            "m.relates_to": expect.objectContaining({ event_id: "$original" }),
          }),
        );
      scope.end();
    },
  );

  it("emits cancelled for an unanswered caller hangup before leave propagates", async () => {
    const scope = testScope();
    const leave$ = new Subject<
      "user" | "timeout" | "decline" | "allOthersLeft"
    >();
    const sentCallNotification$ =
      new BehaviorSubject<CallNotificationWrapper | null>(
        mockNotification("$notify"),
      );
    const remoteMembers$ = new BehaviorSubject<Array<{ userId: string }>>([]);
    const sendEvent = vi.fn().mockResolvedValue({ event_id: "$outcome" });

    const reasonsPromise = firstValueFrom(
      observeCallOutcome({
        scope,
        client: { sendEvent },
        room: {
          roomId: "!room:example.org",
          getLiveTimeline: () => ({ getEvents: () => [] }),
        },
        leave$,
        sentCallNotification$,
        remoteMembers$,
        localUserId: "@me:example.org",
        callKind: "outgoing",
      }).pipe(
        map(({ reason }) => reason),
        toArray(),
      ),
    );

    leave$.next("user");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["user"]);
    expect(sendEvent).toHaveBeenCalledWith(
      "!room:example.org",
      CALL_OUTCOME_EVENT_TYPE,
      expect.objectContaining({ outcome: "cancelled" }),
    );
    scope.end();
  });

  it("emits answered when another user was present", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2023-11-14T22:13:20.000Z"));

    const scope = testScope();
    const leave$ = new Subject<"user">();
    const sentCallNotification$ =
      new BehaviorSubject<CallNotificationWrapper | null>(
        mockNotification("$notify"),
      );
    const remoteMembers$ = new BehaviorSubject<Array<{ userId: string }>>([]);
    const sendEvent = vi.fn().mockResolvedValue({ event_id: "$outcome" });

    const reasons$ = observeCallOutcome({
      scope,
      client: { sendEvent },
      room: {
        roomId: "!room:example.org",
        getLiveTimeline: () => ({ getEvents: () => [] }),
      },
      leave$,
      sentCallNotification$,
      remoteMembers$,
      localUserId: "@me:example.org",
      callKind: "outgoing",
    });

    const reasonsPromise = firstValueFrom(
      reasons$.pipe(
        map(({ reason }) => reason),
        toArray(),
      ),
    );

    remoteMembers$.next([{ userId: "@alice:example.org" }]);
    vi.setSystemTime(new Date("2023-11-14T22:13:21.200Z"));
    leave$.next("user");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["user"]);
    expect(sendEvent).toHaveBeenCalledWith(
      "!room:example.org",
      CALL_OUTCOME_EVENT_TYPE,
      {
        "m.relates_to": {
          rel_type: "m.reference",
          event_id: "$notify",
        },
        outcome: "answered",
        answered_at: Date.parse("2023-11-14T22:13:20.000Z"),
        ended_at: Date.parse("2023-11-14T22:13:21.200Z"),
      },
    );
    scope.end();
  });

  it("does not emit in group (non-direct) calls", async () => {
    const scope = testScope();
    const leave$ = new Subject<"user">();
    const sendEvent = vi.fn();

    const reasonsPromise = firstValueFrom(
      observeCallOutcome({
        scope,
        client: { sendEvent },
        room: {
          roomId: "!group:example.org",
          getLiveTimeline: () => ({
            getEvents: () => [mockTimelineNotification({ id: "$ring" })],
          }),
        },
        leave$,
        sentCallNotification$:
          new BehaviorSubject<CallNotificationWrapper | null>(
            mockNotification("$notify", "ring"),
          ),
        remoteMembers$: new BehaviorSubject([{ userId: "@alice:example.org" }]),
        localUserId: "@me:example.org",
        callKind: "group",
      }).pipe(
        map(({ reason }) => reason),
        toArray(),
      ),
    );

    leave$.next("user");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["user"]);
    expect(sendEvent).not.toHaveBeenCalled();
    scope.end();
  });

  it("ignores non-ring sent notifications even in direct calls", async () => {
    const scope = testScope();
    const leave$ = new Subject<"user">();
    const sendEvent = vi.fn();

    const reasonsPromise = firstValueFrom(
      observeCallOutcome({
        scope,
        client: { sendEvent },
        room: {
          roomId: "!dm:example.org",
          getLiveTimeline: () => ({ getEvents: () => [] }),
        },
        leave$,
        sentCallNotification$:
          new BehaviorSubject<CallNotificationWrapper | null>(
            mockNotification("$group-notify", "notification"),
          ),
        remoteMembers$: new BehaviorSubject<Array<{ userId: string }>>([]),
        localUserId: "@me:example.org",
        callKind: "outgoing",
      }).pipe(
        map(({ reason }) => reason),
        toArray(),
      ),
    );

    leave$.next("user");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["user"]);
    expect(sendEvent).not.toHaveBeenCalled();
    scope.end();
  });

  it("filters own user's other devices so a second own device never marks the call answered", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2023-11-14T22:13:20.000Z"));

    const scope = testScope();
    const leave$ = new Subject<"user">();
    const sentCallNotification$ =
      new BehaviorSubject<CallNotificationWrapper | null>(
        mockNotification("$notify"),
      );
    const remoteMembers$ = new BehaviorSubject<Array<{ userId: string }>>([
      { userId: "@me:example.org" },
    ]);
    const sendEvent = vi.fn().mockResolvedValue({ event_id: "$outcome" });

    const reasonsPromise = firstValueFrom(
      observeCallOutcome({
        scope,
        client: { sendEvent },
        room: {
          roomId: "!dm:example.org",
          getLiveTimeline: () => ({ getEvents: () => [] }),
        },
        leave$,
        sentCallNotification$,
        remoteMembers$,
        localUserId: "@me:example.org",
        callKind: "outgoing",
      }).pipe(
        map(({ reason }) => reason),
        toArray(),
      ),
    );

    vi.setSystemTime(new Date("2023-11-14T22:13:25.000Z"));
    leave$.next("user");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["user"]);
    expect(sendEvent).toHaveBeenCalledWith(
      "!dm:example.org",
      CALL_OUTCOME_EVENT_TYPE,
      {
        "m.relates_to": {
          rel_type: "m.reference",
          event_id: "$notify",
        },
        outcome: "cancelled",
      },
    );
    scope.end();
  });

  it("records answered_at only when another user joins, not when own second device joins", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2023-11-14T22:13:20.000Z"));

    const scope = testScope();
    const leave$ = new Subject<"user">();
    const remoteMembers$ = new BehaviorSubject<Array<{ userId: string }>>([
      { userId: "@me:example.org" },
    ]);
    const sendEvent = vi.fn().mockResolvedValue({ event_id: "$outcome" });

    const reasonsPromise = firstValueFrom(
      observeCallOutcome({
        scope,
        client: { sendEvent },
        room: {
          roomId: "!dm:example.org",
          getLiveTimeline: () => ({ getEvents: () => [] }),
        },
        leave$,
        sentCallNotification$:
          new BehaviorSubject<CallNotificationWrapper | null>(
            mockNotification("$notify"),
          ),
        remoteMembers$,
        localUserId: "@me:example.org",
        callKind: "outgoing",
      }).pipe(
        map(({ reason }) => reason),
        toArray(),
      ),
    );

    vi.setSystemTime(new Date("2023-11-14T22:13:30.000Z"));
    remoteMembers$.next([
      { userId: "@me:example.org" },
      { userId: "@alice:example.org" },
    ]);

    vi.setSystemTime(new Date("2023-11-14T22:14:00.000Z"));
    leave$.next("user");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["user"]);
    expect(sendEvent).toHaveBeenCalledWith(
      "!dm:example.org",
      CALL_OUTCOME_EVENT_TYPE,
      {
        "m.relates_to": {
          rel_type: "m.reference",
          event_id: "$notify",
        },
        outcome: "answered",
        answered_at: Date.parse("2023-11-14T22:13:30.000Z"),
        ended_at: Date.parse("2023-11-14T22:14:00.000Z"),
      },
    );
    scope.end();
  });

  it("does not tag an unrelated stale notification as answered for a callee", async () => {
    vi.useFakeTimers();
    const sessionStart = Date.parse("2023-11-14T22:30:00.000Z");
    vi.setSystemTime(sessionStart);

    const scope = testScope();
    const leave$ = new Subject<"allOthersLeft">();
    const sendEvent = vi.fn();

    const reasonsPromise = firstValueFrom(
      observeCallOutcome({
        scope,
        client: { sendEvent },
        room: {
          roomId: "!dm:example.org",
          getLiveTimeline: () => ({
            getEvents: () => [
              mockTimelineNotification({
                id: "$stale",
                ts: sessionStart - 15 * 60 * 1000,
                lifetime: 90_000,
              }),
            ],
          }),
        },
        leave$,
        sentCallNotification$:
          new BehaviorSubject<CallNotificationWrapper | null>(null),
        remoteMembers$: new BehaviorSubject([{ userId: "@alice:example.org" }]),
        localUserId: "@me:example.org",
        callKind: "incoming",
      }).pipe(
        map(({ reason }) => reason),
        toArray(),
      ),
    );

    vi.setSystemTime(sessionStart + 5_000);
    leave$.next("allOthersLeft");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["allOthersLeft"]);
    expect(sendEvent).not.toHaveBeenCalled();
    scope.end();
  });

  it("still tags an active ring notification as answered after a long call", async () => {
    vi.useFakeTimers();
    const sessionStart = Date.parse("2023-11-14T22:00:00.000Z");
    vi.setSystemTime(sessionStart);

    const scope = testScope();
    const leave$ = new Subject<"allOthersLeft">();
    const sendEvent = vi.fn().mockResolvedValue({ event_id: "$outcome" });

    const reasonsPromise = firstValueFrom(
      observeCallOutcome({
        scope,
        client: { sendEvent },
        room: {
          roomId: "!dm:example.org",
          getLiveTimeline: () => ({
            getEvents: () => [
              mockTimelineNotification({
                id: "$active-ring",
                ts: sessionStart - 10_000,
                lifetime: 90_000,
              }),
            ],
          }),
        },
        leave$,
        sentCallNotification$:
          new BehaviorSubject<CallNotificationWrapper | null>(null),
        remoteMembers$: new BehaviorSubject([{ userId: "@alice:example.org" }]),
        localUserId: "@me:example.org",
        callKind: "incoming",
      }).pipe(
        map(({ reason }) => reason),
        toArray(),
      ),
    );

    // 45 minutes later (well past the 90s ring lifetime)
    const endedAt = sessionStart + 45 * 60 * 1000;
    vi.setSystemTime(endedAt);
    leave$.next("allOthersLeft");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["allOthersLeft"]);
    expect(sendEvent).toHaveBeenCalledWith(
      "!dm:example.org",
      CALL_OUTCOME_EVENT_TYPE,
      {
        "m.relates_to": {
          rel_type: "m.reference",
          event_id: "$active-ring",
        },
        outcome: "answered",
        answered_at: sessionStart,
        ended_at: endedAt,
      },
    );
    scope.end();
  });

  it("does not emit on decline", async () => {
    const scope = testScope();
    const leave$ = new Subject<"decline">();
    const sendEvent = vi.fn();

    const reasonsPromise = firstValueFrom(
      observeCallOutcome({
        scope,
        client: { sendEvent },
        room: {
          roomId: "!room:example.org",
          getLiveTimeline: () => ({
            getEvents: () => [mockTimelineNotification({ id: "$notify" })],
          }),
        },
        leave$,
        sentCallNotification$:
          new BehaviorSubject<CallNotificationWrapper | null>(
            mockNotification("$notify"),
          ),
        remoteMembers$: new BehaviorSubject<Array<{ userId: string }>>([]),
        localUserId: "@me:example.org",
        callKind: "outgoing",
      }).pipe(
        map(({ reason }) => reason),
        toArray(),
      ),
    );

    leave$.next("decline");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["decline"]);
    expect(sendEvent).not.toHaveBeenCalled();
    scope.end();
  });

  it("emits missed on timeout when a peer device confirmed ringing", async () => {
    const scope = testScope();
    const leave$ = new Subject<"timeout">();
    const remoteAlertEventIds$ = new BehaviorSubject<ReadonlySet<string>>(
      new Set(),
    );
    const sendEvent = vi.fn().mockResolvedValue({ event_id: "$outcome" });

    const reasonsPromise = firstValueFrom(
      observeCallOutcome({
        scope,
        client: { sendEvent },
        room: {
          roomId: "!room:example.org",
          getLiveTimeline: () => ({ getEvents: () => [] }),
        },
        leave$,
        sentCallNotification$:
          new BehaviorSubject<CallNotificationWrapper | null>(
            mockNotification("$notify"),
          ),
        remoteMembers$: new BehaviorSubject<Array<{ userId: string }>>([]),
        remoteAlertEventIds$,
        localUserId: "@me:example.org",
        callKind: "outgoing",
      }).pipe(
        map(({ reason }) => reason),
        toArray(),
      ),
    );

    remoteAlertEventIds$.next(new Set(["$notify"]));
    remoteAlertEventIds$.next(new Set(["$unrelated"]));
    leave$.next("timeout");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["timeout"]);
    expect(sendEvent).toHaveBeenCalledWith(
      "!room:example.org",
      CALL_OUTCOME_EVENT_TYPE,
      {
        "m.relates_to": {
          rel_type: "m.reference",
          event_id: "$notify",
        },
        outcome: "missed",
      },
    );
    scope.end();
  });

  it("emits unavailable on timeout when no peer device confirmed ringing", async () => {
    const scope = testScope();
    const leave$ = new Subject<"timeout">();
    const remoteAlertEventIds$ = new BehaviorSubject<ReadonlySet<string>>(
      new Set(["$other"]),
    );
    const sendEvent = vi.fn().mockResolvedValue({ event_id: "$outcome" });

    const reasonsPromise = firstValueFrom(
      observeCallOutcome({
        scope,
        client: { sendEvent },
        room: {
          roomId: "!room:example.org",
          getLiveTimeline: () => ({ getEvents: () => [] }),
        },
        leave$,
        sentCallNotification$:
          new BehaviorSubject<CallNotificationWrapper | null>(
            mockNotification("$notify"),
          ),
        remoteMembers$: new BehaviorSubject<Array<{ userId: string }>>([]),
        remoteAlertEventIds$,
        localUserId: "@me:example.org",
        callKind: "outgoing",
      }).pipe(
        map(({ reason }) => reason),
        toArray(),
      ),
    );

    leave$.next("timeout");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["timeout"]);
    expect(sendEvent).toHaveBeenCalledWith(
      "!room:example.org",
      CALL_OUTCOME_EVENT_TYPE,
      {
        "m.relates_to": {
          rel_type: "m.reference",
          event_id: "$notify",
        },
        outcome: "unavailable",
      },
    );
    scope.end();
  });

  it("continues leave when send fails", async () => {
    const scope = testScope();
    const leave$ = new Subject<"timeout">();
    const sendEvent = vi.fn().mockRejectedValue(new Error("offline"));

    const reasonsPromise = firstValueFrom(
      observeCallOutcome({
        scope,
        client: { sendEvent },
        room: {
          roomId: "!room:example.org",
          getLiveTimeline: () => ({ getEvents: () => [] }),
        },
        leave$,
        sentCallNotification$:
          new BehaviorSubject<CallNotificationWrapper | null>(
            mockNotification("$notify"),
          ),
        remoteMembers$: new BehaviorSubject<Array<{ userId: string }>>([]),
        localUserId: "@me:example.org",
        callKind: "outgoing",
      }).pipe(
        map(({ reason }) => reason),
        toArray(),
      ),
    );

    leave$.next("timeout");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["timeout"]);
    scope.end();
  });
});
