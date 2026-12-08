/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { Page } from "@playwright/test";

export async function advertiseFirstMemberAsHeld(page: Page): Promise<void> {
  let senderDevice: string | undefined;
  await page.route(
    /\/(?:state\/org\.matrix\.msc3401\.call\.member|send\/org\.matrix\.msc4143\.rtc\.member)\//,
    async (route, request) => {
      if (request.method() !== "PUT") return route.fallback();
      const data = request.postDataJSON();
      if (!data) return route.fallback();
      const sticky = data.application?.type === "m.call";
      if (!sticky && data.application !== "m.call") return route.fallback();
      const device = sticky ? data.member?.device_id : data.device_id;
      if (typeof device !== "string") return route.fallback();
      senderDevice ??= device;
      if (device !== senderDevice) return route.fallback();
      const field = { "io.letro.call.interruption": "interrupted" };
      const held = sticky
        ? { ...data, application: { ...data.application, ...field } }
        : { ...data, ...field };
      return route.fallback({ postData: JSON.stringify(held) });
    },
  );
}
