/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { test } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type RecordPhase = (phase: string, value: unknown) => void;

export const peerMediaTest = test.extend<{ recordPhase: RecordPhase }>({
  recordPhase: async ({ browser }, use, testInfo) => {
    const phases: { phase: string; value: unknown }[] = [
      { phase: "browser", value: browser.version() },
    ];
    try {
      await use((phase, value) => phases.push({ phase, value }));
    } finally {
      await testInfo.attach("peer-media-windows", {
        contentType: "application/json",
        body: JSON.stringify(phases, null, 2),
      });
    }
  },
  launchOptions: async ({ launchOptions }, use) => {
    const directory = await mkdtemp(join(tmpdir(), "element-call-tone-"));
    try {
      const path = join(directory, "microphone.wav");
      await writeFile(path, microphoneTone());
      await use({
        ...launchOptions,
        args: [
          ...(launchOptions.args ?? []),
          `--use-file-for-fake-audio-capture=${path}`,
          "--autoplay-policy=no-user-gesture-required",
        ],
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
});

function microphoneTone(): Buffer {
  const rate = 16_000;
  const pcmBytes = rate * 2;
  const wav = Buffer.alloc(44 + pcmBytes);
  wav.write("RIFF");
  wav.writeUInt32LE(36 + pcmBytes, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(pcmBytes, 40);
  for (let i = 0; i < rate; i++) {
    const cycle = (2 * Math.PI * i) / rate;
    const voice =
      Math.sin(220 * cycle + 2 * Math.sin(3 * cycle)) +
      0.4 * Math.sin(440 * cycle);
    wav.writeInt16LE(
      Math.round(13_000 * voice * (0.7 + 0.3 * Math.sin(4 * cycle))),
      44 + 2 * i,
    );
  }
  return wav;
}
