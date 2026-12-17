/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { type PipPosition } from "../state/layout-types";

/** Distance in CSS pixels from an edge within which the PiP box magnetically snaps flush. */
export const PIP_EDGE_MAGNET_PX = 24;

/** Minimum release speed (px/ms) treated as a flick gesture. */
export const PIP_FLICK_SPEED_PX_PER_MS = 0.45;

/** Minimum single-axis release velocity (px/ms) for a flick to snap that axis to its edge. */
export const PIP_FLICK_AXIS_VELOCITY_PX_PER_MS = 0.25;

/** Lookahead projection (ms) applied to non-snapped axes during a flick. */
export const PIP_FLICK_PROJECTION_MS = 160;

export interface PipDropInput {
  x: number;
  y: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  vx?: number;
  vy?: number;
}

function clamp(value: number, min: number, max: number): number {
  if (max <= min) return min;
  return Math.min(max, Math.max(min, value));
}

function magnetizeAxis(
  pos: number,
  min: number,
  max: number,
  fallbackRatio: number,
): number {
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return fallbackRatio;
  const clamped = clamp(pos, min, max);
  if (clamped - min <= PIP_EDGE_MAGNET_PX) return 0;
  if (max - clamped <= PIP_EDGE_MAGNET_PX) return 1;
  return (clamped - min) / span;
}

/**
 * Computes the resting normalized PiP position in [0, 1] x [0, 1] after a drag release:
 * - Fast flicks glide smoothly to the edge/corner in the flick direction.
 * - Deliberate drops within `PIP_EDGE_MAGNET_PX` of any edge or corner snap cleanly flush.
 * - Deliberate drops anywhere else remain right where the user placed them.
 */
export function resolvePipDropPosition({
  x,
  y,
  minX,
  maxX,
  minY,
  maxY,
  vx = 0,
  vy = 0,
}: PipDropInput): PipPosition {
  const speed = Math.hypot(vx, vy);
  if (speed >= PIP_FLICK_SPEED_PX_PER_MS) {
    const xRatio =
      Math.abs(vx) >= PIP_FLICK_AXIS_VELOCITY_PX_PER_MS
        ? vx > 0
          ? 1
          : 0
        : magnetizeAxis(x + vx * PIP_FLICK_PROJECTION_MS, minX, maxX, 1);
    const yRatio =
      Math.abs(vy) >= PIP_FLICK_AXIS_VELOCITY_PX_PER_MS
        ? vy > 0
          ? 1
          : 0
        : magnetizeAxis(y + vy * PIP_FLICK_PROJECTION_MS, minY, maxY, 1);
    return { xRatio, yRatio };
  }

  return {
    xRatio: magnetizeAxis(x, minX, maxX, 1),
    yRatio: magnetizeAxis(y, minY, maxY, 1),
  };
}
