/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { expect } from "@playwright/test";

import { peerMediaTest as test } from "../fixtures/peer-tone.ts";
import {
  mediaSwitch,
  observeCall,
  setSwitch,
} from "../utils/late-publication.ts";
import { createUserAndRoom, resizeContainer, startHarness } from "./harness.ts";

test.use({ actionTimeout: 15_000 });

test.skip(
  ({ browserName }) => browserName !== "chromium",
  "The synthetic audio file is a Chromium capture device.",
);

for (const source of ["microphone", "camera"] as const) {
  test(`the component host mutes a late ${source} at the receiving peer`, async ({
    page,
    recordPhase,
  }) => {
    test.setTimeout(180_000);
    const { username, roomId } = await createUserAndRoom("hostmute");
    const panes = await startHarness(page, username, roomId);
    const sender = panes.first();
    const receiver = panes.nth(1);
    const senderLabel = await sender.locator("strong").first().innerText();
    const entries = page
      .getByTestId("bridge-log")
      .locator("li")
      .filter({ has: page.getByText(senderLabel, { exact: true }) });
    const sourceLabel = source === "microphone" ? "audio" : "video";
    const request = `setDeviceMute(${sourceLabel}: false)`;
    const control = mediaSwitch(sender, source);

    await page.setViewportSize({ width: 1920, height: 900 });
    await expect(receiver.getByTestId("lobby_joinCall")).toBeVisible({
      timeout: 60_000,
    });
    // The probe sees both panes' peer connections. Only the sender may transmit.
    await setSwitch(mediaSwitch(receiver, "microphone"), false);
    await setSwitch(mediaSwitch(receiver, "camera"), false);
    await observeCall(page.mainFrame(), source, recordPhase, async (peer) => {
      await receiver.getByTestId("lobby_joinCall").click();
      await sender.getByTestId("lobby_joinCall").click();
      for (const pane of [sender, receiver])
        await resizeContainer(pane.getByTestId("call-container"), {
          width: 800,
          height: 700,
        });
      const joined = entries.filter({ hasText: "→ notifyJoined" });
      await expect(joined.first()).toBeVisible();
      await peer.waitForSignal("sender transmits tone and moving video", true);
      const layout = sender.locator("[data-layout]");
      await expect(layout).toHaveAttribute("data-layout", "one-on-one-desktop");
      await sender.getByTestId("incall_leave").click();
      await expect(
        entries.filter({ hasText: "→ notifyHungUp" }).first(),
      ).toBeVisible();
      await sender.getByRole("button", { name: "Mount", exact: true }).click();
      await expect(sender.getByTestId("lobby_joinCall")).toBeVisible();
      await setSwitch(control, false);
      const previousJoins = await joined.count();
      await sender.getByTestId("lobby_joinCall").click();
      await expect(joined.nth(previousJoins)).toBeVisible();
      await peer.waitForSignal(
        "sender rejoins with only the other source",
        false,
      );
      for (const kind of ["microphone", "camera"] as const)
        await expect(mediaSwitch(receiver, kind)).not.toBeChecked();
      await expect(layout).toHaveAttribute("data-layout", "one-on-one-desktop");
      recordPhase(
        "publication path",
        `renderer ${source} request in ${senderLabel}`,
      );
      await peer.checkLatePublication({
        realm: page.mainFrame(),
        publication: "renderer request",
        switch: control,
        startPublication: async () => control.click(),
        acceptOff: async () => {
          await sender
            .getByRole("button", {
              name: source === "microphone" ? "Mute" : "Stop camera",
              exact: true,
            })
            .click();
          const reply = entries.filter({
            hasText: `${request} acknowledged: `,
          });
          await expect(reply).toHaveCount(1);
          const data: unknown = JSON.parse(
            (await reply.innerText()).split("acknowledged: ")[1],
          );
          recordPhase("component handle acknowledgement", {
            pane: senderLabel,
            request,
            data,
          });
          expect(data).toEqual({
            audio_enabled: source === "camera",
            video_enabled: source === "microphone",
          });
        },
        async checkHostState(enabled) {
          const log = await entries.allTextContents();
          const start = log.findIndex((entry) =>
            entry.includes(`← ${request}`),
          );
          expect(start).toBeGreaterThanOrEqual(0);
          const reports = log.filter((entry) =>
            entry.includes("notifyDeviceMute("),
          );
          recordPhase(
            `component host journal before ${enabled ? "exit" : "fresh On"}`,
            { pane: senderLabel, reports, sinceRequest: log.slice(start) },
          );
          expect(reports.at(-1)).toContain(`${sourceLabel}: ${enabled}`);
          if (!enabled) {
            const staleReports = log
              .slice(start)
              .filter(
                (entry) =>
                  entry.includes("notifyDeviceMute(") &&
                  entry.includes(`${sourceLabel}: true`),
              );
            expect(staleReports).toEqual([]);
          }
        },
      });
      for (const kind of ["microphone", "camera"] as const)
        await expect(mediaSwitch(receiver, kind)).not.toBeChecked();
    });
  });
}
