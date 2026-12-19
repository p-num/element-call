/*
Copyright 2025 Element Creations Ltd.
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { expect, test } from "@playwright/test";

import { mobileTest } from "../fixtures/fixture-mobile-create.ts";

test("@mobile Start a new call then leave and show the feedback screen", async ({
  page,
}) => {
  await page.goto("/");

  await page.getByTestId("home_callName").click();
  await page.getByTestId("home_callName").fill("HelloCall");
  await page.getByTestId("home_displayName").click();
  await page.getByTestId("home_displayName").fill("John Doe");
  await page.getByTestId("home_go").click();

  // await page.pause();
  await expect(page.locator("video")).toBeVisible();
  await expect(page.getByTestId("lobby_joinCall")).toBeVisible();
  // Join the call
  await page.getByTestId("lobby_joinCall").click();

  // Ensure that the call is connected
  await page
    .locator("div")
    .filter({ hasText: /^HelloCall$/ })
    .click();
  // Check the number of participants
  await expect(page.locator("div").filter({ hasText: /^1$/ })).toBeVisible();
  // The tooltip with the name should be visible
  await expect(page.getByTestId("name_tag")).toContainText("John Doe");

  // leave the call
  await page.getByTestId("incall_leave").click();
  await expect(page.getByRole("heading")).toContainText(
    "John Doe, your call has ended. How did it go?",
  );
  await expect(page.getByRole("main")).toContainText(
    "Why not finish by setting up a password to keep your account?",
  );

  await expect(
    page.getByRole("link", { name: "Not now, return to home screen" }),
  ).toBeVisible();
});

mobileTest(
  "Handset audio keeps the other caller and their screen share accessible",
  async ({ asMobile, page: guestPage }) => {
    const { creatorPage, inviteLink } = asMobile;
    await guestPage.emulateMedia({ reducedMotion: "reduce" });
    await guestPage.goto(inviteLink + "&controlledAudioDevices=true");

    await guestPage.getByTestId("joincall_displayName").fill("Invitee");
    await expect(guestPage.getByTestId("joincall_joincall")).toBeVisible();
    await guestPage.getByTestId("joincall_joincall").click();
    await guestPage.getByTestId("lobby_joinCall").click();

    for (const page of [guestPage, creatorPage]) {
      await expect(
        page.getByTestId("roomHeader_participants_count"),
      ).toHaveText("2");
      await expect(page.getByTestId("videoTile")).toHaveCount(2);
    }

    await guestPage.evaluate(() => {
      window.controls.setAvailableAudioDevices([
        { id: "speaker", name: "Speaker", isSpeaker: true },
        { id: "earpiece", name: "Handset", isEarpiece: true },
        { id: "headphones", name: "Headphones" },
      ]);
    });

    await guestPage.getByRole("button", { name: "Settings" }).click();
    await guestPage
      .getByRole("radio", { name: "Handset", exact: true })
      .click();
    await guestPage.keyboard.press("Escape");

    const speaker = guestPage.getByRole("button", { name: "Loudspeaker" });
    await expect(speaker).toHaveAttribute("aria-pressed", "false");
    await expect(guestPage.getByTestId("incall_videomute")).toBeDisabled();
    const tiles = guestPage.getByTestId("videoTile");
    const remote = tiles.filter({
      has: guestPage.locator('video[data-source="camera"]:visible'),
    });
    await expect(remote).toHaveCount(1);
    await remote.click({ trial: true });

    await creatorPage.getByRole("switch", { name: "Share screen" }).click();
    const screen = tiles.filter({
      has: guestPage.locator('video[data-source="screenShare"]:visible'),
    });
    await screen.click({ trial: true });
    const options = remote.getByRole("button", { name: "Options" });
    await expect(options).toHaveJSProperty("tabIndex", 0);
    await options.click({ trial: true });
    await expect(speaker).toHaveAttribute("aria-pressed", "false");

    await speaker.click();
    await expect(speaker).toHaveAttribute("aria-pressed", "true");
    await expect(guestPage.getByTestId("incall_videomute")).toBeEnabled();

    await speaker.click();
    await expect(speaker).toHaveAttribute("aria-pressed", "false");
    await screen.click({ trial: true });
  },
);
