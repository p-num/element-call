/*
Copyright 2024 New Vector Ltd.
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { type CSSProperties, type ReactNode, useCallback } from "react";
import classNames from "classnames";

import { type OneOnOneMobileLayout as OneOnOneMobileLayoutModel } from "../state/layout-types.ts";
import { type CallLayout } from "./CallLayout";
import styles from "./OneOnOneMobileLayout.module.css";
import { type DragCallback, useUpdateLayout } from "./Grid";
import { resolvePipDropPosition } from "./pipPosition";
import { useBehavior } from "../useBehavior";

/**
 * An implementation of the "one-on-one" layout for mobile platforms, in which
 * one participant is shown at maximum size, overlaid by a draggable, tappable
 * picture-in-picture view of the other participant.
 */
export const makeOneOnOneMobileLayout: CallLayout<
  OneOnOneMobileLayoutModel
> = () => ({
  foreground: "scrolling",

  fixed: function OneOnOneMobileLayoutFixed({ ref, model, Slot }): ReactNode {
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

  scrolling: function OneOnOneMobileLayoutScrolling({
    ref,
    model,
    Slot,
  }): ReactNode {
    useUpdateLayout();
    const pipSize = useBehavior(model.pipSize$);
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
              className={classNames(styles.pip)}
              id={model.pip.id}
              model={model.pip}
              onDrag={onDragPip}
              onTap={model.onSwap}
              data-size={pipSize}
              style={pipStyle}
            />
          )}
        </div>
      </div>
    );
  },
});
