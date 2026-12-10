# Copyright 2026 Element Creations Ltd.
# SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial

import Base
import ./MutePolicy.bend as P

def after(result: P.Transition) -> P.State:
  P.Transition{state, _, _} = result
  state

def command(result: P.Transition) -> P.Command:
  P.Transition{_, cmd, _} = result
  cmd

def advance(state: P.State, event: P.MuteEvent) -> P.State:
  after(P.step(state, event))

def shown_view(v: P.View) -> Bool:
  P.View{enabled, _, _, _, _} = v
  enabled

def shown(state: P.State) -> Bool:
  shown_view(P.view(state))

def join_view(v: P.View) -> P.JoinDecision:
  P.View{_, _, _, join, _} = v
  join

def seed(state: P.State) -> P.JoinDecision:
  join_view(P.view(state))

def publish_decision(j: P.JoinDecision) -> Bool:
  P.JoinDecision{_, publish} = j
  publish

def will_publish(state: P.State) -> Bool:
  publish_decision(seed(state))

def admitted(state: P.State) -> Bool:
  match state:
    case P.Ended{}:
      False{}
    case P.Live{P.Active{P.Decision{intent, _}, P.Access{eligible, _, held}, _, _, _}}:
      P.permission(intent) && eligible && Bool.not(held)

type Effect is Data:
  Effect{shown: Bool, admitted: Bool, command: P.Command}

def effect(+result: P.Transition) -> Effect:
  Effect{shown(after(result)), admitted(after(result)), command(result)}

type Reporting is Data:
  Reporting{decision: P.Decision, access: P.Access, feedback: P.Feedback}

def reporting(state: P.State) -> Reporting:
  match state:
    case P.Ended{}:
      Reporting{P.Decision{P.Off{}, 0n}, P.Access{False{}, 0n, False{}}, P.Feedback{False{}, None{}, False{}}}
    case P.Live{P.Active{d, a, _, f, _}}:
      Reporting{d, a, f}

def open_lobby(initially_on: Bool) -> P.State:
  advance(P.initial(initially_on), P.Eligibility{True{}, False{}, False{}})

def attach(+s: P.State, track: Nat) -> P.Transition:
  P.step(s, P.Attach{1n, track, Some{seed(s)}})

def joined(initially_on: Bool) -> P.State:
  after(attach(open_lobby(initially_on), 0n))

def set(s: P.State, enabled: Bool) -> P.State:
  advance(s, P.Set{1n, enabled})

def track(s: P.State, id: Nat) -> P.State:
  advance(s, P.TrackChanged{1n, id})

def settle(s: P.State, id: Nat, outcome: P.Outcome) -> P.Transition:
  P.step(s, P.Settled{id, outcome})

def publishing() -> P.State:
  set(joined(False{}), True{})

def protective_mute(track_id: Nat) -> P.Transition:
  P.step(set(publishing(), False{}), P.TrackChanged{1n, track_id})

law off_preempts_publish:
  for +t: Nat
  {effect(protective_mute(1n+t)) == Effect{False{}, False{}, P.SetTrack{2n, 1n, 1n+t, False{}}} : Effect}

law denied_arrival_preempts_all_pending_writes:
  for +intent: P.Intent
  for +eligible: Bool
  for +epoch: Nat
  for +rev: Nat
  for +h: Nat
  for +prior: Nat
  for +t: Nat
  for +inc: Nat
  for +slot: P.TrackState
  for +f: P.Feedback
  for +n: Nat
  for +pending: +List<P.Write>
  for +owed: Bool
  for denied: {P.permission(intent) && eligible == False{} : Bool}
  for different: {Nat.is_eq(prior, 1n+t) == False{} : Bool}
  {command(P.step(P.Live{P.Active{P.Decision{intent, rev}, P.Access{eligible, epoch, False{}}, P.Binding{1n+h, prior, inc, slot}, f, P.Work{n, pending, owed}}}, P.TrackChanged{1n+h, 1n+t})) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}

def off_on_known_track() -> P.State:
  after(settle(track(joined(False{}), 1n), 1n, P.Observed{False{}}))

def enabling_track() -> P.State:
  set(off_on_known_track(), True{})

def enabled_track() -> P.State:
  after(settle(enabling_track(), 2n, P.Observed{True{}}))

def refused_off() -> P.State:
  after(settle(set(enabled_track(), False{}), 3n, P.Observed{True{}}))

law first_snapshot_is_protected_once:
  {command(P.step(track(after(attach(open_lobby(False{}), 1n)), 1n), P.TrackChanged{1n, 1n})) == P.Idle{} : P.Command}

law initial_announced_snapshot_receives_off:
  {command(P.step(after(attach(open_lobby(False{}), 1n)), P.TrackChanged{1n, 1n})) == P.SetTrack{1n, 1n, 1n, False{}} : P.Command}

law known_track_preempts_enable:
  {effect(P.step(enabling_track(), P.Set{1n, False{}})) == Effect{False{}, False{}, P.SetTrack{3n, 1n, 1n, False{}}} : Effect}

law current_protective_mute_reports_off:
  for t: Nat
  {effect(settle(track(refused_off(), 2n+t), 4n, P.Observed{False{}})) == Effect{False{}, False{}, P.Idle{}} : Effect}

def protective_replacements() -> P.State:
  track(track(refused_off(), 2n), 3n)

law previous_protection_cannot_report:
  for outcome: P.Outcome
  {effect(settle(protective_replacements(), 4n, outcome)) == Effect{True{}, False{}, P.Idle{}} : Effect}

law current_protection_reports_after_older_receipt:
  for outcome: P.Outcome
  {shown(after(settle(after(settle(protective_replacements(), 4n, outcome)), 5n, P.Observed{False{}}))) == False{} : Bool}

def refused_with_older_mute_pending() -> P.State:
  after(settle(protective_replacements(), 5n, P.Observed{True{}}))

law older_matching_mute_repairs_current_refusal:
  {effect(settle(refused_with_older_mute_pending(), 4n, P.Observed{False{}})) == Effect{True{}, False{}, P.SetTrack{6n, 1n, 3n, False{}}} : Effect}

law repair_after_refusal_runs_once:
  for +value: Bool
  {effect(settle(after(settle(refused_with_older_mute_pending(), 4n, P.Observed{False{}})), 6n, P.Observed{value})) == Effect{value, False{}, P.Idle{}} : Effect}

law replaced_enable_needs_current_track:
  for outcome: P.Outcome
  {effect(settle(track(enabling_track(), 2n), 2n, outcome)) == Effect{False{}, True{}, P.SetTrack{3n, 1n, 2n, True{}}} : Effect}

law returned_to_same_wrapper_needs_new_incarnation:
  for outcome: P.Outcome
  {effect(settle(track(track(enabling_track(), 2n), 1n), 2n, outcome)) == Effect{False{}, True{}, P.SetTrack{3n, 1n, 1n, True{}}} : Effect}

law replaced_publication_cannot_confirm:
  for outcome: P.Outcome
  {effect(settle(track(track(publishing(), 1n), 2n), 1n, outcome)) == Effect{False{}, True{}, P.SetTrack{2n, 1n, 2n, True{}}} : Effect}

def unknown_after_arrival(t: Nat) -> P.Transition:
  settle(track(publishing(), t), 1n, P.Unknown{})

law current_unknown_publication_protects_known_track:
  for +t: Nat
  {effect(unknown_after_arrival(1n+t)) == Effect{False{}, False{}, P.SetTrack{2n, 1n, 1n+t, False{}}} : Effect}

law current_unknown_track_enable_protects_known_track:
  {effect(settle(enabling_track(), 2n, P.Unknown{})) == Effect{False{}, False{}, P.SetTrack{3n, 1n, 1n, False{}}} : Effect}

law unknown_protection_waits_for_new_event:
  {effect(settle(after(unknown_after_arrival(1n)), 2n, P.Unknown{})) == Effect{False{}, False{}, P.Idle{}} : Effect}

law explicit_off_after_unknown_protection_retries:
  {effect(P.step(after(settle(after(unknown_after_arrival(1n)), 2n, P.Unknown{})), P.Set{1n, False{}})) == Effect{False{}, False{}, P.SetTrack{3n, 1n, 1n, False{}}} : Effect}

law first_arrival_uses_returned_publication:
  for +value: Bool
  {effect(settle(track(publishing(), 1n), 1n, P.Published{1n, value})) == Effect{value, value, P.Idle{}} : Effect}

law mismatched_return_needs_current_track:
  for +t: Nat
  for value: Bool
  {effect(settle(track(publishing(), 2n+t), 1n, P.Published{1n, value})) == Effect{False{}, True{}, P.SetTrack{2n, 1n, 2n+t, True{}}} : Effect}

def returned_before_notification(value: Bool) -> P.Transition:
  settle(publishing(), 1n, P.Published{1n, value})

law early_receipt_waits_for_identity:
  for value: Bool
  {effect(returned_before_notification(value)) == Effect{False{}, True{}, P.Idle{}} : Effect}

law matching_notification_consumes_receipt:
  for +value: Bool
  {effect(P.step(after(returned_before_notification(value)), P.TrackChanged{1n, 1n})) == Effect{value, value, P.Idle{}} : Effect}

law different_notification_repairs_early_receipt:
  for +t: Nat
  for value: Bool
  {effect(P.step(after(returned_before_notification(value)), P.TrackChanged{1n, 2n+t})) == Effect{False{}, True{}, P.SetTrack{2n, 1n, 2n+t, True{}}} : Effect}

law off_can_control_unannounced_returned_track:
  for value: Bool
  {effect(P.step(after(returned_before_notification(value)), P.Set{1n, False{}})) == Effect{False{}, False{}, P.SetTrack{2n, 1n, 1n, False{}}} : Effect}

def overlap(t: Nat) -> P.State:
  set(after(protective_mute(t)), True{})

def drain_order(s: P.State, first: Nat, o1: P.Outcome, second: Nat, o2: P.Outcome) -> Effect & Effect:
  +result = settle(s, first, o1)
  (effect(result), effect(settle(after(result), second, o2)))

law publish_first:
  for +t: Nat
  for publication: P.Outcome
  for mute: P.Outcome
  {drain_order(overlap(1n+t), 1n, publication, 2n, mute) == (Effect{False{}, True{}, P.Idle{}}, Effect{False{}, True{}, P.SetTrack{3n, 1n, 1n+t, True{}}}) : Effect & Effect}

law mute_first:
  for +t: Nat
  for publication: P.Outcome
  for mute: P.Outcome
  {drain_order(overlap(1n+t), 2n, mute, 1n, publication) == (Effect{False{}, True{}, P.Idle{}}, Effect{False{}, True{}, P.SetTrack{3n, 1n, 1n+t, True{}}}) : Effect & Effect}

law held_enable_cannot_report_while_off:
  for outcome: P.Outcome
  {effect(settle(after(protective_mute(1n)), 1n, outcome)) == Effect{False{}, False{}, P.Idle{}} : Effect}

law unknown_stale_enable_repairs_off_after_drain:
  for +t: Nat
  {effect(settle(after(settle(after(protective_mute(1n+t)), 2n, P.Observed{False{}})), 1n, P.Unknown{})) == Effect{False{}, False{}, P.SetTrack{3n, 1n, 1n+t, False{}}} : Effect}

law fresh_on_after_drain:
  for first: P.Outcome
  for second: P.Outcome
  {effect(settle(after(settle(after(settle(overlap(1n), 1n, first)), 2n, second)), 3n, P.Observed{True{}})) == Effect{True{}, True{}, P.Idle{}} : Effect}

law refused_on_denies_arrival_without_retry:
  for +t: Nat
  {effect(P.step(after(settle(publishing(), 1n, P.Unknown{})), P.TrackChanged{1n, 1n+t})) == Effect{False{}, False{}, P.SetTrack{2n, 1n, 1n+t, False{}}} : Effect}

law refused_off_reports_on_without_capture_permission:
  {shown(refused_off()) && Bool.not(admitted(refused_off())) && Bool.not(will_publish(refused_off())) == True{} : Bool}

law refused_protection_waits_for_new_event:
  for +value: Bool
  {effect(settle(track(refused_off(), 2n), 4n, P.Observed{value})) == Effect{value, False{}, P.Idle{}} : Effect}

law pending_lobby_off_excludes_join:
  {shown(set(open_lobby(True{}), False{})) && Bool.not(will_publish(set(open_lobby(True{}), False{}))) == True{} : Bool}

law stable_on_uses_issued_join_seed:
  for t: Nat
  {effect(attach(open_lobby(True{}), t)) == Effect{True{}, True{}, P.Idle{}} : Effect}

def lobby_handoff() -> P.Transition:
  attach(set(open_lobby(False{}), True{}), 0n)

law pending_on_hands_off_once:
  {effect(lobby_handoff()) == Effect{False{}, True{}, P.PublishOn{2n, 1n}} : Effect}

law superseded_lobby_receipt_is_inert:
  for outcome: P.Outcome
  {after(settle(after(lobby_handoff()), 1n, outcome)) == after(lobby_handoff()) : P.State}

law newer_off_controls_track_from_issued_on_seed:
  for +t: Nat
  {command(P.step(set(open_lobby(True{}), False{}), P.Attach{1n, 1n+t, Some{seed(open_lobby(True{}))}})) == P.SetTrack{2n, 1n, 1n+t, False{}} : P.Command}

law newer_on_reconciles_issued_off_seed:
  {command(P.step(after(settle(set(open_lobby(False{}), True{}), 1n, P.Observed{True{}})), P.Attach{1n, 0n, Some{seed(open_lobby(False{}))}})) == P.PublishOn{2n, 1n} : P.Command}

law duplicate_completion_is_inert:
  for outcome: P.Outcome
  {after(settle(enabled_track(), 2n, outcome)) == enabled_track() : P.State}

law stale_control_is_inert:
  for +d: P.Decision
  for +epoch: Nat
  for +old: Nat
  for +b: P.Binding
  for +f: P.Feedback
  for +w: P.Work
  for +enabled: Bool
  for different: {Nat.is_eq(epoch, old) == False{} : Bool}
  {P.step(P.Live{P.Active{d, P.Access{True{}, epoch, False{}}, b, f, w}}, P.Set{old, enabled}) == P.idle(P.Active{d, P.Access{True{}, epoch, False{}}, b, f, w}) : P.Transition}

law retired_track_is_inert:
  for +d: P.Decision
  for +a: P.Access
  for +h: Nat
  for +old: Nat
  for +prior: Nat
  for +inc: Nat
  for +slot: P.TrackState
  for +f: P.Feedback
  for +w: P.Work
  for +t: Nat
  for different: {Nat.is_eq(h, old) == False{} : Bool}
  {P.step(P.Live{P.Active{d, a, P.Binding{h, prior, inc, slot}, f, w}}, P.TrackChanged{old, t}) == P.idle(P.Active{d, a, P.Binding{h, prior, inc, slot}, f, w}) : P.Transition}

law missing_ticket_is_inert:
  for +d: P.Decision
  for +a: P.Access
  for +b: P.Binding
  for +f: P.Feedback
  for +n: Nat
  for +entries: +List<P.Write>
  for +owed: Bool
  for +ticket: Nat
  for +outcome: P.Outcome
  for +rest: +List<P.Write>
  for absent: {P.remove_entry(entries, ticket) == P.Removal{None{}, rest} : P.Removal}
  {settle(P.Live{P.Active{d, a, b, f, P.Work{n, entries, owed}}}, ticket, outcome) == P.idle(P.Active{d, a, b, f, P.Work{n, entries, owed}}) : P.Transition}

law stale_keeps_reporting:
  for +d: P.Decision
  for +a: P.Access
  for +b: P.Binding
  for +f: P.Feedback
  for +n: Nat
  for +entries: +List<P.Write>
  for +owed: Bool
  for +ticket: Nat
  for +outcome: P.Outcome
  for +rest: +List<P.Write>
  for +write: P.Write
  for found: {P.remove_entry(entries, ticket) == P.Removal{Some{write}, rest} : P.Removal}
  for stale: {P.authority(write, P.Active{d, a, b, f, P.Work{n, entries, owed}}) == P.Obsolete{} : P.Authority}
  {reporting(after(settle(P.Live{P.Active{d, a, b, f, P.Work{n, entries, owed}}}, ticket, outcome))) == Reporting{d, a, f} : Reporting}

def report_intent(r: Reporting) -> Bool:
  Reporting{P.Decision{decision, _}, _, _} = r
  P.wants_on(decision)

def intent(s: P.State) -> Bool:
  report_intent(reporting(s))

def forced_round_trip(s: P.State) -> P.State:
  advance(advance(s, P.Eligibility{True{}, True{}, False{}}), P.Eligibility{True{}, False{}, False{}})

law preserve_intent_when_forced:
  for +decision: P.Intent
  for rev: Nat
  for epoch: Nat
  for b: P.Binding
  for f: P.Feedback
  for w: P.Work
  {intent(forced_round_trip(P.Live{P.Active{P.Decision{decision, rev}, P.Access{True{}, epoch, False{}}, b, f, w}})) == P.wants_on(decision) : Bool}

law restoration_retries_an_uncertain_known_off:
  {effect(P.step(after(settle(advance(off_on_known_track(), P.Eligibility{True{}, True{}, False{}}), 2n, P.Unknown{})), P.Eligibility{True{}, False{}, False{}})) == Effect{False{}, False{}, P.SetTrack{3n, 1n, 1n, False{}}} : Effect}

law obsolete_completion_after_restoration_cannot_report:
  for outcome: P.Outcome
  {effect(settle(forced_round_trip(publishing()), 1n, outcome)) == Effect{False{}, True{}, P.PublishOn{2n, 1n}} : Effect}

law ended_is_inert:
  for event: P.MuteEvent
  {P.step(P.Ended{}, event) == P.Transition{P.Ended{}, P.Idle{}, None{}} : P.Transition}

def returned_while_off(t: Nat, old_value: Bool) -> P.Transition:
  settle(set(publishing(), False{}), 1n, P.Published{t, old_value})

law returned_track_gets_off_before_notification:
  for +t: Nat
  for old_value: Bool
  {effect(returned_while_off(1n+t, old_value)) == Effect{False{}, False{}, P.SetTrack{2n, 1n, 1n+t, False{}}} : Effect}

def first_join_toggle() -> P.Transition:
  P.step(joined(True{}), P.Toggle{1n})

law seeded_off_reports_before_notification:
  {P.view(after(first_join_toggle())) == P.View{False{}, False{}, 1n, P.JoinDecision{2n, False{}}, False{}} : P.View}

law seeded_off_skips_publication:
  {effect(first_join_toggle()) == Effect{False{}, False{}, P.Idle{}} : Effect}

law next_seeded_toggle_can_publish:
  {effect(P.step(after(first_join_toggle()), P.Toggle{1n})) == Effect{False{}, True{}, P.PublishOn{1n, 1n}} : Effect}

def protecting_return() -> P.State:
  after(returned_while_off(1n, True{}))

def returned_observation(value: Bool) -> P.State:
  after(settle(protecting_return(), 2n, P.Observed{value}))

law protecting_return_holds_actuator:
  for +t: Nat
  for old_value: Bool
  {P.actuator(after(returned_while_off(1n+t, old_value))) == 1n+t : Nat}

law unknown_return_protection_stops:
  {effect(settle(protecting_return(), 2n, P.Unknown{})) == Effect{False{}, False{}, P.Idle{}} : Effect}

law unknown_return_protection_allows_explicit_off_retry:
  {effect(P.step(after(settle(protecting_return(), 2n, P.Unknown{})), P.Set{1n, False{}})) == Effect{False{}, False{}, P.SetTrack{3n, 1n, 1n, False{}}} : Effect}

law refusal_of_return_protection_allows_explicit_off_retry:
  {effect(P.step(returned_observation(True{}), P.Set{1n, False{}})) == Effect{False{}, False{}, P.SetTrack{3n, 1n, 1n, False{}}} : Effect}

law protection_before_announcement_keeps_reporting:
  for value: Bool
  {effect(settle(protecting_return(), 2n, P.Observed{value})) == Effect{False{}, False{}, P.Idle{}} : Effect}

law matching_announcement_after_protection_reports:
  for +value: Bool
  {effect(P.step(returned_observation(value), P.TrackChanged{1n, 1n})) == Effect{value, False{}, P.Idle{}} : Effect}

law matching_announcement_preserves_live_protection:
  {effect(P.step(protecting_return(), P.TrackChanged{1n, 1n})) == Effect{False{}, False{}, P.Idle{}} : Effect}

law protection_after_matching_announcement_reports:
  for +value: Bool
  {effect(settle(track(protecting_return(), 1n), 2n, P.Observed{value})) == Effect{value, False{}, P.Idle{}} : Effect}

law replacement_before_protection_keeps_reporting:
  for value: Bool
  {effect(settle(track(protecting_return(), 2n), 2n, P.Observed{value})) == Effect{False{}, False{}, P.Idle{}} : Effect}

law replacement_after_protection_requires_own_mute:
  for value: Bool
  {effect(P.step(returned_observation(value), P.TrackChanged{1n, 2n})) == Effect{False{}, False{}, P.SetTrack{3n, 1n, 2n, False{}}} : Effect}

law current_on_waits_for_return_protection:
  {effect(P.step(protecting_return(), P.Set{1n, True{}})) == Effect{False{}, True{}, P.Idle{}} : Effect}

law drained_return_protection_grants_current_on:
  for old: P.Outcome
  {effect(settle(set(protecting_return(), True{}), 2n, old)) == Effect{False{}, True{}, P.SetTrack{3n, 1n, 1n, True{}}} : Effect}

law new_on_discards_unannounced_observation:
  for old_value: Bool
  {effect(P.step(set(returned_observation(old_value), True{}), P.TrackChanged{1n, 1n})) == Effect{False{}, True{}, P.Idle{}} : Effect}

law fresh_on_succeeds_on_retained_actuator:
  for old_value: Bool
  {effect(settle(track(set(returned_observation(old_value), True{}), 1n), 3n, P.Observed{True{}})) == Effect{True{}, True{}, P.Idle{}} : Effect}

law forced_loss_discards_unannounced_observation:
  {reporting(track(advance(returned_observation(True{}), P.Eligibility{True{}, True{}, False{}}), 1n)) == Reporting{P.Decision{P.Off{}, 4n}, P.Access{False{}, 2n, False{}}, P.Feedback{False{}, None{}, False{}}} : Reporting}

def no_track_after_replacement() -> P.State:
  track(track(set(publishing(), False{}), 2n), 0n)

law removed_notification_prevents_return_adoption:
  for +t: Nat
  for value: Bool
  {P.actuator(after(settle(no_track_after_replacement(), 1n, P.Published{1n+t, value}))) == 0n : Nat}

law retired_handler_prevents_return_adoption:
  for +t: Nat
  for value: Bool
  {P.actuator(after(settle(advance(set(publishing(), False{}), P.Attach{2n, 0n, None{}}), 1n, P.Published{1n+t, value}))) == 0n : Nat}

law duplicate_publication_cannot_replace_actuator:
  for +t: Nat
  for value: Bool
  {after(settle(protecting_return(), 1n, P.Published{1n+t, value})) == protecting_return() : P.State}

law teardown_releases_actuator:
  {P.actuator(advance(protecting_return(), P.End{})) == 0n : Nat}

def pending_publication(handler: Nat, publisher: Nat, inc: Nat, prior: +List<P.Write>) -> P.State:
  old = {P.Write{1n, 2n, 1n, publisher, 0n, 0n, True{}} : P.Write}
  P.Live{P.Active{P.Decision{P.Off{}, 3n}, P.Access{True{}, 1n, False{}}, P.Binding{handler, 0n, inc, P.CurrentTrack{}}, P.Feedback{False{}, None{}, False{}}, P.Work{1n, old <> prior, True{}}}}

law returned_protection_keeps_pending_writes:
  for +prior: +List<P.Write>
  for +t: Nat
  for old: Bool
  {after(settle(pending_publication(1n, 1n, 0n, prior), 1n, P.Published{1n+t, old})) == P.Live{P.Active{P.Decision{P.Off{}, 3n}, P.Access{True{}, 1n, False{}}, P.Binding{1n, 1n+t, 1n, P.Provisional{None{}}}, P.Feedback{False{}, None{}, False{}}, P.Work{2n, P.Write{2n, 3n, 1n, 1n, 1n+t, 1n, False{}} <> prior, Bool.not(P.empty(prior))}}} : P.State}

law wrong_publisher_cannot_supply_actuator:
  for +t: Nat
  for old: Bool
  {P.actuator(after(settle(pending_publication(2n, 1n, 0n, Nil{}), 1n, P.Published{1n+t, old}))) == 0n : Nat}

law intervening_incarnation_cannot_adopt_return:
  for +inc: Nat
  for +t: Nat
  for old: Bool
  {P.actuator(after(settle(pending_publication(1n, 1n, 1n+inc, Nil{}), 1n, P.Published{1n+t, old}))) == 0n : Nat}

law ineligible_return_protects_saved_on:
  for +t: Nat
  for old_value: Bool
  {effect(settle(advance(publishing(), P.Eligibility{True{}, True{}, False{}}), 1n, P.Published{1n+t, old_value})) == Effect{False{}, False{}, P.SetTrack{2n, 1n, 1n+t, False{}}} : Effect}


def hold(s: P.State) -> P.State:
  advance(s, P.Eligibility{False{}, False{}, True{}})

def release(s: P.State) -> P.State:
  advance(s, P.Eligibility{True{}, False{}, False{}})

def accepted_intent(v: P.View) -> Bool:
  P.View{_, _, _, _, accepted} = v
  accepted

law hold_blocks_publish_but_keeps_saved_on:
  {P.view(hold(joined(True{}))) == P.View{True{}, False{}, 1n, P.JoinDecision{2n, False{}}, True{}} : P.View}

law held_control_accepts_on_without_device_or_publish:
  {P.step(hold(joined(False{})), P.Set{1n, True{}}) == P.accept(P.idle(P.Active{P.Decision{P.On{True{}}, 3n}, P.Access{True{}, 1n, True{}}, P.Binding{1n, 0n, 0n, P.Snapshot{}}, P.Feedback{False{}, None{}, False{}}, P.Work{0n, Nil{}, False{}}}), True{}) : P.Transition}

law off_during_hold_protects_late_return_after_release:
  {effect(settle(release(set(hold(publishing()), False{})), 1n, P.Published{2n, True{}})) == Effect{False{}, False{}, P.SetTrack{2n, 1n, 2n, False{}}} : Effect}

def unavailable(s: P.State) -> P.State:
  advance(s, P.CaptureAvailable{1n, False{}})

def recovered(s: P.State) -> P.State:
  advance(s, P.CaptureAvailable{1n, True{}})

law unavailable_capture_keeps_accepted_on:
  {accepted_intent(P.view(unavailable(joined(True{})))) == True{} : Bool}

law recovery_is_distinct_from_accepted_on:
  {shown(unavailable(joined(True{}))) == False{} : Bool}

law current_recovery_restores_on:
  {shown(recovered(unavailable(joined(True{})))) == True{} : Bool}

law recovery_does_not_restore_after_off:
  {shown(recovered(set(unavailable(joined(True{})), False{}))) == False{} : Bool}

law unrelated_recovery_cannot_restore_on:
  {shown(advance(unavailable(joined(True{})), P.CaptureAvailable{2n, True{}})) == False{} : Bool}


def release_without_input(s: P.State) -> P.State:
  advance(s, P.Eligibility{False{}, False{}, False{}})

law hold_release_retains_sdk_on_before_enumeration:
  {P.view(release_without_input(hold(joined(True{})))) == P.View{False{}, False{}, 0n, P.JoinDecision{3n, False{}}, True{}} : P.View}

law forced_mute_during_enumeration_gap_revokes_sdk_on:
  {accepted_intent(P.view(advance(release_without_input(hold(joined(True{}))), P.Eligibility{False{}, True{}, False{}}))) == False{} : Bool}

law hold_off_cannot_reappear_during_enumeration_gap:
  {accepted_intent(P.view(release_without_input(set(hold(joined(True{})), False{})))) == False{} : Bool}

law enumerating_after_hold_preserves_sdk_on:
  {accepted_intent(P.view(release(release_without_input(hold(joined(True{})))))) == True{} : Bool}


def retained_sdk_on() -> P.State:
  release_without_input(hold(joined(True{})))

def host_off() -> P.State:
  advance(retained_sdk_on(), P.HostSet{False{}})

law host_off_revokes_sdk_on_during_enumeration_gap:
  {accepted_intent(P.view(host_off())) == False{} : Bool}

law host_on_does_not_bypass_missing_devices:
  {accepted_intent(P.view(advance(host_off(), P.HostSet{True{}}))) == False{} : Bool}

law stale_renderer_set_cannot_override_retained_intent:
  {advance(retained_sdk_on(), P.Set{1n, False{}}) == retained_sdk_on() : P.State}

law input_return_does_not_restore_revoked_sdk_on:
  {accepted_intent(P.view(release(host_off()))) == False{} : Bool}
