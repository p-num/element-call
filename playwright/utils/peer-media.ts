/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type Frame } from "@playwright/test";

type SampleOperation = Awaited<
  ReturnType<ReturnType<typeof observeInboundTracks>["startSample"]>
>;
export type PeerMediaWindow = Awaited<SampleOperation["result"]>;

/** Samples decoded inbound tracks in a realm with one transmitting peer. Install before joining. */
export async function withPeerMedia(
  receiver: Frame,
  run: (
    sample: (
      milliseconds: number,
      afterFirstPoll?: () => Promise<void>,
    ) => Promise<PeerMediaWindow>,
  ) => Promise<void>,
): Promise<void> {
  const probe = await receiver.evaluateHandle(observeInboundTracks);
  try {
    await run(async (milliseconds, afterFirstPoll) => {
      if (!afterFirstPoll) {
        return probe.evaluate(
          async (p, duration) => (await p.startSample(duration)).result,
          milliseconds,
        );
      }

      const sample = await probe.evaluateHandle(
        async (p, duration) => p.startSample(duration, true),
        milliseconds,
      );
      let window: PeerMediaWindow;
      try {
        await afterFirstPoll();
        window = await sample.evaluate(async (s) => {
          s.actionFinished();
          return s.result;
        });
      } catch (error) {
        await sample
          .evaluate(async (s) => {
            s.cancel();
            await s.result;
          })
          .catch(() => {});
        await sample.dispose().catch(() => {});
        throw error;
      }
      await sample.dispose();
      return window;
    });
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
  await close();

  async function close(): Promise<void> {
    try {
      if (!receiver.isDetached()) await probe.evaluate(async (p) => p.close());
    } finally {
      await probe.dispose();
    }
  }
}

function observeInboundTracks() {
  const audio = new AudioContext();
  const silence = audio.createGain();
  silence.gain.value = 0;
  silence.connect(audio.destination);
  const taps = new Map<
    MediaStreamTrack,
    { read: () => number; close: () => void }
  >();
  const tracks = new WeakSet<MediaStreamTrack>();
  const peers = new WeakSet<RTCPeerConnection>();
  const listeners = new AbortController();
  const prototype = RTCPeerConnection.prototype;
  const setRemoteDescription = prototype.setRemoteDescription;
  const intercept = new Proxy(setRemoteDescription, {
    // oxlint-disable-next-line typescript/promise-function-async -- Preserve the browser's original signaling promise.
    apply(target, pc: RTCPeerConnection, args: [RTCSessionDescriptionInit]) {
      if (!peers.has(pc)) {
        peers.add(pc);
        pc.addEventListener("track", onTrack, {
          capture: true,
          signal: listeners.signal,
        });
      }
      return Reflect.apply(target, pc, args);
    },
  });
  prototype.setRemoteDescription = intercept;
  return {
    async startSample(milliseconds: number, waitForAction = false) {
      await audio.resume();
      if (waitForAction && taps.size === 0)
        throw new Error(
          "Receiver has no decoded track taps before sender action",
        );
      const startedAt = performance.now();
      const audioStart = audio.currentTime;
      let polls = 0;
      let audible = 0;
      let moving = 0;
      let peakRms = 0;
      let deadline = waitForAction ? Infinity : startedAt + milliseconds;
      let cancelled = false;
      let lastPollStart = poll();
      const firstPollEnd = performance.now();
      const result = finishSampling();
      // A tap can fail before Playwright awaits the result from the handle.
      void result.catch(() => {});
      return {
        result,
        actionFinished() {
          deadline = performance.now() + milliseconds;
        },
        cancel() {
          cancelled = true;
        },
      };

      async function finishSampling() {
        do {
          await new Promise<void>((resolve) => setTimeout(resolve, 25));
          if (cancelled) throw new Error("Peer sampling cancelled");
          if (!waitForAction && performance.now() >= deadline) break;
          lastPollStart = poll();
        } while (lastPollStart < deadline);
        return {
          startedAt,
          firstPollEnd,
          lastPollStart,
          endedAt: performance.now(),
          audioSeconds: audio.currentTime - audioStart,
          polls,
          audible,
          moving,
          peakRms,
          tracks: [...taps.keys()].map(({ kind, id, readyState }) => ({
            kind,
            id,
            readyState,
          })),
        };
      }

      function poll(): number {
        const start = performance.now();
        let rms = 0;
        let changed = 0;
        for (const [track, tap] of taps) {
          if (track.kind === "audio") rms = Math.max(rms, tap.read());
          else changed += tap.read();
        }
        peakRms = Math.max(peakRms, rms);
        if (rms > 0.01) audible++;
        moving += changed;
        polls++;
        return start;
      }
    },
    async close(): Promise<void> {
      listeners.abort();
      if (prototype.setRemoteDescription === intercept)
        prototype.setRemoteDescription = setRemoteDescription;
      for (const [track, tap] of taps) {
        tap.close();
        track.stop();
      }
      await audio.close();
    },
  };

  function onTrack({ track }: RTCTrackEvent): void {
    if (tracks.has(track)) return;
    tracks.add(track);
    // SDK mute and detach affect the original. Keep reading the decoded receiver.
    const clone = track.clone();
    clone.enabled = true;
    const stream = new MediaStream([clone]);
    taps.set(
      clone,
      clone.kind === "audio" ? audioTap(stream) : videoTap(stream),
    );
  }

  function audioTap(stream: MediaStream) {
    const input = audio.createMediaStreamSource(stream);
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    input.connect(analyser).connect(silence);
    const pcm = new Float32Array(analyser.fftSize);
    return {
      read(): number {
        analyser.getFloatTimeDomainData(pcm);
        return Math.sqrt(
          pcm.reduce((sum, value) => sum + value * value, 0) / pcm.length,
        );
      },
      close(): void {
        input.disconnect();
        analyser.disconnect();
      },
    };
  }

  function videoTap(stream: MediaStream) {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    void video.play();
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 24;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    let previous: Uint8ClampedArray | undefined;
    return {
      read(): number {
        if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return 0;
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const { data } = context.getImageData(
          0,
          0,
          canvas.width,
          canvas.height,
        );
        let lit = 0;
        let difference = 0;
        for (let i = 0; i < data.length; i += 4) {
          for (let c = i; c < i + 3; c++) {
            lit += data[c];
            difference += Math.abs(data[c] - (previous?.[c] ?? data[c]));
          }
        }
        previous = data;
        const channels = canvas.width * canvas.height * 3;
        return Number(lit / channels > 8 && difference / channels > 1);
      },
      close(): void {
        video.pause();
        video.srcObject = null;
      },
    };
  }
}
