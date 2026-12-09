/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, test, vi } from "vitest";
import { type WidgetApi, WidgetApiToWidgetAction } from "matrix-widget-api";
import EventEmitter from "events";

import { type Observable, Subject } from "rxjs";

import {
  createWidgetHostBridge,
  type HostBridge,
  nullHostBridge,
} from "./HostBridge";
import { ElementWidgetActions, type WidgetHelpers } from "./widget";
import { observeHostConnection } from "./state/CallViewModel/HostConnection";
import { handleHostHangup } from "./state/CallViewModel/HostHangup";

function mockWidget(api: Partial<WidgetApi>): WidgetHelpers {
  return {
    api: api as WidgetApi,
    lazyActions: new EventEmitter(),
    client: Promise.resolve(),
  } as unknown as WidgetHelpers;
}

/** A widget whose transport records what Element Call sends it. */
function mockTransport(): {
  send: ReturnType<typeof vi.fn>;
  reply: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
} {
  return {
    send: vi.fn().mockResolvedValue(undefined),
    reply: vi.fn(),
    stop: vi.fn(),
  };
}

describe("createWidgetHostBridge", () => {
  test("forwards remote call alert widget actions and replies with an empty payload", () => {
    const transport = mockTransport();
    const widget = mockWidget({ transport } as unknown as Partial<WidgetApi>);
    const bridge = createWidgetHostBridge(widget);
    const received: unknown[] = [];
    const sub = bridge.remoteAlert$!.subscribe((req) => {
      received.push(req.data);
      req.reply();
    });
    const detail = {
      action: ElementWidgetActions.RemoteCallAlert,
      data: { room_id: "!room:example.org", event_id: "$notif1" },
    };
    widget.lazyActions.emit(
      ElementWidgetActions.RemoteCallAlert,
      new CustomEvent(ElementWidgetActions.RemoteCallAlert, { detail }),
    );
    expect(received).toEqual([
      { room_id: "!room:example.org", event_id: "$notif1" },
    ]);
    expect(transport.reply).toHaveBeenCalledWith(detail, {});
    sub.unsubscribe();
  });
  test("keeps unsupported host telemetry rejection visible to the negotiated caller", async () => {
    const transport = mockTransport();
    const unsupported = new Error("unsupported custom action");
    transport.send.mockRejectedValue(unsupported);
    const bridge = createWidgetHostBridge(mockWidget({ transport } as never));
    await expect(
      bridge.notifyCallTelemetry!({
        phase: "initiation",
        componentAttemptId: "12345678-1234-4234-8234-123456789abc",
      }),
    ).rejects.toBe(unsupported);
    expect(transport.send).toHaveBeenCalledOnce();
  });
  test("validates and projects the hostAttemptId acknowledgement without exposing response extras", async () => {
    const hostAttemptId = "abcdef01-1234-4234-8234-123456789abc";
    const componentAttemptId = "12345678-1234-4234-8234-123456789abc";
    const transport = mockTransport();
    transport.send
      .mockResolvedValueOnce({ hostAttemptId, token: "private-token" })
      .mockResolvedValueOnce({ hostAttemptId: "private-raw-room" })
      .mockResolvedValueOnce(undefined);
    const bridge = createWidgetHostBridge(
      mockWidget({ transport } as unknown as Partial<WidgetApi>),
    );
    expect(
      await bridge.notifyCallTelemetry!({
        phase: "initiation",
        componentAttemptId,
      }),
    ).toEqual({ hostAttemptId });
    expect(
      await bridge.notifyCallTelemetry!({
        phase: "connected",
        componentAttemptId,
      }),
    ).toBeUndefined();
    expect(
      await bridge.notifyCallTelemetry!({
        phase: "terminated",
        reason: "left",
        componentAttemptId,
      }),
    ).toBeUndefined();
  });
  test("reports only closed telemetry data using a separate monotonic widget sequence", async () => {
    const transport = mockTransport();
    const bridge = createWidgetHostBridge(
      mockWidget({ transport } as unknown as Partial<WidgetApi>),
    );
    const componentAttemptId = "12345678-1234-4234-8234-123456789abc";
    await bridge.notifyCallTelemetry!({
      phase: "initiation",
      componentAttemptId,
    });
    await bridge.notifyConnectionState!({ connected: true });
    await bridge.notifyCallTelemetry!({
      phase: "connected",
      componentAttemptId,
      token: "secret",
    } as never);
    await bridge.notifyCallTelemetry!({
      phase: "terminated",
      reason: "left",
      componentAttemptId,
    });
    expect(
      transport.send.mock.calls.filter(
        ([action]) => action === ElementWidgetActions.CallTelemetry,
      ),
    ).toEqual([
      [
        "io.letro.call_telemetry",
        {
          schemaVersion: 1,
          sequence: 1,
          phase: "initiation",
          componentAttemptId,
        },
      ],
      [
        "io.letro.call_telemetry",
        {
          schemaVersion: 1,
          sequence: 2,
          phase: "connected",
          componentAttemptId,
        },
      ],
      [
        "io.letro.call_telemetry",
        {
          schemaVersion: 1,
          sequence: 3,
          phase: "terminated",
          reason: "left",
          componentAttemptId,
        },
      ],
    ]);
    await bridge.notifyCallTelemetry!({
      phase: "secret-server-text",
      componentAttemptId,
    } as never);
    await bridge.notifyCallTelemetry!({
      phase: "failed",
      reason: "secret-server-text",
      componentAttemptId,
    } as never);
    await bridge.notifyCallTelemetry!({
      phase: "failed",
      componentAttemptId: "raw-room-id",
    } as never);
    expect(transport.send).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(transport.send.mock.calls)).not.toContain("secret");
  });

  test("accepts native attribution from the lifecycle reply and drops response extras", async () => {
    const transport = mockTransport();
    const hostAttemptId = "abcdef01-1234-4234-8234-123456789abc";
    const report = {
      phase: "firstRemoteAudio" as const,
      componentAttemptId: "12345678-1234-4234-8234-123456789abc",
    };
    transport.send
      .mockResolvedValueOnce({
        hostAttemptId,
        hostPlatform: "ios",
        hostAppVersion: "1.3.20",
        hostAppBuild: "86",
        roomId: "private-room",
      })
      .mockResolvedValueOnce({
        hostAttemptId,
        hostPlatform: "ios",
        hostAppVersion: "1.3.20",
        hostAppBuild: "private-build",
      });
    const bridge = createWidgetHostBridge(
      mockWidget({ transport } as unknown as Partial<WidgetApi>),
    );
    expect(await bridge.notifyCallTelemetry!(report)).toEqual({
      hostAttemptId,
      host: { platform: "ios", version: "1.3.20", build: "86" },
    });
    expect(await bridge.notifyCallTelemetry!(report)).toEqual({
      hostAttemptId,
    });
  });

  describe("telling the host what Element Call is doing", () => {
    test("asks to be kept on screen, and to stop being", async () => {
      const setAlwaysOnScreen = vi.fn().mockResolvedValue(true);
      const bridge = createWidgetHostBridge(mockWidget({ setAlwaysOnScreen }));

      await bridge.setAlwaysOnScreen(true);
      await bridge.setAlwaysOnScreen(false);

      expect(setAlwaysOnScreen).toHaveBeenNthCalledWith(1, true);
      expect(setAlwaysOnScreen).toHaveBeenNthCalledWith(2, false);
    });

    test("reports that it has loaded", async () => {
      const sendContentLoaded = vi.fn().mockResolvedValue(undefined);
      const bridge = createWidgetHostBridge(mockWidget({ sendContentLoaded }));

      await bridge.contentLoaded();

      expect(sendContentLoaded).toHaveBeenCalledOnce();
    });

    test.each([
      ["notifyJoined", ElementWidgetActions.JoinCall, {}],
      ["notifyHungUp", ElementWidgetActions.HangupCall, {}],
    ] as const)("sends %s as %s", async (method, action, payload) => {
      const transport = mockTransport();
      const bridge = createWidgetHostBridge(mockWidget({ transport } as never));

      await bridge[method]();

      expect(transport.send).toHaveBeenCalledWith(action, payload);
    });

    test("sends local connection state separately from join intent", async () => {
      const transport = mockTransport();
      const bridge = createWidgetHostBridge(mockWidget({ transport } as never));
      await bridge.notifyConnectionState?.({ connected: true });
      expect(transport.send).toHaveBeenCalledWith(
        ElementWidgetActions.ConnectionState,
        { connected: true, sequence: 0 },
      );
    });

    test("keeps connection reports ordered across recovery observation scopes", () => {
      const transport = mockTransport();
      const bridge = createWidgetHostBridge(mockWidget({ transport } as never));
      const first = new Subject<boolean>();
      const subscription = observeHostConnection(
        first,
        bridge.notifyConnectionState,
      );
      first.next(false);
      first.next(true);
      subscription.unsubscribe();
      const retry = new Subject<boolean>();
      const recovered = observeHostConnection(
        retry,
        bridge.notifyConnectionState,
      );
      retry.next(false);
      retry.next(true);
      first.next(false);
      recovered.unsubscribe();
      expect(transport.send.mock.calls).toEqual([
        [
          ElementWidgetActions.ConnectionState,
          { connected: false, sequence: 0 },
        ],
        [
          ElementWidgetActions.ConnectionState,
          { connected: true, sequence: 1 },
        ],
        [
          ElementWidgetActions.ConnectionState,
          { connected: false, sequence: 2 },
        ],
        [
          ElementWidgetActions.ConnectionState,
          { connected: true, sequence: 3 },
        ],
      ]);
    });

    test("sends the mute state the host needs to mirror", async () => {
      const transport = mockTransport();
      const bridge = createWidgetHostBridge(mockWidget({ transport } as never));

      await bridge.notifyDeviceMute({
        audio_enabled: true,
        video_enabled: false,
      });

      expect(transport.send).toHaveBeenCalledWith(
        ElementWidgetActions.DeviceMute,
        { audio_enabled: true, video_enabled: false },
      );
    });
  });

  describe("relaying what the host asks for", () => {
    /** Emits a widget action the way widget.ts does, and returns the event. */
    function askHost(
      widget: WidgetHelpers,
      action: string,
      data: unknown,
    ): CustomEvent {
      const ev = new CustomEvent(action, { detail: { action, data } });
      widget.lazyActions.emit(action, ev);
      return ev;
    }

    // Selectors rather than keys, so each stream keeps its own request type
    const inboundStreams: [
      name: string,
      select: (bridge: HostBridge) => Observable<{ data: unknown }>,
      action: string,
    ][] = [
      [
        "themeChange$",
        (bridge) => bridge.themeChange$,
        WidgetApiToWidgetAction.ThemeChange,
      ],
      ["join$", (bridge) => bridge.join$, ElementWidgetActions.JoinCall],
      ["hangUp$", (bridge) => bridge.hangUp$, ElementWidgetActions.HangupCall],
      [
        "deviceMute$",
        (bridge) => bridge.deviceMute$,
        ElementWidgetActions.DeviceMute,
      ],
    ];

    test.each(inboundStreams)(
      "surfaces %s with the host's data",
      (_name, select, action) => {
        const widget = mockWidget({ transport: mockTransport() } as never);
        const bridge = createWidgetHostBridge(widget);
        const seen: unknown[] = [];
        select(bridge).subscribe((request) => seen.push(request.data));

        askHost(widget, action, { some: "payload" });

        expect(seen).toEqual([{ some: "payload" }]);
      },
    );

    test("replies to the host against the request it made", () => {
      const transport = mockTransport();
      const widget = mockWidget({ transport } as never);
      const bridge = createWidgetHostBridge(widget);
      bridge.deviceMute$.subscribe((request) =>
        request.reply({ audio_enabled: false, video_enabled: true }),
      );

      const ev = askHost(widget, ElementWidgetActions.DeviceMute, {
        audio_enabled: false,
      });

      expect(transport.reply).toHaveBeenCalledWith(ev.detail, {
        audio_enabled: false,
        video_enabled: true,
      });
    });

    test("still replies when there is nothing to say", () => {
      const transport = mockTransport();
      const widget = mockWidget({ transport } as never);
      const bridge = createWidgetHostBridge(widget);
      bridge.hangUp$.subscribe((request) => request.reply());

      const ev = askHost(widget, ElementWidgetActions.HangupCall, {});

      // The widget API requires an answer, so an empty reply becomes {}
      expect(transport.reply).toHaveBeenCalledWith(ev.detail, {});
    });

    test.each(["omitted", "null", "empty"] as const)(
      "processes a legacy Android hangup with %s data",
      async (shape) => {
        const transport = mockTransport();
        const widget = mockWidget({ transport } as never);
        const bridge = createWidgetHostBridge(widget);
        const participation = { leave: vi.fn().mockResolvedValue(true) };
        let handled: Promise<void> | undefined;
        bridge.hangUp$.subscribe((request) => {
          handled = handleHostHangup(request, participation);
        });
        const request = {
          action: ElementWidgetActions.HangupCall,
          ...(shape === "omitted"
            ? {}
            : { data: shape === "null" ? null : {} }),
        };
        widget.lazyActions.emit(
          ElementWidgetActions.HangupCall,
          new CustomEvent(ElementWidgetActions.HangupCall, { detail: request }),
        );
        expect(transport.reply).toHaveBeenCalledExactlyOnceWith(request, {});
        expect(participation.leave).not.toHaveBeenCalled();
        await handled;
      },
    );

    test("preserves request correlation while waiting for confirmed leave", async () => {
      const transport = mockTransport();
      const widget = mockWidget({ transport } as never);
      const bridge = createWidgetHostBridge(widget);
      const departure = Promise.withResolvers<boolean>();
      const participation = { leave: vi.fn(async () => departure.promise) };
      const pending: Promise<void>[] = [];
      bridge.hangUp$.subscribe((request) => {
        pending.push(handleHostHangup(request, participation));
      });
      const requests = ["first", "second"].map((requestId) => ({
        action: ElementWidgetActions.HangupCall,
        data: { wait_for_leave: true },
        requestId,
      }));
      for (const request of requests) {
        widget.lazyActions.emit(
          ElementWidgetActions.HangupCall,
          new CustomEvent(ElementWidgetActions.HangupCall, { detail: request }),
        );
      }
      expect(transport.reply).not.toHaveBeenCalled();
      departure.resolve(true);
      await Promise.all(pending);
      expect(transport.reply).toHaveBeenNthCalledWith(1, requests[0], {
        left: true,
      });
      expect(transport.reply).toHaveBeenNthCalledWith(2, requests[1], {
        left: true,
      });
    });

    test("stops listening once unsubscribed", () => {
      const widget = mockWidget({ transport: mockTransport() } as never);
      const bridge = createWidgetHostBridge(widget);
      const seen: unknown[] = [];
      const subscription = bridge.hangUp$.subscribe((r) => seen.push(r.data));

      subscription.unsubscribe();
      askHost(widget, ElementWidgetActions.HangupCall, {});

      expect(seen).toEqual([]);
    });
  });

  describe("downloadMedia", () => {
    const mxcUri = "mxc://example.org/alice-avatar";

    test("passes a Blob through unchanged", async () => {
      const file = new Blob([]);
      const bridge = createWidgetHostBridge(
        mockWidget({ downloadFile: vi.fn().mockResolvedValue({ file }) }),
      );

      await expect(bridge.downloadMedia!(mxcUri)).resolves.toBe(file);
    });

    test("decodes a base64 string into a Blob", async () => {
      const bridge = createWidgetHostBridge(
        mockWidget({
          // "hello" in base64
          downloadFile: vi.fn().mockResolvedValue({ file: "aGVsbG8=" }),
        }),
      );

      const blob = await bridge.downloadMedia!(mxcUri);

      expect(blob).toBeInstanceOf(Blob);
      // The five decoded bytes, rather than the eight characters of base64 —
      // which is what we'd get if the string were stored verbatim.
      expect(blob.size).toBe(5);
    });

    test("rejects a file format it does not understand", async () => {
      const bridge = createWidgetHostBridge(
        mockWidget({ downloadFile: vi.fn().mockResolvedValue({ file: 42 }) }),
      );

      await expect(bridge.downloadMedia!(mxcUri)).rejects.toThrow(
        "Downloaded file format is not supported",
      );
    });
  });

  describe("close", () => {
    test("asks the host to close, then stops the transport", async () => {
      const transport = {
        send: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn(),
      };
      const bridge = createWidgetHostBridge(mockWidget({ transport } as never));

      await bridge.close!();

      expect(transport.send).toHaveBeenCalledWith(
        ElementWidgetActions.Close,
        {},
      );
      expect(transport.stop).toHaveBeenCalledOnce();
    });

    test("stops the transport even when the host refuses to close", async () => {
      const transport = {
        send: vi.fn().mockRejectedValue(new Error("no")),
        stop: vi.fn(),
      };
      const bridge = createWidgetHostBridge(mockWidget({ transport } as never));

      // Leaving the messaging live would leave the close affordance dead
      await expect(bridge.close!()).rejects.toThrow("no");
      expect(transport.stop).toHaveBeenCalledOnce();
    });
  });

  test("does not offer profile changes, since the host signed the user in", () => {
    const bridge = createWidgetHostBridge(mockWidget({}));
    expect(bridge.supportsProfileChanges).toBe(false);
  });

  test("allows joining unmuted on the intent, since the host asked for the call", () => {
    const bridge = createWidgetHostBridge(mockWidget({}));
    expect(bridge.allowJoinUnmutedViaIntent).toBe(true);
  });

  describe("supportsReactions", () => {
    const capabilities = [
      "org.matrix.msc2762.send.event:m.reaction",
      "org.matrix.msc2762.send.event:m.room.redaction",
      "org.matrix.msc2762.receive.event:m.reaction",
      "org.matrix.msc2762.receive.event:m.room.redaction",
    ];

    test("is true when the host grants every reaction capability", () => {
      const bridge = createWidgetHostBridge(
        mockWidget({ hasCapability: () => true }),
      );

      expect(bridge.supportsReactions).toBe(true);
    });

    test.each(capabilities)("is false without %s", (missing) => {
      const bridge = createWidgetHostBridge(
        mockWidget({ hasCapability: (c) => c !== missing }),
      );

      expect(bridge.supportsReactions).toBe(false);
    });
  });
});

describe("nullHostBridge", () => {
  test("offers no way to close, so the interface falls back to navigation", () => {
    expect(nullHostBridge.close).toBeUndefined();
  });

  test("supports profile changes, since Element Call signed the user in itself", () => {
    expect(nullHostBridge.supportsProfileChanges).toBe(true);
  });

  test("offers no media download, so Element Call uses its own client", () => {
    expect(nullHostBridge.downloadMedia).toBeUndefined();
  });

  test("supports reactions, since nothing is mediating its homeserver access", () => {
    expect(nullHostBridge.supportsReactions).toBe(true);
  });

  test("does not allow joining unmuted on the intent, since nobody vouched for it", () => {
    expect(nullHostBridge.allowJoinUnmutedViaIntent).toBe(false);
  });
});
