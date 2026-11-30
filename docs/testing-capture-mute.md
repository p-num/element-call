# Check a late capture at the receiving peer

Run these regressions when changing capture mute policy or its SDK and host adapters.
They use real local Synapse and LiveKit services, Chromium capture devices, and the
generated Bend policy imported by the renderer.

## Start the local services

Use the repository's development configuration and TLS trust setup. Start the
backend from the repository root.

```sh
pnpm backend-playwright
```

Run Playwright locally with one worker. The existing configuration starts the
standalone, component, and SDK development servers when they are absent.

```sh
PLAYWRIGHT_JSON_OUTPUT_FILE=/absolute/path/late-publication.json \
  pnpm exec playwright test \
  playwright/late-publication.spec.ts \
  playwright/widget/late-publication.spec.ts \
  playwright/component/late-publication.spec.ts \
  --project chromium --workers=1 --reporter=list,json
```

The six cases must pass. Each case attaches `peer-media-windows` as JSON. Retain
that attachment and the tested Git revision with the result. The JSON reporter
stores attachment bodies as base64.

## Check the controls and Off windows

For each source, confirm these observations in the attachment.

1. The sender initially delivers audible synthetic audio and moving video.
2. For a renderer-issued request, the sender rejoins with the tested source Off
   and the other source active. The standalone camera case instead starts an
   SDK-owned camera-only join, as described in the entry-point table below.
3. One real capture waits before reaching LiveKit. The sender accepts Off.
4. The late track reaches LiveKit, but its earlier enable receipt remains held.
5. After the recorded negotiation interval, the two-second Off window has zero
   audible polls for microphone or zero moving frames for camera. The other
   source remains active, and the receiving audio clock advances.
6. The test awaits a completed receiver decoded-track poll before releasing the
   sender's stale enable receipt. The receiver keeps polling for at least one
   second after release acknowledgement.
   The normalized sender timestamp lies strictly between the first poll's end
   and the last poll's start. Every sampled poll retains the same quiet result.
   The sender switch stays Off. Widget and component acknowledgements and
   notifications retain the accepted Off.
7. A fresh On restores audible audio and moving video through the same peer.

The test also requires the actual publication to be muted and its captured native
track to be disabled before releasing the old receipt. Renderer-issued requests
keep the switch busy until their outstanding writes drain.

The footer stories show each Off control while it is busy.

![Microphone Off while an earlier request drains](images/capture-mute/audio-off-while-busy.png)

![Camera Off while an earlier request drains](images/capture-mute/video-off-while-busy.png)

## Interpret each entry point

| Entry point                     | Publication and Off input                                                                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standalone microphone           | Renderer microphone request, followed by push-to-talk release.                                                                                                                              |
| Standalone camera               | SDK-owned initial camera-only publication, followed by the available camera switch. The microphone is enabled while camera capture is held to provide the peer control.                     |
| Widget microphone and camera    | Renderer request, followed by an absolute Off through the real widget message transport. Replies correlate the widget and request identifiers.                                              |
| Component microphone and camera | Renderer request, followed by the public component handle. Both components share one page. The receiving component's sources stay Off so every observed media source belongs to the sender. |

The component development host provides **Mute** and **Stop camera** buttons for
the existing `setDeviceMute` handle. These buttons are test host controls.

## Respect the observation limits

These are Chromium tests. The synthetic microphone is a generated WAV capture
device. An audio analyser samples decoded inbound PCM. Video sampling requires
nonblack changing pixels. Receiver track clones stay enabled so the application's
mute display or detached media elements cannot conceal incoming decoded media.

The capture gate holds a real single-source `getUserMedia` result. A temporary
sender-realm wrapper then holds only LiveKit's singleton publication result whose
native track matches that capture. It restores native methods on completion and
cleanup. This seam depends on the pinned LiveKit publication ordering. A missing
match fails the test. It does not replace policy decisions, SDK outcomes, or host
replies.

The recorded negotiation and initial drain intervals are outside the quiet-window
assertion. A packet already sent before mute can remain buffered. These tests do
not establish silence before the renderer receives an actuator. SDK-owned
initial and reconnect work has no paired renderer completion ticket. The
standalone camera case checks the observable initial-publication path but does
not add that missing SDK guarantee.

Decoded synthetic media does not establish physical speaker output, iOS WebKit
behavior, or WhatsApp, FaceTime, and cellular interruption recovery. Letro issue
[#445](https://github.com/p-num/element-x-ios/issues/445) owns that device QA.
