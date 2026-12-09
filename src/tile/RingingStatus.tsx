/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type FC } from "react";
import {
  VideoCallSolidIcon,
  VoiceCallSolidIcon,
  EndCallIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import { useTranslation } from "react-i18next";

import { type RingingMediaViewModel } from "../state/media/RingingMediaViewModel";
import { useBehavior } from "../useBehavior";

interface Props {
  vm: RingingMediaViewModel;
}

export const RingingStatus: FC<Props> = ({ vm }) => {
  const { t } = useTranslation();
  const pickupState = useBehavior(vm.pickupState$);
  const remoteAlert = useBehavior(vm.remoteAlert$);
  if (pickupState !== "ringing") {
    return (
      <>
        <EndCallIcon aria-hidden />
        {t("video_tile.call_ended")}
      </>
    );
  }

  const { Icon, typeLabel } =
    vm.intent === "audio"
      ? { Icon: VoiceCallSolidIcon, typeLabel: t("video_tile.voice_call") }
      : vm.intent === "video"
        ? { Icon: VideoCallSolidIcon, typeLabel: t("video_tile.video_call") }
        : { Icon: undefined, typeLabel: t("video_tile.call") };

  return (
    <>
      {Icon && <Icon aria-hidden />}
      {t("video_tile.call_progress_with_type", {
        type: typeLabel,
        progress: remoteAlert
          ? t("video_tile.ringing")
          : t("video_tile.calling"),
      })}
    </>
  );
};
