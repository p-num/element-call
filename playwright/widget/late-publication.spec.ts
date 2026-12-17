/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { expect, mergeTests, type Frame, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { peerMediaTest } from "../fixtures/peer-tone.ts";
import { widgetTest } from "../fixtures/widget-user.ts";
import {
  mediaSwitch,
  observeCall,
  setSwitch,
} from "../utils/late-publication.ts";
import { recordWidgetMessages, sendWidgetRequest } from "./messages.ts";
import { TestHelpers } from "./test-helpers.ts";

const test = mergeTests(widgetTest, peerMediaTest);
const deviceMute = "io.element.device_mute";

test.use({ actionTimeout: 15_000 });

test.skip(
  ({ browserName }) => browserName !== "chromium",
  "The synthetic audio file is a Chromium capture device.",
);

for (const source of ["microphone", "camera"] as const) {
  test(`the widget host mutes a late ${source} at the receiving peer`, async ({
    asWidget,
    recordPhase,
  }) => {
    test.setTimeout(210_000);
    const { brooks, whistler } = asWidget;
    const messages = await recordWidgetMessages(brooks.page, [deviceMute]);
    const [firstSender, firstReceiver] = await Promise.all([
      openLobby(brooks.page),
      openLobby(whistler.page),
    ]);
    await observeCall(firstReceiver, source, recordPhase, async (peer) => {
      await firstReceiver.getByTestId("lobby_joinCall").click();
      await firstSender.getByTestId("lobby_joinCall").click();
      await peer.waitForSignal("sender transmits tone and moving video", true);
    });
    await firstSender.getByTestId("incall_leave").click();
    await firstReceiver.getByTestId("incall_leave").click();
    for (const page of [brooks.page, whistler.page])
      await expect(
        page.locator('iframe[title="Element Call"]'),
      ).not.toBeVisible();
    const newCall = messages.length;
    const [sender, receiver] = await Promise.all([
      openLobby(brooks.page),
      openLobby(whistler.page),
    ]);
    const control = mediaSwitch(sender, source);
    await setSwitch(control, false);
    await observeCall(receiver, source, recordPhase, async (peer) => {
      await receiver.getByTestId("lobby_joinCall").click();
      await sender.getByTestId("lobby_joinCall").click();
      await peer.waitForSignal(
        "sender rejoins with only the other source",
        false,
      );
      const key = source === "microphone" ? "audio_enabled" : "video_enabled";
      const initial = messages
        .slice(newCall)
        .findLast((m) => m.api === "fromWidget" && !m.response);
      expect(initial?.data?.[key]).toBe(false);
      const widgetId = initial!.widgetId;
      const requestId = randomUUID();
      let offRequestIndex = 0;
      recordPhase("publication path", {
        request: `renderer ${source}`,
        widgetId,
        requestId,
        origin: new URL(sender.url()).origin,
      });
      await peer.checkLatePublication({
        realm: sender,
        publication: "renderer request",
        switch: control,
        startPublication: async () => control.click(),
        acceptOff: async () => {
          offRequestIndex = messages.length;
          await sendWidgetRequest(brooks.page, {
            action: deviceMute,
            widgetId,
            requestId,
            data: { [key]: false },
          });
          const reply = () =>
            messages
              .slice(offRequestIndex)
              .find(
                (m) =>
                  m.api === "toWidget" &&
                  m.requestId === requestId &&
                  m.widgetId === widgetId &&
                  m.action === deviceMute,
              );
          await expect
            .poll(() => reply()?.response)
            .toEqual({
              audio_enabled: source === "camera",
              video_enabled: source === "microphone",
            });
          recordPhase("widget host acknowledgement", reply());
        },
        async checkHostState(enabled) {
          await expect
            .poll(
              () =>
                messages.findLast(
                  (m) =>
                    m.api === "fromWidget" &&
                    m.widgetId === widgetId &&
                    !m.response,
                )?.data?.[key],
            )
            .toBe(enabled);
          const changes = messages
            .slice(offRequestIndex)
            .filter(
              (m) =>
                m.api === "fromWidget" &&
                m.widgetId === widgetId &&
                !m.response,
            );
          recordPhase(
            `widget host notifications before ${enabled ? "exit" : "fresh On"}`,
            changes,
          );
          expect((changes.at(-1) ?? initial)?.data?.[key]).toBe(enabled);
          if (!enabled)
            expect(changes.filter((m) => m.data?.[key] === true)).toEqual([]);
        },
      });
    });
  });
}

async function openLobby(page: Page): Promise<Frame> {
  await TestHelpers.startCallInCurrentRoom(page);
  const iframe = page.locator('iframe[title="Element Call"]');
  await expect(iframe.contentFrame().getByTestId("lobby_joinCall")).toBeVisible(
    { timeout: 20_000 },
  );
  const element = await iframe.elementHandle();
  const frame = await element?.contentFrame();
  await element?.dispose();
  if (!frame) throw new Error("The call widget is detached");
  return frame;
}
