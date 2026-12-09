/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventEmitter } from "events";
import {
  ConnectionState,
  RemoteParticipant,
  Room,
  RoomEvent,
} from "livekit-client";
import { afterEach, expect, it, vi } from "vitest";
import { BehaviorSubject } from "rxjs";
import { logger } from "matrix-js-sdk/lib/logger";

import { E2eeType } from "../../encryption";
import { constant } from "../../reactive/Behavior";
import { testScope } from "../../utils/test";
import { createLivekitMemberMedia } from "./LivekitMemberMedia";
import { followInterruptionAttributes } from "./InterruptionAttributes";

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("reads the current hold from a late joining participant snapshot", () => {
  const member = { memberId: "member", legacyJoinId: "join" };
  const participant = new RemoteParticipant(
    {},
    "PA_current",
    "@speaker:example.org:DEVICE",
    undefined,
    undefined,
    {
      "io.letro.call.interruption.PA_current.1": JSON.stringify({
        ...member,
        publisherSid: "PA_current",
        sequence: 1,
        kind: "interrupted",
      }),
    },
  );
  const diagnostics = { info: vi.fn() };
  const media = createLivekitMemberMedia(
    testScope(),
    constant({
      participants: [participant],
      room: Object.assign(new EventEmitter(), {
        state: ConnectionState.Connected,
      }),
    }),
    { kind: E2eeType.NONE },
    member,
    diagnostics,
  );
  expect(media.interruption$?.value).toEqual({ kind: "interrupted" });
  expect(diagnostics.info).toHaveBeenLastCalledWith(
    "[PeerInterruption] Received",
    { status: "interrupted", sequence: 1, publisherSid: "PA_current" },
  );
});

it("keeps a clear in the late snapshot after an obsolete SDK request is applied", async () => {
  vi.useFakeTimers();
  const scene = publisher();
  await tick();
  scene.next = "omit";
  scene.status.next({ kind: "interrupted" });
  await tick();
  const held = scene.deltas.at(-1);
  scene.status.next({ kind: "normal" });
  await tick(5_100);
  expect(scene.reader().value).toEqual({ kind: "normal" });
  scene.scope.end();
  scene.apply(held);
  expect(scene.reader().value).toEqual({ kind: "normal" });
  expect(Object.keys(scene.attributes).length).toBe(3);
});

it("keeps a newer clear when an obsolete cleanup is applied last", async () => {
  vi.useFakeTimers();
  const scene = publisher();
  await tick();
  scene.status.next({ kind: "interrupted" });
  await tick();
  const old = scene.deltas.at(-1);
  scene.status.next({ kind: "normal" });
  await tick();
  const current = scene.deltas.at(-1);
  scene.scope.end();
  scene.apply(old);
  expect(scene.reader().value).toEqual({ kind: "normal" });
  scene.apply(current);
  scene.apply(old);
  expect(scene.reader().value).toEqual({ kind: "normal" });
});

it("retries a rejected clear with the current state and keeps other attributes", async () => {
  vi.useFakeTimers();
  const scene = publisher();
  await tick();
  scene.status.next({ kind: "interrupted" });
  await tick();
  expect(scene.reader().value).toEqual({ kind: "interrupted" });
  scene.next = "reject";
  scene.status.next({ kind: "normal" });
  await tick();
  expect(scene.delivery.value).toMatchObject({
    kind: "unavailable",
    status: "normal",
  });
  expect(scene.reader().value).toEqual({ kind: "interrupted" });
  await tick(1_100);
  expect(scene.delivery.value).toMatchObject({
    kind: "acknowledged",
    status: "normal",
  });
  expect(scene.reader().value).toEqual({ kind: "normal" });
  expect(scene.attributes["org.example.role"]).toBe("speaker");
  expect(Object.keys(scene.attributes)).toHaveLength(2);
});

it("does not claim peer notification without the metadata grant", async () => {
  vi.useFakeTimers();
  const scene = publisher({ allowed: false });
  await tick();
  scene.status.next({ kind: "interrupted" });
  await tick();
  expect(scene.delivery.value).toEqual({ kind: "unsupported" });
  expect(scene.send).not.toHaveBeenCalled();
  expect(scene.reader().value).toBeNull();
  scene.allowMetadata(true);
  scene.status.next({ kind: "resuming" });
  await tick();
  expect(scene.reader().value).toEqual({ kind: "resuming" });
});

it("never retries after leave or changes the fresh client's successor", async () => {
  vi.useFakeTimers();
  const old = publisher();
  await tick();
  old.next = "reject";
  old.status.next({ kind: "interrupted" });
  await tick();
  const delta = old.deltas.at(-1);
  old.scope.end();
  const successor = publisher({ sid: "PA_next", join: "next" });
  await tick();
  const calls = old.send.mock.calls.length;
  old.apply(delta);
  await tick(1_100);
  expect(old.send).toHaveBeenCalledTimes(calls);
  expect(successor.reader().value).toEqual({ kind: "normal" });
  const source = constant({ participants: [old.remote], room: old.room });
  const wrongLifetime = createLivekitMemberMedia(
    testScope(),
    source,
    { kind: E2eeType.NONE },
    successor.member,
  );
  expect(wrongLifetime.interruption$.value).toBeNull();
});

it.each([false, true])(
  "rejects obsolete queued attributes on reconnect with changed SID=%s",
  async (fullRestart) => {
    vi.useFakeTimers();
    const scene = publisher();
    await tick();
    scene.status.next({ kind: "interrupted" });
    await tick();
    const old = scene.deltas.at(-1);
    scene.connectionState.next({
      state: "authenticated",
      livekitState: ConnectionState.Reconnecting,
    });
    scene.room.state = ConnectionState.Reconnecting;
    scene.room.emit(
      RoomEvent.ConnectionStateChanged,
      ConnectionState.Reconnecting,
    );
    expect(scene.reader().value).toBeNull();
    if (fullRestart) {
      scene.room.localParticipant.sid = "PA_restarted";
      scene.remote.sid = "PA_restarted";
    }
    scene.status.next({ kind: "normal" });
    scene.room.state = ConnectionState.Connected;
    scene.connectionState.next({
      state: "authenticated",
      livekitState: ConnectionState.Connected,
    });
    scene.room.emit(
      RoomEvent.ConnectionStateChanged,
      ConnectionState.Connected,
    );
    await tick();
    scene.scope.end();
    scene.apply(old);
    expect(scene.reader().value).toEqual({ kind: "normal" });
  },
);

it("does not let a delayed cleanup or completion change a successor's delivery state", async () => {
  vi.useFakeTimers();
  const scene = publisher();
  await tick();
  scene.next = "wait";
  scene.status.next({ kind: "interrupted" });
  await tick();
  const pending = scene.pending;
  const old = scene.deltas.at(-1);
  scene.connectionState.next({
    state: "authenticated",
    livekitState: ConnectionState.Reconnecting,
  });
  scene.room.localParticipant.sid = "PA_new";
  scene.remote.sid = "PA_new";
  scene.status.next({ kind: "normal" });
  scene.connectionState.next({
    state: "authenticated",
    livekitState: ConnectionState.Connected,
  });
  await tick();
  const current = scene.delivery.value;
  scene.apply(old);
  pending.resolve(99);
  await tick(5_100);
  expect(scene.delivery.value).toEqual(current);
  expect(scene.reader().value).toEqual({ kind: "normal" });
});

it.each([
  { memberId: "previous" },
  { legacyJoinId: "previous" },
  { publisherSid: "PA_previous" },
  { sequence: 0 },
  { sequence: 1.5 },
  { kind: "invented" },
])("ignores an ineligible or malformed peer snapshot %j", (change) => {
  const member = { memberId: "current", legacyJoinId: "join" };
  const data = {
    ...member,
    publisherSid: "PA_current",
    sequence: 1,
    kind: "interrupted",
    ...change,
  };
  const participant = new RemoteParticipant(
    {},
    "PA_current",
    "@speaker:example.org:DEVICE",
    undefined,
    undefined,
    { "io.letro.call.interruption.PA_current.1": JSON.stringify(data) },
  );
  const room = Object.assign(new EventEmitter(), {
    state: ConnectionState.Connected,
  });
  const media = createLivekitMemberMedia(
    testScope(),
    constant({ participants: [participant], room }),
    { kind: E2eeType.NONE },
    member,
  );
  expect(media.interruption$.value).toBeNull();
});

it("logs each current publication phase with its SID and stops after teardown", async () => {
  vi.useFakeTimers();
  const info = vi.spyOn(logger, "info").mockImplementation(() => {});
  const scene = publisher();
  await tick();
  scene.status.next({ kind: "interrupted" });
  await tick();
  const receipts = () =>
    info.mock.calls
      .filter(([name]) => name === "[PeerInterruption] Publication")
      .map(([, data]) => data);
  expect(receipts()).toEqual([
    {
      kind: "pending",
      sequence: 1,
      status: "normal",
      publisherSid: "PA_current",
    },
    {
      kind: "acknowledged",
      sequence: 1,
      status: "normal",
      publisherSid: "PA_current",
    },
    {
      kind: "pending",
      sequence: 2,
      status: "interrupted",
      publisherSid: "PA_current",
    },
    {
      kind: "acknowledged",
      sequence: 2,
      status: "interrupted",
      publisherSid: "PA_current",
    },
  ]);
  scene.scope.end();
  scene.status.next({ kind: "normal" });
  await tick();
  expect(receipts()).toHaveLength(4);
});

function publisher({ sid = "PA_current", join = "join", allowed = true } = {}) {
  const scope = testScope();
  const room = new Room();
  room.state = ConnectionState.Connected;
  const member = { memberId: "member", legacyJoinId: join };
  const attributes = { "org.example.role": "speaker" };
  const remote = new RemoteParticipant(
    {},
    sid,
    "@speaker:example.org:DEVICE",
    undefined,
    undefined,
    { ...attributes },
  );
  let version = 0;
  let permitted = allowed;
  const info = (participant) => ({
    sid: participant.sid,
    identity: remote.identity,
    name: "",
    metadata: "",
    attributes: { ...attributes },
    tracks: [],
    version: ++version,
    joinedAt: 0n,
    permission: {
      ...room.localParticipant.permissions,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      canPublishSources: [],
      canUpdateMetadata: permitted,
    },
  });
  room.localParticipant.sid = sid;
  room.localParticipant.updateInfo(info(room.localParticipant));
  const scene = {
    scope,
    room,
    remote,
    member,
    attributes,
    next: "apply",
    pending: null,
    deltas: [],
    connectionState: new BehaviorSubject({
      state: "authenticated",
      livekitState: ConnectionState.Connected,
    }),
    status: new BehaviorSubject({ kind: "normal" }),
    allowMetadata(allow) {
      permitted = allow;
      room.localParticipant.permissions.canUpdateMetadata = allow;
    },
    apply(delta) {
      for (const [key, value] of Object.entries(delta)) {
        if (value === "") delete attributes[key];
        else attributes[key] = value;
      }
      room.localParticipant.updateInfo(info(room.localParticipant));
      remote.updateInfo(info(remote));
    },
    reader() {
      const peer = new RemoteParticipant(
        {},
        remote.sid,
        remote.identity,
        undefined,
        undefined,
        { ...attributes },
      );
      return createLivekitMemberMedia(
        testScope(),
        constant({ participants: [peer], room }),
        { kind: E2eeType.NONE },
        member,
      ).interruption$;
    },
  };
  scene.send = vi
    .spyOn(room.engine.client, "sendUpdateLocalMetadata")
    .mockImplementation(async (_metadata, _name, delta) => {
      const frozen = structuredClone(delta);
      scene.deltas.push(frozen);
      const mode = scene.next;
      scene.next = "apply";
      if (mode === "reject") throw new Error("controlled transport failure");
      if (mode === "wait") {
        scene.pending = Promise.withResolvers();
        return await scene.pending.promise;
      }
      if (mode === "apply") scene.apply(frozen);
      return scene.deltas.length;
    });
  scene.delivery = followInterruptionAttributes({
    scope,
    connection$: constant({ livekitRoom: room, state$: scene.connectionState }),
    membership$: constant(member),
    interruption$: scene.status,
    logger,
  });
  return scene;
}

async function tick(ms = 100) {
  await vi.advanceTimersByTimeAsync(ms);
}
