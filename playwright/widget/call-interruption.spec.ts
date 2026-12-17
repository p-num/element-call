/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { expect, type FrameLocator, type Locator } from "@playwright/test";

import { widgetTest } from "../fixtures/widget-user";
import { TestHelpers } from "./test-helpers";

interface CaptureProbe {
  muteMicrophoneAndStallNextCapture(): void;
  pending(): boolean;
  refuse(): void;
}

type CaptureProbeWindow = typeof window & {
  interruptionCaptureProbe: CaptureProbe;
};

widgetTest.use({ callType: "dm" });

widgetTest(
  "keeps the call joined and reports a native hold to its receiving peer",
  async ({ asWidget, browserName }) => {
    widgetTest.skip(
      browserName !== "chromium",
      "The controlled audio measurement uses Chromium's fake microphone",
    );
    widgetTest.setTimeout(180_000);
    const { brooks, whistler } = asWidget;
    await brooks.page.addInitScript(installCaptureProbe);
    await TestHelpers.startCallInCurrentRoom(brooks.page, false);
    await whistler.page
      .getByRole("alert")
      .getByRole("button", { name: "Join" })
      .click();
    const sender = brooks.page.frameLocator('iframe[title="Element Call"]');
    const receiver = whistler.page.frameLocator('iframe[title="Element Call"]');
    const senderTile = receiver
      .getByTestId("videoTile")
      .filter({ hasText: brooks.displayName })
      .first();
    const hold = senderTile.getByText("Temporarily on hold");
    const write = async (
      sequence: number,
      interrupted: boolean,
    ): Promise<void> =>
      sender
        .locator("body")
        .evaluate(
          (_, snapshot) => window.controls.setCallInterruption(snapshot),
          { sequence, interrupted },
        );

    await expect
      .poll(async () => peerPeak(receiver), { timeout: 30_000 })
      .toBeGreaterThan(0.005);
    await expect
      .poll(async () => movingVideo(senderTile), { timeout: 30_000 })
      .toBe(true);
    await expect
      .poll(async () => peerPeak(sender), { timeout: 30_000 })
      .toBeGreaterThan(0.005);
    await sender
      .locator("body")
      .evaluate(() =>
        (
          window as CaptureProbeWindow
        ).interruptionCaptureProbe.muteMicrophoneAndStallNextCapture(),
      );
    await expect
      .poll(async () => peerPeak(receiver), { timeout: 15_000 })
      .toBeLessThan(0.001);
    await expect.poll(async () => movingVideo(senderTile)).toBe(true);
    await write(2, true);
    await expect(hold).toBeVisible({ timeout: 15_000 });
    await expect(sender.getByTestId("audio")).toHaveCount(0);
    await expect
      .poll(async () => peerPeak(receiver), { timeout: 15_000 })
      .toBeLessThan(0.001);
    await expect.poll(async () => movingVideo(senderTile)).toBe(false);
    await write(1, false);
    await expect(hold).toBeVisible();
    await expect(
      receiver.getByRole("switch", { name: "Mute microphone", checked: true }),
    ).toBeVisible();

    await write(3, false);
    await expect
      .poll(async () =>
        sender
          .locator("body")
          .evaluate(() =>
            (window as CaptureProbeWindow).interruptionCaptureProbe.pending(),
          ),
      )
      .toBe(true);
    await Promise.all([
      expect(senderTile.getByText("Resuming call…")).toBeVisible({
        timeout: 8_000,
      }),
      expect
        .poll(async () => peerPeak(sender), { timeout: 8_000 })
        .toBeGreaterThan(0.005),
      expect
        .poll(async () => movingVideo(senderTile), { timeout: 8_000 })
        .toBe(true),
    ]);
    await sender
      .locator("body")
      .evaluate(() =>
        (window as CaptureProbeWindow).interruptionCaptureProbe.refuse(),
      );
    await expect(senderTile.getByText("Media interrupted")).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      sender.getByText("Microphone interrupted").first(),
    ).toBeVisible();
    await expect.poll(async () => peerPeak(receiver)).toBeLessThan(0.001);
    await sender.getByRole("switch", { name: "Unmute microphone" }).click();
    await expect(senderTile.getByText("Media interrupted")).toHaveCount(0);
    await expect
      .poll(async () => peerPeak(receiver), { timeout: 30_000 })
      .toBeGreaterThan(0.005);

    await write(4, true);
    await expect(hold).toBeVisible();
    await sender.getByRole("switch", { name: "Mute microphone" }).click();
    await write(5, false);
    await expect(hold).toHaveCount(0);
    await expect(
      sender.getByRole("switch", { name: "Unmute microphone", checked: false }),
    ).toBeVisible();
    await expect.poll(async () => peerPeak(receiver)).toBeLessThan(0.001);
    await sender.getByRole("switch", { name: "Unmute microphone" }).click();
    await expect
      .poll(async () => peerPeak(receiver), { timeout: 30_000 })
      .toBeGreaterThan(0.005);
    await sender.getByRole("button", { name: "End call" }).click();
  },
);

function installCaptureProbe(): void {
  if (!navigator.mediaDevices) return;
  const inputs: MediaStreamTrack[] = [];
  let blocked = false;
  let rejectCapture: (() => void) | undefined;
  const acquire = navigator.mediaDevices.getUserMedia.bind(
    navigator.mediaDevices,
  );
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    if (constraints?.audio && blocked) {
      blocked = false;
      await new Promise<void>((_, reject) => {
        rejectCapture = () =>
          reject(
            new DOMException("Test microphone unavailable", "NotAllowedError"),
          );
      });
    }
    const stream = await acquire(constraints);
    inputs.push(...stream.getAudioTracks());
    return stream;
  };
  (window as CaptureProbeWindow).interruptionCaptureProbe = {
    muteMicrophoneAndStallNextCapture() {
      const current = inputs.findLast(
        (track) => track.readyState === "live" && track.enabled,
      );
      if (!current) throw new Error("No live captured microphone");
      Object.defineProperty(current, "muted", {
        configurable: true,
        get: () => true,
      });
      blocked = true;
      current.dispatchEvent(new Event("mute"));
    },
    pending: () => rejectCapture !== undefined,
    refuse() {
      if (!rejectCapture) throw new Error("No pending microphone recovery");
      rejectCapture();
      rejectCapture = undefined;
    },
  };
}

async function movingVideo(tile: Locator): Promise<boolean> {
  return tile.evaluate(async (element) => {
    const video = element.querySelector<HTMLVideoElement>(
      'video[data-source="camera"]',
    );
    if (!video?.videoWidth) return false;
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = 64;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Could not sample peer video");
    const sample = (): Uint8ClampedArray => {
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const previous = sample();
    for (let frame = 0; frame < 5; frame++) {
      await new Promise((resolve) => setTimeout(resolve, 120));
      const next = sample();
      let changed = 0;
      for (let i = 0; i < next.length; i += 4)
        if (Math.abs(next[i + 1] - previous[i + 1]) > 12) changed++;
      if (changed > 12) return true;
    }
    return false;
  });
}

async function peerPeak(frame: FrameLocator): Promise<number> {
  return frame.locator("body").evaluate(async (body) => {
    const audio = body.querySelector<HTMLAudioElement>(
      "audio[data-testid=audio]",
    );
    if (!(audio?.srcObject instanceof MediaStream)) return 0;
    const context = new AudioContext();
    try {
      await context.resume();
      const input = context.createMediaStreamSource(audio.srcObject);
      const analyser = context.createAnalyser();
      input.connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let peak = 0;
      // The fake microphone beeps periodically. Sample a full interval.
      for (let frame = 0; frame < 60; frame++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        analyser.getFloatTimeDomainData(samples);
        for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
      }
      return peak;
    } finally {
      await context.close();
    }
  });
}
