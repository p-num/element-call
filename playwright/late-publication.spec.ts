/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { expect } from "@playwright/test";

import { peerMediaTest as test } from "./fixtures/peer-tone.ts";
import { SpaHelpers } from "./spa-helpers.ts";
import {
  mediaSwitch,
  observeCall,
  setSwitch,
} from "./utils/late-publication.ts";

test.use({ actionTimeout: 15_000 });

test.skip(
  ({ browserName }) => browserName !== "chromium",
  "The synthetic audio file is a Chromium capture device.",
);

for (const source of ["microphone", "camera"] as const) {
  test(`muting a late ${source} keeps the receiving peer muted`, async ({
    browser,
    page: receiver,
    recordPhase,
  }) => {
    test.setTimeout(150_000);
    const sender = await browser.newPage();
    try {
      await receiver.goto("/");
      await SpaHelpers.createCall(receiver, "Listener", "Late publication");
      await observeCall(
        receiver.mainFrame(),
        source,
        recordPhase,
        async (peer) => {
          await receiver.getByTestId("lobby_joinCall").click();
          const invite = await SpaHelpers.getCallInviteLink(receiver);
          await SpaHelpers.joinCallFromInviteLink(sender, invite, "Speaker");
          const remote = receiver
            .getByTestId("videoTile")
            .filter({ hasText: "Speaker" });
          await expect(remote).toBeVisible({ timeout: 20_000 });
          await peer.waitForSignal(
            "sender transmits tone and moving video",
            true,
          );

          await sender.getByTestId("incall_leave").click();
          await expect(remote).toHaveCount(0, { timeout: 20_000 });
          await sender.goto(invite);
          await sender.reload();
          const join = sender.getByTestId("lobby_joinCall");
          await expect(join).toBeVisible();
          const mic = mediaSwitch(sender, "microphone");
          const camera = mediaSwitch(sender, "camera");
          await setSwitch(mic, false);
          await setSwitch(camera, true);
          if (source === "camera") {
            recordPhase("publication path", "SDK initial camera-only join");
            await peer.checkLatePublication({
              realm: sender.mainFrame(),
              switch: camera,
              publication: "SDK initial",
              startPublication: async () => {
                await join.click();
                await expect(sender.getByTestId("incall_leave")).toBeVisible();
              },
              acceptOff: async () => setSwitch(camera, false),
              beforeCaptureRelease: async () => {
                await setSwitch(mic, true);
                await peer.waitForSignal(
                  "microphone reaches peer while camera capture is held",
                  false,
                );
              },
            });
          } else {
            recordPhase("publication path", "renderer push-to-talk microphone");
            await join.click();
            await expect(remote).toBeVisible({ timeout: 20_000 });
            await peer.waitForSignal("rejoined with camera only", false);
            await expect(mic).toBeEnabled();
            await sender.evaluate(() => {
              if (document.activeElement instanceof HTMLElement)
                document.activeElement.blur();
            });
            await peer.checkLatePublication({
              realm: sender.mainFrame(),
              switch: mic,
              publication: "renderer request",
              startPublication: async () => sender.keyboard.down("Space"),
              acceptOff: async () => sender.keyboard.up("Space"),
            });
          }
        },
      );
    } finally {
      await sender.close();
    }
  });
}
