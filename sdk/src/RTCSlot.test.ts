/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import { BehaviorSubject } from "rxjs";
import { type MatrixClient, type Room } from "matrix-js-sdk";
import { EventType } from "matrix-js-sdk/lib/@types/event";
import { type MatrixEvent } from "matrix-js-sdk/lib/models/event";
import {
  type RoomState,
  RoomStateEvent,
} from "matrix-js-sdk/lib/models/room-state";

import { createRTCSlot } from "./RTCSlot";
import { type RTCSlotOptions } from "./api";
import { MatrixRTCMode } from "./config";
import { E2eeType } from "./encryption";
import {
  mockEmitter,
  mockRtcMembership,
  MockRTCSession,
  testScope,
} from "./utils/test";

const options: RTCSlotOptions = {
  matrixRTCMode: MatrixRTCMode.Compatibility,
  encryptionSystem: { kind: E2eeType.NONE },
};

function setup(): {
  client: MatrixClient;
  room: Room;
  session: MockRTCSession;
} {
  const room = {
    ...mockEmitter(),
    roomId: "!room:example.org",
    getMembersWithMembership: (): [] => [],
  } as unknown as Room;
  const session = new MockRTCSession(room);
  const client = {
    getUserId: (): string => "@alice:example.org",
    getDeviceId: (): string => "AAAA",
    matrixRTC: { getRoomSession: (): MockRTCSession => session },
  } as unknown as MatrixClient;
  return { client, room, session };
}

describe("createRTCSlot", () => {
  it("isolates hold metadata across validated legacy joins of the same device without an intervening leave", () => {
    const { client, room, session } = setup();
    const firstData = {
      "io.letro.call.join_id": "a".repeat(32),
      "io.letro.call.interruption": "interrupted",
    };
    const first = mockRtcMembership("@bob:example.org", "BOB", {
      membership: firstData,
    });
    const memberships = new BehaviorSubject([first]);
    session.withMemberships(memberships);
    const slot = createRTCSlot(testScope(), client, room, options);
    const old = slot.members$.value[0];
    const next = mockRtcMembership("@bob:example.org", "BOB", {
      membership: { "io.letro.call.join_id": "b".repeat(32) },
    });
    expect(first.memberId).toBe(next.memberId);
    memberships.next([next]);
    expect(
      slot.members$.value[0].applicationData$.value[
        "io.letro.call.interruption"
      ],
    ).toBeUndefined();
    expect(old.applicationData$.value["io.letro.call.interruption"]).toBe(
      "interrupted",
    );
  });

  describe("status$", () => {
    it("is undefined while the room has no slot event", () => {
      const { client, room } = setup();
      const slot = createRTCSlot(testScope(), client, room, options);
      expect(slot.status$.value).toBeUndefined();
    });

    it("follows the slot event", () => {
      const { client, room, session } = setup();
      session.rtcSlot = { status: "open" };
      const slot = createRTCSlot(testScope(), client, room, options);
      expect(slot.status$.value).toBe("open");

      session.rtcSlot = { status: "closed" };
      room.emit(
        RoomStateEvent.Events,
        { getType: (): string => EventType.RTCSlot } as MatrixEvent,
        {} as RoomState,
        null,
      );
      expect(slot.status$.value).toBe("closed");
    });
  });
});
