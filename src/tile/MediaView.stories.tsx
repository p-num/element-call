/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { MediaView } from "./MediaView";

const meta = {
  component: MediaView,
  args: {
    targetWidth: 320,
    targetHeight: 240,
    style: { width: 320, height: 240 },
    video: undefined,
    videoEnabled: false,
    mirror: false,
    userId: "@alex:example.org",
    displayName: "Alex",
    mxcAvatarUrl: undefined,
    unencryptedWarning: false,
    showNameTags: true,
    focusable: true,
  },
} satisfies Meta<typeof MediaView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Interrupted: Story = {
  args: { interruption: { kind: "interrupted" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Temporarily on hold",
    );
  },
};
export const Resuming: Story = {
  args: { interruption: { kind: "resuming" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Resuming call…",
    );
  },
};
export const Unavailable: Story = {
  args: { interruption: { kind: "unavailable" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Media interrupted",
    );
  },
};
export const MicrophoneUnavailable: Story = {
  args: { interruption: { kind: "unavailable", sources: ["microphone"] } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Microphone interrupted",
    );
  },
};
export const CameraUnavailable: Story = {
  args: { interruption: { kind: "unavailable", sources: ["camera"] } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Camera interrupted",
    );
  },
};
export const BothUnavailable: Story = {
  args: {
    interruption: { kind: "unavailable", sources: ["microphone", "camera"] },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Microphone and camera interrupted",
    );
  },
};
export const Disconnected: Story = {
  args: { waitingForMedia: true, interruption: { kind: "interrupted" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Waiting for media...")).toBeVisible();
    await expect(canvas.queryByRole("status")).toBeNull();
  },
};
