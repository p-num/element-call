/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { expect, type Frame, type Locator } from "@playwright/test";

import { type RecordPhase } from "../fixtures/peer-tone.ts";
import { withCaptureGate } from "./capture-gate.ts";
import { withPeerMedia, type PeerMediaWindow } from "./peer-media.ts";

export type Source = "microphone" | "camera";

interface Sender {
  realm: Frame;
  publication: "renderer request" | "SDK initial";
  switch: Locator;
  startPublication(): Promise<void>;
  acceptOff(): Promise<void>;
  beforeCaptureRelease?(): Promise<void>;
  checkHostState?(enabled: boolean): Promise<void>;
}

interface Receiver {
  waitForSignal(phase: string, targetOn: boolean): Promise<void>;
  checkLatePublication(sender: Sender): Promise<void>;
}

export async function observeCall(
  receiver: Frame,
  source: Source,
  record: RecordPhase,
  run: (receiver: Receiver) => Promise<void>,
): Promise<void> {
  await withPeerMedia(receiver, async (sample) => {
    async function observe(
      phase: string,
      ms: number,
      afterFirstPoll?: () => Promise<void>,
    ): Promise<PeerMediaWindow> {
      const value = await sample(ms, afterFirstPoll);
      record(phase, value);
      // A suspended audio clock or a starved poller cannot establish silence.
      expect(value.audioSeconds).toBeGreaterThan((ms / 1000) * 0.75);
      expect(value.polls).toBeGreaterThan(ms / 100);
      return value;
    }

    async function waitForSignal(
      phase: string,
      targetOn: boolean,
    ): Promise<void> {
      await expect
        .poll(
          async () => {
            const { moving, audible } = await observe(phase, 600);
            return (
              (targetOn || source === "camera"
                ? audible >= 3
                : audible === 0) &&
              (targetOn || source === "microphone" ? moving >= 2 : moving === 0)
            );
          },
          { timeout: 20_000, message: phase },
        )
        .toBe(true);
    }

    await run({
      waitForSignal,
      async checkLatePublication(sender) {
        const origins = {
          receiver: await receiver.evaluate(() => performance.timeOrigin),
          sender: await sender.realm.evaluate(() => performance.timeOrigin),
        };
        record("performance clock origins", origins);
        await withCaptureGate(sender.realm, source, async (gate) => {
          try {
            await sender.startPublication();
            await gate.waitForCapture();
            record("capture held", await gate.read());
            if (sender.publication === "renderer request")
              await expect(sender.switch).toBeDisabled();
            const journal = await sender.switch.evaluateHandle(recordSwitch);
            try {
              await sender.acceptOff();
              const accepted = await journal.evaluate((j) => j.read());
              record("Off input", accepted);
              await sender.beforeCaptureRelease?.();
              await Promise.all([
                observe("capture release and negotiation", 500),
                gate.releaseCapture(),
              ]);
              await gate.waitForPublication();
              record("receipt held", await gate.read());
              await observe("first decoded samples after publication", 500);
              const held = await observe("Off with old receipt held", 2000);
              const beforeRelease = await gate.read();
              record("before receipt release", beforeRelease);
              if (sender.publication === "renderer request")
                await expect(sender.switch).toBeDisabled();
              const tailMs = 1000;
              const settled = await observe(
                "Off across receipt release",
                tailMs,
                gate.releasePublication,
              );
              const { receiptReleasedAt } = await gate.read();
              if (
                receiptReleasedAt === undefined ||
                !Number.isFinite(receiptReleasedAt)
              )
                throw new Error("Missing sender receipt release timestamp");
              const receiverRelease =
                origins.sender - origins.receiver + receiptReleasedAt;
              const { firstPollEnd, lastPollStart } = settled;
              const postReleaseMs = lastPollStart - receiverRelease;
              record("receiver polls across receipt release", {
                firstPollEnd,
                receiptReleasedAt,
                receiverRelease,
                lastPollStart,
                postReleaseMs,
              });
              expect(firstPollEnd).toBeLessThan(receiverRelease);
              expect(receiverRelease).toBeLessThan(lastPollStart);
              expect(postReleaseMs).toBeGreaterThanOrEqual(tailMs);
              await expect(sender.switch).toBeEnabled();
              const ui = await journal.evaluate((j) => j.read());
              record("settled switch", ui);
              await sender.checkHostState?.(false);
              await sender.switch.click();
              await expect(sender.switch).toBeChecked();
              await waitForSignal(
                "fresh On restores tone and moving video",
                true,
              );
              await sender.checkHostState?.(true);

              for (const window of [held, settled]) {
                if (source === "microphone") {
                  expect(window.audible, "decoded microphone during Off").toBe(
                    0,
                  );
                  expect(
                    window.moving,
                    "live counterpart camera",
                  ).toBeGreaterThan(0);
                } else {
                  expect(window.moving, "moving camera during Off").toBe(0);
                  expect(
                    window.audible,
                    "live counterpart microphone",
                  ).toBeGreaterThan(2);
                }
              }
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
            record("final capture gate", await gate.read());
          }
        });
      },
    });
  });
}

export function mediaSwitch(
  scope: Pick<Frame, "getByTestId">,
  source: Source,
): Locator {
  return scope.getByTestId(
    source === "microphone" ? "incall_mute" : "incall_videomute",
  );
}

export async function setSwitch(
  control: Locator,
  enabled: boolean,
): Promise<void> {
  await expect(control).toBeEnabled();
  if ((await control.isChecked()) !== enabled) await control.click();
  await expect(control).toBeChecked({ checked: enabled });
}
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
