/*
Copyright 2024 New Vector Ltd.
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { type CSSProperties, type ReactNode, useCallback } from "react";

import { type SpotlightExpandedLayout as SpotlightExpandedLayoutModel } from "../state/layout-types.ts";
import { type CallLayout } from "./CallLayout";
import { type DragCallback, useUpdateLayout } from "./Grid";
import { resolvePipDropPosition } from "./pipPosition";
import styles from "./SpotlightExpandedLayout.module.css";
import { useBehavior } from "../useBehavior";

/**
 * An implementation of the "expanded spotlight" layout, in which the spotlight
 * tile stretches edge-to-edge and is overlaid by a draggable picture-in-picture tile.
 */
export const makeSpotlightExpandedLayout: CallLayout<
  SpotlightExpandedLayoutModel
> = () => ({
  foreground: "scrolling",

  fixed: function SpotlightExpandedLayoutFixed({
    ref,
    model,
    Slot,
  }): ReactNode {
    useUpdateLayout();

    return (
      <div ref={ref} className={styles.layer}>
        <Slot
          className={styles.spotlight}
          id="spotlight"
          model={model.spotlight}
        />
      </div>
    );
  },

  scrolling: function SpotlightExpandedLayoutScrolling({
    ref,
    model,
    Slot,
  }): ReactNode {
    useUpdateLayout();
    const pipPosition = useBehavior(model.pipPosition$);

    const onDragPip: DragCallback = useCallback(
      ({ x, y, xRatio, yRatio, vx, vy, minX, maxX, minY, maxY }) => {
        const next =
          minX !== undefined &&
          maxX !== undefined &&
          minY !== undefined &&
          maxY !== undefined
            ? resolvePipDropPosition({ x, y, minX, maxX, minY, maxY, vx, vy })
            : {
                xRatio: Math.min(1, Math.max(0, xRatio)),
                yRatio: Math.min(1, Math.max(0, yRatio)),
              };
        const current = model.pipPosition$.value;
        if (current.xRatio !== next.xRatio || current.yRatio !== next.yRatio) {
          model.pipPosition$.next(next);
        }
      },
      [model.pipPosition$],
    );

    const pipStyle = {
      "--pip-x": pipPosition.xRatio,
      "--pip-y": pipPosition.yRatio,
    } as CSSProperties;

    return (
      <div ref={ref} className={styles.layer}>
        <div className={styles.pipArea}>
          {model.pip && (
            <Slot
              className={styles.pip}
              id={model.pip.id}
              model={model.pip}
              onDrag={onDragPip}
              style={pipStyle}
            />
          )}
        </div>
      </div>
    );
  },
});
