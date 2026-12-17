/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

declare const session: unique symbol;
export type MutePolicyState = { readonly [session]: true };

export type MuteOutcome =
  | { $: "Observed"; enabled: boolean }
  | { $: "Published"; track: number; enabled: boolean }
  | { $: "Unknown" };

export interface MuteJoinDecision {
  readonly $: "JoinDecision";
  readonly revision: number;
  readonly publish: boolean;
}

export type MuteEvent =
  | { $: "Eligibility"; available: boolean; forced: boolean; held: boolean }
  | { $: "Set"; control: number; enabled: boolean }
  | { $: "HostSet"; enabled: boolean }
  | { $: "Toggle"; control: number }
  | {
      $: "Attach";
      handler: number;
      track: number;
      seed: { $: "Some"; value: MuteJoinDecision } | { $: "None" };
    }
  | { $: "TrackChanged"; handler: number; track: number }
  | { $: "Detach"; handler: number }
  | { $: "CaptureAvailable"; handler: number; available: boolean }
  | { $: "Settled"; ticket: number; outcome: MuteOutcome }
  | { $: "End" };

export type MuteCommand =
  | { $: "Idle" }
  | { $: "Lobby"; ticket: number; enabled: boolean }
  | { $: "PublishOn"; ticket: number; handler: number }
  | {
      $: "SetTrack";
      ticket: number;
      handler: number;
      track: number;
      enabled: boolean;
    };

export interface MuteView {
  readonly intent: boolean;
  readonly enabled: boolean;
  readonly syncing: boolean;
  readonly control: number;
  readonly join: MuteJoinDecision;
}

declare const policy: {
  initial(enabledByDefault: boolean): MutePolicyState;
  step(
    state: MutePolicyState,
    event: MuteEvent,
  ): {
    state: MutePolicyState;
    command: MuteCommand;
    accepted: { $: "Some"; value: boolean } | { $: "None" };
  };
  actuator(state: MutePolicyState): number;
  view(state: MutePolicyState): MuteView;
};

export default policy;
