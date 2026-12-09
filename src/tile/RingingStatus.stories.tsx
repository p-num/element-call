/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";

import {
  createRingingMedia,
  type RingingMediaViewModel,
} from "../state/media/RingingMediaViewModel";
import { useStaticViewModel } from "../state/ViewModel";
import { RingingStatus } from "./RingingStatus";

function PickupStatus({
  intent,
  remoteAlert = false,
}: Pick<RingingMediaViewModel, "intent"> & {
  remoteAlert?: boolean;
}): JSX.Element {
  const snapshot = useStaticViewModel({
    pickupState: "ringing" as const,
    remoteAlert,
    displayName: "Alice",
    mxcAvatarUrl: undefined,
  });
  const vm = createRingingMedia({
    ...snapshot,
    id: "alice",
    userId: "@alice:example.org",
    intent,
  });

  return <RingingStatus vm={vm} />;
}

const meta = {
  component: PickupStatus,
  argTypes: {
    intent: { control: "select", options: ["audio", "video", undefined] },
    remoteAlert: { control: "boolean" },
  },
} satisfies Meta<typeof PickupStatus>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Voice: Story = {
  args: { intent: "audio" },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByText("Voice call · Calling…"),
    ).toBeVisible();
  },
};

export const Video: Story = {
  args: { intent: "video" },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByText("Video call · Calling…"),
    ).toBeVisible();
  },
};

export const Unknown: Story = {
  args: { intent: undefined },
  globals: { viewport: { value: "mobile2" } },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByText("Call · Calling…"),
    ).toBeVisible();
  },
};

export const VoiceRinging: Story = {
  args: { intent: "audio", remoteAlert: true },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByText("Voice call · Ringing…"),
    ).toBeVisible();
  },
};
