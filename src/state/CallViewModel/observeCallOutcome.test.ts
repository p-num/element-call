/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventType } from "matrix-js-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BehaviorSubject, firstValueFrom, Subject, toArray } from "rxjs";

import { testScope } from "../../utils/test";
import { observeCallOutcome } from "./observeCallOutcome";
import { CALL_OUTCOME_EVENT_TYPE } from "./CallOutcome";
import { type CallNotificationWrapper } from "./CallNotificationLifecycle";

function mockNotification(eventId: string): CallNotificationWrapper {
  return {
    event_id: eventId,
    lifetime: 30_000,
    notification_type: "ring",
  } as unknown as CallNotificationWrapper;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("observeCallOutcome", () => {
  it("emits cancelled for an unanswered caller hangup before leave propagates", async () => {
    const scope = testScope();
    const leave$ = new Subject<
      "user" | "timeout" | "decline" | "allOthersLeft"
    >();
    const sentCallNotification$ =
      new BehaviorSubject<CallNotificationWrapper | null>(
        mockNotification("$notify"),
      );
    const remotePresent$ = new BehaviorSubject(false);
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
        remotePresent$,
        localUserId: "@me:example.org",
      }).pipe(toArray()),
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

  it("emits answered when a remote was present", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2023-11-14T22:13:20.000Z"));

    const scope = testScope();
    const leave$ = new Subject<"user">();
    const sentCallNotification$ =
      new BehaviorSubject<CallNotificationWrapper | null>(
        mockNotification("$notify"),
      );
    const remotePresent$ = new BehaviorSubject(false);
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
      remotePresent$,
      localUserId: "@me:example.org",
    });

    const reasonsPromise = firstValueFrom(reasons$.pipe(toArray()));

    remotePresent$.next(true);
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
            getEvents: () => [
              {
                getType: () => EventType.RTCNotification,
                getSender: () => "@alice:example.org",
                getId: () => "$notify",
              },
            ],
          }),
        },
        leave$,
        sentCallNotification$:
          new BehaviorSubject<CallNotificationWrapper | null>(
            mockNotification("$notify"),
          ),
        remotePresent$: new BehaviorSubject(false),
        localUserId: "@me:example.org",
      }).pipe(toArray()),
    );

    leave$.next("decline");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["decline"]);
    expect(sendEvent).not.toHaveBeenCalled();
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
        remotePresent$: new BehaviorSubject(false),
        localUserId: "@me:example.org",
      }).pipe(toArray()),
    );

    leave$.next("timeout");
    leave$.complete();

    await expect(reasonsPromise).resolves.toEqual(["timeout"]);
    scope.end();
  });
});
