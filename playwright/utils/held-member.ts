/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { createHmac } from "node:crypto";
import {
  expect,
  type Page,
  type Request,
  type Response,
} from "@playwright/test";

/** Receiver-only control. The local SFU supplies a retained status without changing sender media. */
export function advertiseFirstMemberAsHeld(page: Page): {
  published: Promise<void>;
} {
  const membership = Promise.withResolvers<{
    memberId: string;
    legacyJoinId: string | null;
  }>();
  const token = Promise.withResolvers<{ room: string; identity: string }>();
  const request = (request: Request): void => {
    if (
      request.method() !== "PUT" ||
      !/\/(?:state\/org\.matrix\.msc3401\.call\.member|send\/org\.matrix\.msc4143\.rtc\.member)\//.test(
        request.url(),
      )
    )
      return;
    const data: unknown = request.postDataJSON();
    if (!isRecord(data)) return;
    if (
      isRecord(data.application) &&
      data.application.type === "m.call" &&
      isRecord(data.member) &&
      typeof data.member.id === "string"
    )
      membership.resolve({ memberId: data.member.id, legacyJoinId: null });
    else if (
      data.application === "m.call" &&
      typeof data.membershipID === "string"
    )
      membership.resolve({
        memberId: data.membershipID,
        legacyJoinId:
          typeof data["io.letro.call.join_id"] === "string"
            ? data["io.letro.call.join_id"]
            : null,
      });
  };
  page.on("request", request);
  const response = async (response: Response): Promise<void> => {
    if (
      !/\/(?:sfu\/get|get_token)$/.test(new URL(response.url()).pathname) ||
      !response.ok()
    )
      return;
    try {
      const data: unknown = await response.json();
      if (!isRecord(data) || typeof data.jwt !== "string") return;
      const payload: unknown = JSON.parse(
        Buffer.from(data.jwt.split(".")[1], "base64url").toString(),
      );
      if (
        isRecord(payload) &&
        typeof payload.sub === "string" &&
        isRecord(payload.video) &&
        payload.video.canPublish === true &&
        typeof payload.video.room === "string"
      )
        token.resolve({ room: payload.video.room, identity: payload.sub });
    } catch {
      /* A non-token response is not a publisher. */
    }
  };
  page.on("response", response);
  const published = Promise.all([membership.promise, token.promise])
    .then(async ([member, publisher]) => {
      const now = Math.floor(Date.now() / 1000);
      const header = Buffer.from(
        JSON.stringify({ alg: "HS256", typ: "JWT" }),
      ).toString("base64url");
      const body = Buffer.from(
        JSON.stringify({
          iss: "devkey",
          nbf: now - 5,
          exp: now + 120,
          video: { roomAdmin: true, room: publisher.room },
        }),
      ).toString("base64url");
      // These are the checked-in development fixture's key and loopback SFU, never a deployment.
      const signature = createHmac("sha256", "secret")
        .update(`${header}.${body}`)
        .digest("base64url");
      const headers = {
        Authorization: `Bearer ${header}.${body}.${signature}`,
      };
      let sid: string | undefined;
      await expect
        .poll(
          async () => {
            const result = await page.request.post(
              "http://127.0.0.1:7880/twirp/livekit.RoomService/GetParticipant",
              {
                headers,
                data: { room: publisher.room, identity: publisher.identity },
              },
            );
            if (!result.ok()) return false;
            const info: unknown = await result.json();
            if (isRecord(info) && typeof info.sid === "string") sid = info.sid;
            return sid !== undefined;
          },
          { timeout: 60_000 },
        )
        .toBe(true);
      if (sid === undefined)
        throw new Error("The local publisher has no participant SID");
      const snapshot = {
        ...member,
        publisherSid: sid,
        sequence: 1,
        kind: "interrupted",
      };
      const result = await page.request.post(
        "http://127.0.0.1:7880/twirp/livekit.RoomService/UpdateParticipant",
        {
          headers,
          data: {
            room: publisher.room,
            identity: publisher.identity,
            attributes: {
              [`io.letro.call.interruption.${sid}.1`]: JSON.stringify(snapshot),
            },
          },
        },
      );
      expect(result.ok()).toBe(true);
    })
    .finally(() => {
      page.off("request", request);
      page.off("response", response);
    });
  return { published };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
