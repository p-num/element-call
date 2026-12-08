/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, expect, it, vi } from "vitest";
import { MatrixEvent } from "matrix-js-sdk/lib/models/event";
import { ConnectionError } from "matrix-js-sdk/lib/http-api/errors";
import { MembershipManager } from "matrix-js-sdk/lib/matrixrtc/MembershipManager";
import { CallMembership } from "matrix-js-sdk/lib/matrixrtc/CallMembership";

afterEach(() => vi.useRealTimers());

it.each([
  [undefined, "interrupted"],
  ["interrupted", undefined],
])(
  "delivers a dropped membership update from %s to %s on its original join",
  async (before, after) => {
    vi.useFakeTimers();
    const field = "io.letro.call.interruption";
    const data = (condition) => ({
      "org.example.role": "speaker",
      ...(condition && { [field]: condition }),
    });
    const user = "@speaker:example.org";
    let peer;
    let drop = false;
    const send = vi.fn(async (_room, type, content, stateKey) => {
      if (drop) {
        drop = false;
        throw new ConnectionError("Dropped state event");
      }
      const event = new MatrixEvent({
        type,
        content,
        state_key: stateKey,
        sender: user,
        origin_server_ts: Date.now(),
        event_id: "$membership",
      });
      if (Object.keys(content).length)
        peer = await CallMembership.parseFromEvent(event);
      return { event_id: "$membership" };
    });
    const manager = new MembershipManager(
      { applicationData: data(before), networkErrorRetryMs: 20 },
      { roomId: "!room:example.org", getVersion: () => "11" },
      {
        getUserId: () => user,
        getDeviceId: () => "DEVICE",
        _unstable_sendDelayedStateEvent: vi
          .fn()
          .mockResolvedValue({ delay_id: "delay" }),
        _unstable_restartScheduledDelayedEvent: vi.fn().mockResolvedValue({}),
        _unstable_sendScheduledDelayedEvent: vi.fn().mockResolvedValue({}),
        sendStateEvent: send,
      },
      { application: "m.call", id: "ROOM" },
    );
    manager.join([]);
    try {
      await vi.advanceTimersByTimeAsync(1);
      expect(peer.applicationData).toMatchObject(data(before));
      await manager.onRTCSessionMemberUpdate([peer]);
      const originalJoin = peer.legacyJoinId;

      drop = true;
      let acknowledged = false;
      const updated = manager.updateApplicationData(data(after)).then(() => {
        acknowledged = true;
      });
      await vi.advanceTimersByTimeAsync(1);
      expect(acknowledged).toBe(true);
      expect(peer.applicationData[field]).toBe(before);
      await vi.advanceTimersByTimeAsync(100);
      await updated;
      expect(peer.applicationData[field]).toBe(after);
      expect(peer.applicationData["org.example.role"]).toBe("speaker");
      expect(peer.legacyJoinId).toBe(originalJoin);
    } finally {
      const left = manager.leave();
      await vi.advanceTimersByTimeAsync(1);
      await left;
    }
  },
);

it.each([true, false])(
  "keeps refreshing while the host holds a metadata acknowledgement (leave before acknowledgement %s)",
  async (leaveFirst) => {
    vi.useFakeTimers();
    const field = "io.letro.call.interruption";
    const user = "@speaker:example.org";
    const acknowledgement = Promise.withResolvers();
    let peer;
    let holdNext = false;
    const send = vi.fn(async (_room, type, content, stateKey) => {
      if (holdNext) {
        holdNext = false;
        await acknowledgement.promise;
      }
      const event = new MatrixEvent({
        type,
        content,
        state_key: stateKey,
        sender: user,
        origin_server_ts: Date.now(),
        event_id: "$membership",
      });
      if (Object.keys(content).length)
        peer = await CallMembership.parseFromEvent(event);
      return { event_id: "$membership" };
    });
    const restart = vi.fn().mockResolvedValue({});
    const leave = vi.fn().mockResolvedValue({});
    const manager = new MembershipManager(
      {
        delayedLeaveEventRestartMs: 40,
        delayedLeaveEventDelayMs: 180,
        membershipEventExpiryMs: 120,
        membershipEventExpiryHeadroomMs: 20,
      },
      { roomId: "!room:example.org", getVersion: () => "11" },
      {
        getUserId: () => user,
        getDeviceId: () => "DEVICE",
        sendStateEvent: send,
        _unstable_sendDelayedStateEvent: vi
          .fn()
          .mockResolvedValue({ delay_id: "delay" }),
        _unstable_restartScheduledDelayedEvent: restart,
        _unstable_sendScheduledDelayedEvent: leave,
      },
      { application: "m.call", id: "ROOM" },
    );
    manager.join([]);
    await vi.advanceTimersByTimeAsync(1);
    await manager.onRTCSessionMemberUpdate([peer]);
    const initialExpiry = peer.getAbsoluteExpiry();
    const restartedAtJoin = restart.mock.calls.length;
    holdNext = true;
    const held = manager.updateApplicationData({ [field]: "interrupted" }).then(
      () => "sent",
      () => "cancelled",
    );
    await vi.advanceTimersByTimeAsync(1);
    const latest = manager.updateApplicationData({}).then(
      () => "sent",
      () => "cancelled",
    );
    await vi.advanceTimersByTimeAsync(110);
    const restartsDuringWrite = restart.mock.calls.length - restartedAtJoin;
    const refreshedExpiry = peer.getAbsoluteExpiry();
    const leaving = leaveFirst ? manager.leave() : undefined;
    await vi.advanceTimersByTimeAsync(1);
    const leftBeforeAcknowledgement = leave.mock.calls.length;
    const writesBeforeAcknowledgement = send.mock.calls.length;
    acknowledgement.resolve();
    await vi.advanceTimersByTimeAsync(1);
    const results = await Promise.all([held, latest]);
    if (leaving) await leaving;
    else {
      const finalLeave = manager.leave();
      await vi.advanceTimersByTimeAsync(1);
      await finalLeave;
    }
    expect(restartsDuringWrite).toBeGreaterThan(0);
    expect(refreshedExpiry).toBeGreaterThan(initialExpiry);
    expect(leftBeforeAcknowledgement).toBe(leaveFirst ? 1 : 0);
    if (leaveFirst) {
      expect(results).toEqual(["cancelled", "cancelled"]);
      expect(send).toHaveBeenCalledTimes(writesBeforeAcknowledgement);
    } else {
      expect(results).toEqual(["sent", "sent"]);
      expect(peer.applicationData[field]).toBeUndefined();
      expect(peer.getAbsoluteExpiry()).toBeGreaterThanOrEqual(refreshedExpiry);
      expect(send).toHaveBeenCalledTimes(writesBeforeAcknowledgement + 1);
    }
  },
);
