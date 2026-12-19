/*
Copyright 2024 New Vector Ltd.
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useMemo,
} from "react";
import classNames from "classnames";

import { type OneOnOneDesktopLayout as OneOnOneDesktopLayoutModel } from "../state/layout-types.ts";
import { type CallLayout, arrangeTiles } from "./CallLayout";
import styles from "./OneOnOneDesktopLayout.module.css";
import { type DragCallback, useUpdateLayout } from "./Grid";
import { resolvePipDropPosition } from "./pipPosition";
import { useBehavior } from "../useBehavior";

/**
 * An implementation of the "one-on-one" layout for desktop platforms, in which
 * one participant is shown at maximum size, overlaid by a draggable, tappable
 * picture-in-picture view of the other participant.
 */
export const makeOneOnOneDesktopLayout: CallLayout<
  OneOnOneDesktopLayoutModel
> = ({ minBounds$ }) => ({
  foreground: "fixed",

  fixed: function OneOnOneDesktopLayoutFixed({ ref }): ReactNode {
    useUpdateLayout();
    return <div ref={ref} />;
  },

  scrolling: function OneOnOneDesktopLayoutScrolling({
    ref,
    model,
    Slot,
  }): ReactNode {
    useUpdateLayout();
    const { width, height } = useBehavior(minBounds$);
    const pipPosition = useBehavior(model.pipPosition$);
    const { tileWidth, tileHeight } = useMemo(
      () => arrangeTiles(width, height, 1),
      [width, height],
    );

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
        <Slot
          id={model.spotlight.id}
          model={model.spotlight}
          className={styles.container}
          style={{ width: tileWidth, height: tileHeight }}
        >
          <div className={styles.pipArea}>
            <Slot
              className={classNames(styles.slot, styles.local)}
              id={model.pip.id}
              model={model.pip}
              onDrag={onDragPip}
              onTap={model.onSwap}
              style={pipStyle}
            />
          </div>
        </Slot>
      </div>
    );
  },
});
