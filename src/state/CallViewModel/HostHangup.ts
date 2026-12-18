/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type RTCParticipation } from "@element-hq/matrixrtc-sdk";

import {
  type HangupReply,
  type HangupRequest,
  type HostBridge,
  type HostRequest,
} from "../../HostBridge";
import { waitForCallCleanup } from "./CallCleanup";

/** Keep the host transport open until this request has its departure result. */
export async function handleHostHangup(
  request: HostRequest<HangupRequest, HangupReply | void>,
  participation: Pick<RTCParticipation, "leave">,
  requestHistory?: () => Promise<unknown>,
): Promise<void> {
  if (request.data?.wait_for_leave !== true) {
    request.reply();
    return;
  }
  const left = await leaveParticipation(participation);
  if (requestHistory) {
    await waitForCallCleanup([], 0, Promise.resolve().then(requestHistory));
  }
  request.reply({ left });
}

export async function leaveParticipation(
  participation: Pick<RTCParticipation, "leave">,
): Promise<boolean> {
  try {
    return await participation.leave();
  } catch {
    // A failed leave must not authorize the host to switch calls.
    return false;
  }
}

export function listenForLateHangups(
  hostBridge: HostBridge,
  departure: Promise<boolean>,
  history?: Promise<unknown>,
): () => void {
  const participation = { leave: async () => departure };
  const requestHistory = history ? async () => history : undefined;
  const subscription = hostBridge.hangUp$.subscribe((request) => {
    void handleHostHangup(request, participation, requestHistory);
  });
  return () => subscription.unsubscribe();
}
