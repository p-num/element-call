/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type Page } from "@playwright/test";

type Payload = {
  type?: string;
  wait_for_leave?: boolean;
  connected?: boolean;
  sequence?: number;
  left?: boolean;
  audio_enabled?: boolean;
  video_enabled?: boolean;
};
interface WidgetMessage {
  api: "fromWidget" | "toWidget";
  action: string;
  widgetId: string;
  requestId: string;
  data?: Payload | null;
  response?: Payload;
}

declare global {
  interface Window {
    recordCallStatusMessage: (message: WidgetMessage) => Promise<void>;
  }
}

export async function recordWidgetMessages(
  page: Page,
  actions: string[],
): Promise<WidgetMessage[]> {
  const messages: WidgetMessage[] = [];
  await page.exposeFunction(
    "recordCallStatusMessage",
    (message: WidgetMessage) => {
      messages.push(message);
    },
  );
  await page.evaluate((actions) => {
    window.addEventListener("message", (event: MessageEvent<WidgetMessage>) => {
      const message = event.data;
      if (!message?.widgetId || !actions.includes(message.action)) return;
      const frame = document.querySelector<HTMLIFrameElement>(
        'iframe[title="Element Call"]',
      );
      if (
        frame &&
        event.source === frame.contentWindow &&
        event.origin === new URL(frame.src).origin
      ) {
        void window.recordCallStatusMessage(message);
      }
    });
  }, actions);
  return messages;
}

export async function sendWidgetRequest(
  page: Page,
  request: Omit<WidgetMessage, "api" | "response">,
): Promise<void> {
  await page
    .locator('iframe[title="Element Call"]')
    .evaluate((frame: HTMLIFrameElement, request) => {
      if (!frame.contentWindow) throw new Error("The call widget is detached");
      frame.contentWindow.postMessage(
        { api: "toWidget", ...request },
        new URL(frame.src).origin,
      );
    }, request);
}
