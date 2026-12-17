/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { PIP_EDGE_MAGNET_PX, resolvePipDropPosition } from "./pipPosition";

describe("resolvePipDropPosition", () => {
  const bounds = { minX: 16, maxX: 316, minY: 60, maxY: 660 };

  it("keeps a deliberate drop in open space right where the user left it", () => {
    const result = resolvePipDropPosition({
      ...bounds,
      x: 166, // exact horizontal midpoint (150 / 300)
      y: 360, // exact vertical midpoint (300 / 600)
      vx: 0.05,
      vy: -0.02,
    });
    expect(result.xRatio).toBeCloseTo(0.5);
    expect(result.yRatio).toBeCloseTo(0.5);
  });

  it("magnetically snaps a drop near any edge flush while preserving the other axis", () => {
    // Near right edge, mid-height
    const rightMid = resolvePipDropPosition({
      ...bounds,
      x: bounds.maxX - (PIP_EDGE_MAGNET_PX - 4),
      y: 360,
    });
    expect(rightMid.xRatio).toBe(1);
    expect(rightMid.yRatio).toBeCloseTo(0.5);

    // Near top edge, 1/3 across
    const topLeftish = resolvePipDropPosition({
      ...bounds,
      x: bounds.minX + 100,
      y: bounds.minY + PIP_EDGE_MAGNET_PX,
    });
    expect(topLeftish.xRatio).toBeCloseTo(100 / 300);
    expect(topLeftish.yRatio).toBe(0);
  });

  it("magnetically snaps a drop near any corner flush to that corner", () => {
    expect(
      resolvePipDropPosition({
        ...bounds,
        x: bounds.minX + 10,
        y: bounds.maxY - 12,
      }),
    ).toEqual({ xRatio: 0, yRatio: 1 });
  });

  it("clamps out-of-bounds coordinates safely inside [0, 1]", () => {
    expect(
      resolvePipDropPosition({
        ...bounds,
        x: -100,
        y: 2000,
      }),
    ).toEqual({ xRatio: 0, yRatio: 1 });
  });

  it("glides to the target corner on a fast diagonal flick", () => {
    expect(
      resolvePipDropPosition({
        ...bounds,
        x: 200,
        y: 400,
        vx: -0.8,
        vy: -0.6,
      }),
    ).toEqual({ xRatio: 0, yRatio: 0 });
  });

  it("glides to the horizontal edge while keeping projected vertical position on a horizontal flick", () => {
    const result = resolvePipDropPosition({
      ...bounds,
      x: 150,
      y: 360,
      vx: 0.7,
      vy: 0,
    });
    expect(result.xRatio).toBe(1);
    expect(result.yRatio).toBeCloseTo(0.5);
  });

  it("handles degenerate zero-size bounds without NaN", () => {
    expect(
      resolvePipDropPosition({
        minX: 16,
        maxX: 16,
        minY: 60,
        maxY: 60,
        x: 16,
        y: 60,
      }),
    ).toEqual({ xRatio: 1, yRatio: 1 });
  });
});
