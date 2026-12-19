/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { act, render } from "@testing-library/react";
import { SpringValue } from "@react-spring/web";
import { BehaviorSubject } from "rxjs";
import { type ComponentProps, type FC, type Ref } from "react";
import { describe, expect, it, vi } from "vitest";

import { TileWrapper } from "./TileWrapper";
import { type TileProps } from "./Grid";
import { useBehavior } from "../useBehavior";

interface SwappableModel {
  kind$: BehaviorSubject<"local" | "remote">;
}

const LocalChild: FC<{ ref?: Ref<HTMLDivElement>; className?: string }> = ({
  ref,
  className,
}) => <div ref={ref} data-testid="pip-local" className={className} />;

const RemoteChild: FC<{ ref?: Ref<HTMLDivElement>; className?: string }> = ({
  ref,
  className,
}) => <div ref={ref} data-testid="pip-remote" className={className} />;

const SwappableTile: FC<TileProps<SwappableModel, HTMLDivElement>> = ({
  ref,
  model,
  className,
}) => {
  const kind = useBehavior(model.kind$);
  return kind === "local" ? (
    <LocalChild ref={ref} className={className} />
  ) : (
    <RemoteChild ref={ref} className={className} />
  );
};

function makeSpringProps(): Pick<
  ComponentProps<typeof TileWrapper<SwappableModel, HTMLDivElement>>,
  "opacity" | "scale" | "zIndex" | "x" | "y" | "width" | "height"
> {
  return {
    opacity: new SpringValue(1),
    scale: new SpringValue(1),
    zIndex: new SpringValue(1),
    x: new SpringValue(0),
    y: new SpringValue(0),
    width: new SpringValue(100),
    height: new SpringValue(150),
  };
}

describe("TileWrapper", () => {
  it("rebinds drag and tap listeners when the child tile swaps DOM nodes in place", () => {
    const kind$ = new BehaviorSubject<"local" | "remote">("local");
    const model: SwappableModel = { kind$ };
    const onDragSpy = vi.fn();
    const onDragRef = { current: onDragSpy };

    const boundNodes: HTMLElement[] = [];
    const unboundNodes: HTMLElement[] = [];
    const origAdd = HTMLElement.prototype.addEventListener;
    const origRemove = HTMLElement.prototype.removeEventListener;
    const addSpy = vi
      .spyOn(HTMLElement.prototype, "addEventListener")
      .mockImplementation(function (
        this: HTMLElement,
        type: string,
        listener: any,
        options?: any,
      ) {
        if (
          type === "pointerdown" ||
          type === "mousedown" ||
          type === "touchstart"
        ) {
          boundNodes.push(this);
        }
        return origAdd.call(this, type, listener, options);
      });
    const removeSpy = vi
      .spyOn(HTMLElement.prototype, "removeEventListener")
      .mockImplementation(function (
        this: HTMLElement,
        type: string,
        listener: any,
        options?: any,
      ) {
        if (
          type === "pointerdown" ||
          type === "mousedown" ||
          type === "touchstart"
        ) {
          unboundNodes.push(this);
        }
        return origRemove.call(this, type, listener, options);
      });

    try {
      const { getByTestId } = render(
        <TileWrapper
          id="pip-tile-0"
          onDrag={onDragRef}
          targetWidth={100}
          targetHeight={150}
          model={model}
          Tile={SwappableTile}
          {...makeSpringProps()}
        />,
      );

      // 1. Before swap: gesture listener is attached to the initial local DOM node.
      const localNode1 = getByTestId("pip-local");
      expect(boundNodes).toContain(localNode1);

      // 2. Swap local -> remote in place (same TileWrapper key & model reference).
      act(() => {
        kind$.next("remote");
      });

      const remoteNode = getByTestId("pip-remote");
      expect(unboundNodes).toContain(localNode1);
      expect(boundNodes).toContain(remoteNode);

      // 3. Swap remote -> local in place and verify listeners detach & rebind again.
      act(() => {
        kind$.next("local");
      });

      const localNode2 = getByTestId("pip-local");
      expect(unboundNodes).toContain(remoteNode);
      expect(boundNodes).toContain(localNode2);
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });
});
