/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import { handleHostHangup } from "./HostHangup";

describe("host-requested leave acknowledgement", () => {
  it("does not acknowledge before the participation confirms departure", async () => {
    const departure = Promise.withResolvers<boolean>();
    const participation = { leave: vi.fn(async () => departure.promise) };
    const reply = vi.fn();
    const pending = handleHostHangup(
      { data: { wait_for_leave: true }, reply },
      participation,
    );
    await Promise.resolve();
    expect(reply).not.toHaveBeenCalled();
    departure.resolve(true);
    await pending;
    expect(reply).toHaveBeenCalledExactlyOnceWith({ left: true });
  });

  it("stops media before requesting history and waits for the send", async () => {
    const departure = Promise.withResolvers<boolean>();
    const history = Promise.withResolvers<void>();
    const send = vi.fn(async () => history.promise);
    const reply = vi.fn();
    const leave = vi.fn(async () => departure.promise);
    const pending = handleHostHangup(
      { data: { wait_for_leave: true }, reply },
      { leave },
      send,
    );
    expect(leave).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    departure.resolve(true);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(reply).not.toHaveBeenCalled();
    history.resolve();
    await pending;
    expect(reply).toHaveBeenCalledExactlyOnceWith({ left: true });
  });

  it("replies after history rejects even if media was already gone", async () => {
    const reply = vi.fn();
    await handleHostHangup(
      { data: { wait_for_leave: true }, reply },
      { leave: vi.fn().mockResolvedValue(true) },
      vi.fn().mockRejectedValue(new Error("send failed")),
    );
    expect(reply).toHaveBeenCalledExactlyOnceWith({ left: true });
  });

  it("limits an unresponsive history send to two seconds", async () => {
    vi.useFakeTimers();
    try {
      const reply = vi.fn();
      const pending = handleHostHangup(
        { data: { wait_for_leave: true }, reply },
        { leave: vi.fn().mockResolvedValue(true) },
        async () => new Promise<never>(() => {}),
      );
      await vi.advanceTimersByTimeAsync(1999);
      expect(reply).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(reply).toHaveBeenCalledExactlyOnceWith({ left: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports an unconfirmed departure when leave rejects", async () => {
    const reply = vi.fn();
    await handleHostHangup(
      { data: { wait_for_leave: true }, reply },
      { leave: vi.fn().mockRejectedValue(new Error("leave failed")) },
    );
    expect(reply).toHaveBeenCalledExactlyOnceWith({ left: false });
  });

  it("does not authorize a switch after unconfirmed departure", async () => {
    const participation = { leave: vi.fn().mockResolvedValue(false) };
    const reply = vi.fn();
    await handleHostHangup(
      { data: { wait_for_leave: true }, reply },
      participation,
    );
    expect(reply).toHaveBeenCalledExactlyOnceWith({ left: false });
  });

  it.each([undefined, null, {}, { wait_for_leave: false }])(
    "preserves immediate legacy acknowledgements for %j",
    async (data) => {
      const participation = { leave: vi.fn() };
      const reply = vi.fn();
      const pending = handleHostHangup({ data, reply }, participation);
      expect(reply).toHaveBeenCalledExactlyOnceWith();
      expect(participation.leave).not.toHaveBeenCalled();
      await pending;
    },
  );
});
