/*
Copyright 2025 New Vector Ltd.
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type AudioMediaTrack,
  type MediaSource,
  type RemoteRTCMember,
} from "@element-hq/matrixrtc-sdk";
import { type FC, useEffect, useMemo, useState } from "react";

import { useEarpieceAudioConfig } from "../MediaDevicesContext";
import { useBehavior } from "../useBehavior";
import * as controls from "../controls";
import { useRootElement } from "../RootElementContext";

export interface MemberAudioRendererProps {
  /** The remote members whose audio should be heard; never the local one. */
  members: RemoteRTCMember[];
  /**
   * If set to `true`, mutes every audio track.
   * @remarks
   * If set to `true`, the server will stop sending audio track data to the client.
   */
  muted?: boolean;
}

/**
 * Plays every remote member's microphone and screen share audio, one audio
 * element per track. Only members of the session reach here, so anything
 * else that publishes on the transport stays inaudible.
 *
 * It also takes care of the earpiece audio configuration for iOS devices.
 * This is done by using the WebAudio API to create a stereo pan effect that
 * mimics the earpiece audio.
 */
export const MemberAudioRenderer: FC<MemberAudioRendererProps> = ({
  members,
  muted,
}) => {
  const ownerDocument = useRootElement().ownerDocument;
  const { pan: stereoPan, volume: volumeFactor } = useEarpieceAudioConfig();
  const shouldUseAudioContext = stereoPan !== 0;

  // WebKit can interrupt handset audio on lock when the session type is auto.
  useEffect(() => {
    if (shouldUseAudioContext) return acquireHandsetSession(ownerDocument);
  }, [ownerDocument, shouldUseAudioContext]);

  // initialize the potentially used audio context.
  const [audioContext, setAudioContext] = useState<AudioContext | undefined>(
    undefined,
  );
  useEffect(() => {
    const ctx = new AudioContext();
    setAudioContext(ctx);
    return (): void => {
      void ctx.close();
    };
  }, [ownerDocument]);
  const plugins = useMemo(
    () => ({
      context: shouldUseAudioContext ? audioContext : undefined,
      pan: stereoPan,
      volume: volumeFactor,
    }),
    [shouldUseAudioContext, audioContext, stereoPan, volumeFactor],
  );

  return (
    // We add all audio elements into one <div> for the browser developer tool experience/tidyness.
    <div style={{ display: "none" }}>
      {members.map((member) => (
        <MemberAudio
          key={member.memberId}
          tracks$={member.tracks$}
          muted={muted}
          plugins={plugins}
        />
      ))}
    </div>
  );
};

const handsetSessions = new WeakMap<object, { users: number }>();

function acquireHandsetSession(
  ownerDocument: Document,
): (() => void) | undefined {
  try {
    const host = ownerDocument.defaultView?.navigator;
    if (!host || !("audioSession" in host)) return;
    const session = host.audioSession;
    if (!session || typeof session !== "object" || !("type" in session)) return;

    const lease = handsetSessions.get(session) ?? { users: 0 };
    if (lease.users === 0) {
      if (session.type !== "auto") return;
      session.type = "play-and-record";
      if (session.type !== "play-and-record") return;
      handsetSessions.set(session, lease);
    }
    lease.users++;

    return (): void => {
      lease.users--;
      if (lease.users !== 0) return;
      handsetSessions.delete(session);
      try {
        if (session.type === "play-and-record") session.type = "auto";
      } catch {
        // The document may already be gone during teardown.
      }
    };
  } catch {
    // Web Audio still works in the foreground if the request is denied.
    return;
  }
}

interface AudioPlugins {
  context: AudioContext | undefined;
  pan: number;
  volume: number;
}

/** The sources a call plays; anything published without one stays silent. */
const playedSources = new Set<MediaSource>(["microphone", "screenShareAudio"]);

/** One member's audio tracks; nothing while its media has not arrived. */
const MemberAudio: FC<{
  tracks$: RemoteRTCMember["tracks$"];
  muted?: boolean;
  plugins: AudioPlugins;
}> = ({ tracks$, muted, plugins }) => {
  const tracks = useBehavior(tracks$) ?? [];
  if (muted) return null;
  return tracks
    .filter(
      (track): track is AudioMediaTrack =>
        track.kind === "audio" && playedSources.has(track.source),
    )
    .map((track) => (
      <TrackAudio
        key={track.id}
        track={track}
        muted={muted}
        plugins={plugins}
      />
    ));
};

/**
 * One audio element, handed to the SDK to play on. The Web Audio graph for the
 * earpiece is applied before the element so that playback starts through it.
 */
const TrackAudio: FC<{
  track: AudioMediaTrack;
  muted?: boolean;
  plugins: AudioPlugins;
}> = ({ track, muted, plugins }) => {
  const [element, setElement] = useState<HTMLAudioElement | null>(null);
  const nodes = useMemo(
    () =>
      plugins.context
        ? {
            gain: plugins.context.createGain(),
            pan: plugins.context.createStereoPanner(),
          }
        : undefined,
    [plugins.context],
  );
  useEffect(() => {
    if (nodes) {
      nodes.pan.pan.value = plugins.pan;
      nodes.gain.gain.value = plugins.volume;
    }
  }, [nodes, plugins.pan, plugins.volume]);
  useEffect(() => {
    track.setAudioContext(
      plugins.context,
      nodes ? [nodes.gain, nodes.pan] : [],
    );
  }, [track, plugins.context, nodes]);
  useEffect(() => {
    if (element === null) return;
    track.attach(element);
    controls.setPlaybackStarted();
    return (): void => track.detach(element);
  }, [track, element]);
  // A live microphone has no captions to offer
  // eslint-disable-next-line jsx-a11y/media-has-caption
  return <audio ref={setElement} muted={muted} data-testid="audio" />;
};
