/*
Copyright 2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { test, expect } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { axe } from "vitest-axe";
import { type MatrixRTCSession } from "matrix-js-sdk/lib/matrixrtc";
import { BehaviorSubject } from "rxjs";

import { GridTile } from "./GridTile";
import {
  mockRtcMembership,
  mockRemoteMedia,
  mockLocalMedia,
  mockMediaDevices,
} from "../utils/test";
import { GridTileViewModel } from "../state/TileViewModel";
import { ReactionsSenderProvider } from "../reactions/useReactionsSender";
import type { CallViewModel } from "../state/CallViewModel/CallViewModel";
import { constant } from "../state/Behavior";
import {
  createRingingMedia,
  type RingingMediaViewModel,
} from "../state/media/RingingMediaViewModel";

global.IntersectionObserver = class MockIntersectionObserver {
  public observe(): void {}
  public unobserve(): void {}
  public disconnect(): void {}
} as unknown as typeof IntersectionObserver;

const fakeRtcSession = {
  on: () => {},
  off: () => {},
  room: {
    on: () => {},
    off: () => {},
    client: {
      getUserId: () => null,
      getDeviceId: () => null,
      on: () => {},
      off: () => {},
    },
  },
  memberships: [],
} as unknown as MatrixRTCSession;

const callVm = {
  reactions$: constant({}),
  handsRaised$: constant({}),
} as Partial<CallViewModel> as CallViewModel;

test("GridTile displays remote media", async () => {
  const vm = mockRemoteMedia(
    mockRtcMembership("@alice:example.org", "AAAA"),
    {
      rawDisplayName: "Alice",
      getMxcAvatarUrl: () => "mxc://adfsg",
    },
    [],
  );

  const { container } = render(
    <ReactionsSenderProvider vm={callVm} rtcSession={fakeRtcSession}>
      <GridTile
        vm={new GridTileViewModel(constant(vm))}
        onOpenProfile={() => {}}
        targetWidth={300}
        targetHeight={200}
        showSpeakingIndicators
        showNameTags
        showRingingStatus
        showOutline
        focusable
      />
    </ReactionsSenderProvider>,
  );
  expect(await axe(container)).toHaveNoViolations();
  // Name should be visible
  screen.getByText("Alice");
});

test("GridTile displays local media", async () => {
  const vm = mockLocalMedia(
    mockRtcMembership("@alice:example.org", "AAAA"),
    {
      rawDisplayName: "Alice",
      getMxcAvatarUrl: () => "mxc://adfsg",
    },
    [],
    mockMediaDevices({}),
  );

  const { container } = render(
    <ReactionsSenderProvider vm={callVm} rtcSession={fakeRtcSession}>
      <GridTile
        vm={new GridTileViewModel(constant(vm))}
        onOpenProfile={() => {}}
        targetWidth={300}
        targetHeight={200}
        showSpeakingIndicators
        showNameTags
        showRingingStatus
        showOutline
        focusable
      />
    </ReactionsSenderProvider>,
  );
  expect(await axe(container)).toHaveNoViolations();
  // Name should be visible
  screen.getByText("Alice");
});

test.each([
  {
    intent: "audio",
    callingLabel: "Voice call · Calling…",
    ringingLabel: "Voice call · Ringing…",
  },
  {
    intent: undefined,
    callingLabel: "Call · Calling…",
    ringingLabel: "Call · Ringing…",
  },
] as const)(
  "GridTile displays $callingLabel then $ringingLabel",
  async ({ intent, callingLabel, ringingLabel }) => {
    const pickupState$ = new BehaviorSubject<
      RingingMediaViewModel["pickupState$"]["value"]
    >("ringing");
    const remoteAlert$ = new BehaviorSubject(false);
    const vm = createRingingMedia({
      pickupState$,
      remoteAlert$,
      id: "test",
      intent,
      userId: "@alice:example.org",
      displayName$: constant("Alice"),
      mxcAvatarUrl$: constant(undefined),
    });

    const { container } = render(
      <ReactionsSenderProvider vm={callVm} rtcSession={fakeRtcSession}>
        <GridTile
          vm={new GridTileViewModel(constant(vm))}
          onOpenProfile={() => {}}
          targetWidth={300}
          targetHeight={200}
          showSpeakingIndicators
          showNameTags
          showRingingStatus
          showOutline
          focusable
        />
      </ReactionsSenderProvider>,
    );
    expect(await axe(container)).toHaveNoViolations();
    // Name and status should be visible
    screen.getByText("Alice");
    screen.getByText(callingLabel);

    act(() => remoteAlert$.next(true));
    screen.getByText(ringingLabel);

    // Alice declines the call
    act(() => pickupState$.next("decline"));
    screen.getByText("Call ended");
  },
);
