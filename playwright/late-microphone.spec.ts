/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { expect } from "@playwright/test";

import { peerMediaTest as test } from "./fixtures/peer-tone.ts";
import { SpaHelpers } from "./spa-helpers.ts";
import { withCaptureGate } from "./utils/capture-gate.ts";
import { withPeerMedia, type PeerMediaWindow } from "./utils/peer-media.ts";

test.skip(
  ({ browserName }) => browserName !== "chromium",
  "The synthetic audio file is a Chromium capture device.",
);

test("releasing push to talk silences a late microphone at the receiving peer", async ({
  browser,
  page: receiver,
}, testInfo) => {
  test.setTimeout(150_000);
  const sender = await browser.newPage();
  const evidence: { phase: string; value: unknown }[] = [
    { phase: "browser", value: browser.version() },
  ];
  try {
    await receiver.goto("/");
    await SpaHelpers.createCall(receiver, "Listener", "Push to talk");
    await withPeerMedia(receiver.mainFrame(), async (sample) => {
      async function observe(
        phase: string,
        ms: number,
      ): Promise<PeerMediaWindow> {
        const value = await sample(ms);
        evidence.push({ phase, value });
        // A paused audio context or a starved poller cannot establish silence.
        expect(value.audioSeconds).toBeGreaterThan((ms / 1000) * 0.75);
        expect(value.polls).toBeGreaterThan(ms / 100);
        return value;
      }

      async function waitForSignal(
        phase: string,
        audible: boolean,
      ): Promise<void> {
        await expect
          .poll(
            async () => {
              const w = await observe(phase, 600);
              return (
                w.moving >= 2 && (audible ? w.audible >= 3 : w.audible === 0)
              );
            },
            { timeout: 20_000, message: phase },
          )
          .toBe(true);
      }

      await receiver.getByTestId("lobby_joinCall").click();
      const invite = await SpaHelpers.getCallInviteLink(receiver);
      await SpaHelpers.joinCallFromInviteLink(sender, invite, "Speaker");
      const remote = receiver
        .getByTestId("videoTile")
        .filter({ hasText: "Speaker" });
      await expect(remote).toBeVisible({ timeout: 20_000 });
      await waitForSignal("sender transmits tone and moving video", true);

      await sender.getByTestId("incall_leave").click();
      await expect(remote).toHaveCount(0, { timeout: 20_000 });
      await sender.goto(invite);
      await sender.reload();
      const join = sender.getByTestId("lobby_joinCall");
      await expect(join).toBeVisible();
      const mic = sender.getByTestId("incall_mute");
      await expect(mic).toBeEnabled();
      if (await mic.isChecked()) await mic.click();
      await expect(mic).not.toBeChecked();
      await join.click();
      await expect(remote).toBeVisible({ timeout: 20_000 });
      await waitForSignal("rejoined with camera only", false);
      await expect(mic).toBeEnabled();
      await sender.evaluate(() => {
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
      });

      evidence.push({
        phase: "performance clock origins",
        value: {
          receiver: await receiver.evaluate(() => performance.timeOrigin),
          sender: await sender.evaluate(() => performance.timeOrigin),
        },
      });
      await withCaptureGate(sender.mainFrame(), "microphone", async (gate) => {
        try {
          await sender.keyboard.down("Space");
          await gate.waitForCapture();
          evidence.push({ phase: "capture held", value: await gate.read() });
          const journal = await mic.evaluateHandle(recordSwitch);
          try {
            await sender.keyboard.up("Space");
            const accepted = await journal.evaluate((j) => j.read());
            evidence.push({ phase: "Space release", value: accepted });
            await Promise.all([
              observe("capture release and negotiation", 500),
              gate.releaseCapture(),
            ]);
            await gate.waitForPublication();
            evidence.push({ phase: "receipt held", value: await gate.read() });
            await observe("first decoded samples after publication", 500);
            const held = await observe("Off with old receipt held", 2000);
            const beforeRelease = await gate.read();
            evidence.push({
              phase: "before receipt release",
              value: beforeRelease,
            });
            const [settled] = await Promise.all([
              observe("Off across receipt release", 1000),
              gate.releasePublication(),
            ]);
            await expect(mic).toBeEnabled();
            const ui = await journal.evaluate((j) => j.read());
            evidence.push({ phase: "settled switch", value: ui });
            await mic.click();
            await expect(mic).toBeChecked();
            await waitForSignal(
              "fresh On restores tone and moving video",
              true,
            );

            expect(
              held.audible,
              "decoded microphone while the obsolete enable is held",
            ).toBe(0);
            expect(settled.audible).toBe(0);
            expect(Math.min(held.moving, settled.moving)).toBeGreaterThan(1);
            expect(beforeRelease).toMatchObject({
              publicationMuted: true,
              trackEnabled: false,
            });
            expect(accepted.checked).toBe("false");
            expect(ui).toMatchObject({ checked: "false", connected: true });
            expect(ui.values).not.toContain("true");
          } finally {
            await journal.evaluate((j) => j.close());
            await journal.dispose();
          }
        } finally {
          evidence.push({
            phase: "final capture gate",
            value: await gate.read(),
          });
        }
      });
    });
  } finally {
    await testInfo.attach("peer-media-windows", {
      contentType: "application/json",
      body: JSON.stringify(evidence, null, 2),
    });
    await sender.close();
  }
});

function recordSwitch(button: Element) {
  const values: (string | null)[] = [];
  const observer = new MutationObserver((changes) => {
    // Old values retain intermediate DOM writes delivered in the same batch.
    values.push(
      ...changes.slice(1).map((c) => c.oldValue),
      button.getAttribute("aria-checked"),
    );
  });
  observer.observe(button, {
    attributes: true,
    attributeFilter: ["aria-checked"],
    attributeOldValue: true,
  });
  return {
    read: () => ({
      connected: button.isConnected,
      checked: button.getAttribute("aria-checked"),
      values: [...values],
    }),
    close: () => observer.disconnect(),
  };
}
