/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { expect, test } from "@playwright/test";

import { widgetTest } from "../fixtures/widget-user";
import { TestHelpers } from "./test-helpers";

import { recordWidgetMessages, sendWidgetRequest } from "./messages.ts";

widgetTest.use({ callType: "dm" });

widgetTest(
  "End call closes the widget even when the host never replies to the history write",
  async ({ asWidget }) => {
    const { brooks, whistler } = asWidget;
    const { page } = brooks;
    const messages = await recordWidgetMessages(page, [
      "io.letro.connection_state",
    ]);
    await TestHelpers.startCallInCurrentRoom(page, true);
    await TestHelpers.joinCallInCurrentDM(whistler.page, true);
    await expect
      .poll(() => messages.some((m) => m.data?.connected === true))
      .toBe(true);

    const frame = page.locator('iframe[title="Element Call"]');
    await frame.evaluate((iframe: HTMLIFrameElement) => {
      window.addEventListener(
        "message",
        (event) => {
          const message = event.data;
          if (
            event.source === iframe.contentWindow &&
            event.origin === new URL(iframe.src).origin &&
            message?.api === "fromWidget" &&
            message.action === "send_event" &&
            message.data?.type === "org.letro.call.outcome"
          ) {
            event.stopImmediatePropagation();
            void window.recordCallStatusMessage(message);
          }
        },
        { capture: true },
      );
    });
    await frame
      .contentFrame()
      .getByRole("button", { name: "End call" })
      .click();
    await expect
      .poll(() => messages.filter((m) => m.action === "send_event").length)
      .toBe(1);
    await expect(frame).not.toBeVisible();
  },
);

for (const shape of ["omitted", "null", "confirmed"] as const) {
  widgetTest(`Host hangup with ${shape} data`, async ({ asWidget }) => {
    test.slow();
    const { brooks, whistler } = asWidget;
    const messages = await recordWidgetMessages(brooks.page, [
      "im.vector.hangup",
      "send_event",
      "io.letro.connection_state",
    ]);
    await TestHelpers.startCallInCurrentRoom(brooks.page, true);
    await TestHelpers.joinCallInCurrentDM(whistler.page, true);
    await expect(
      whistler.page
        .locator('iframe[title="Element Call"]')
        .contentFrame()
        .getByRole("button", { name: "End call" }),
    ).toBeVisible();
    await expect
      .poll(() =>
        messages.some(
          (message) =>
            message.action === "io.letro.connection_state" &&
            message.data?.connected === true,
        ),
      )
      .toBe(true);
    const connection = messages.find(
      (message) =>
        message.action === "io.letro.connection_state" &&
        message.data?.connected === true,
    )!;
    expect(connection.data?.sequence).toBeGreaterThanOrEqual(0);
    const requestId = `call-status-${shape}`;
    await sendWidgetRequest(brooks.page, {
      action: "im.vector.hangup",
      widgetId: connection.widgetId,
      requestId,
      ...(shape === "omitted"
        ? {}
        : { data: shape === "null" ? null : { wait_for_leave: true } }),
    });
    await expect
      .poll(
        () =>
          messages.find((message) => message.requestId === requestId)?.response,
      )
      .toEqual(shape === "confirmed" ? { left: true } : {});
    if (shape === "confirmed") {
      const replyIndex = messages.findIndex((m) => m.requestId === requestId);
      const outcomes = messages.filter(
        (m) =>
          m.action === "send_event" &&
          m.data?.type === "org.letro.call.outcome",
      );
      expect(outcomes).toHaveLength(1);
      expect(messages.indexOf(outcomes[0])).toBeLessThan(replyIndex);
    }
    await expect(
      brooks.page.locator('iframe[title="Element Call"]'),
    ).not.toBeVisible();
    await expect(
      whistler.page.locator('iframe[title="Element Call"]'),
    ).not.toBeVisible();
  });
}
