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

def choice(state: P.State) -> P.Choice:
  match state:
    case P.Ended{}:
      P.Choice{False{}, False{}, False{}}
    case P.Live{P.Active{c, _, _, _}}:
      c

def publishing(control: Nat, handler: Nat, issued: Nat, publish: Nat, rest: +List<P.Entry>, confirmed: Bool) -> P.State:
  P.Live{P.Active{P.Choice{True{}, confirmed, True{}}, P.Access{True{}, control}, P.Binding{handler, 0n}, P.Work{issued, P.Entry{publish, P.Current{}} <> rest, False{}}}}

def off_then_arrival(s: P.State, control: Nat, handler: Nat, track: Nat) -> P.Command:
  command(P.step(after(P.step(s, P.Set{control, False{}})), P.TrackChanged{handler, track}))

law off_preempts_publish:
  for +c: Nat
  for +h: Nat
  for +t: Nat
  for +n: Nat
  for ticket: Nat
  for rest: +List<P.Entry>
  for shown: Bool
  {off_then_arrival(publishing(1n+c, 1n+h, n, ticket, rest, shown), 1n+c, 1n+h, 1n+t) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}

def enabled(view: P.View) -> Bool:
  P.View{shown, _, _} = view
  shown

def reporting(+s: P.State) -> P.Choice & Bool:
  (choice(s), enabled(P.view(s)))

def bound(c: P.Choice, yes: Bool, control: Nat, b: P.Binding, n: Nat, entries: +List<P.Entry>, owed: Bool) -> P.State:
  P.Live{P.Active{c, P.Access{yes, control}, b, P.Work{n, entries, owed}}}

law stale_keeps_reporting:
  for +c: P.Choice
  for +eligible: Bool
  for +control: Nat
  for +b: P.Binding
  for +n: Nat
  for +entries: +List<P.Entry>
  for +owed: Bool
  for +id: Nat
  for +rest: +List<P.Entry>
  for +outcome: P.Outcome
  for found: {P.remove_entry(entries, id) == P.Removal{Some{P.Obsolete{}}, rest} : P.Removal}
  {reporting(after(P.step(bound(c, eligible, control, b, n, entries, owed), P.Settled{id, outcome}))) == reporting(bound(c, eligible, control, b, n, entries, owed)) : P.Choice & Bool}

law stale_control_is_inert:
  for +c: P.Choice
  for +current: Nat
  for +retired: Nat
  for +b: P.Binding
  for +work: P.Work
  for +enabled: Bool
  for different: {Nat.is_eq(current, retired) == False{} : Bool}
  {P.step(P.Live{P.Active{c, P.Access{True{}, current}, b, work}}, P.Set{retired, enabled}) == P.idle(P.Active{c, P.Access{True{}, current}, b, work}) : P.Transition}

law ended_is_inert:
  for event: P.MuteEvent
  {P.step(P.Ended{}, event) == P.Transition{P.Ended{}, P.Idle{}, None{}} : P.Transition}

law known_track_preempts_enable:
  for +c: Nat
  for +h: Nat
  for +t: Nat
  for +n: Nat
  for ticket: Nat
  for rest: +List<P.Entry>
  for shown: Bool
  {command(P.step(bound(P.Choice{True{}, shown, True{}}, True{}, 1n+c, P.Binding{1n+h, 1n+t}, n, P.Entry{ticket, P.Current{}} <> rest, False{}), P.Set{1n+c, False{}})) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}

def round_trip(s: P.State) -> P.State:
  after(P.step(after(P.step(s, P.Eligibility{True{}, True{}})), P.Eligibility{True{}, False{}}))

law preserve_intent_when_forced:
  for +intent: Bool
  for shown: Bool
  for admitted: Bool
  for control: Nat
  for handler: Nat
  for track: Nat
  for issued: Nat
  for entries: +List<P.Entry>
  for owed: Bool
  {P.intent_of(choice(round_trip(bound(P.Choice{intent, shown, admitted}, True{}, control, P.Binding{handler, track}, issued, entries, owed)))) == intent : Bool}

def off_and_idle(shown: Bool, control: Nat, b: P.Binding, n: Nat) -> P.State:
  bound(P.Choice{False{}, shown, False{}}, True{}, control, b, n, Nil{}, False{})

def on_success(s: P.State, control: Nat, ticket: Nat) -> P.State:
  after(P.step(after(P.step(s, P.Set{control, True{}})), P.Settled{ticket, P.Observed{True{}}}))

law fresh_on_after_drain:
  for +c: Nat
  for +handler: Nat
  for +track: Nat
  for +issued: Nat
  {reporting(on_success(off_and_idle(False{}, 1n+c, P.Binding{1n+handler, 1n+track}, issued), 1n+c, 1n+issued)) == (P.Choice{True{}, True{}, True{}}, True{}) : P.Choice & Bool}

def refused_then_arrival(s: P.State, ticket: Nat, handler: Nat, track: Nat) -> P.Command:
  command(P.step(after(P.step(s, P.Settled{ticket, P.Observed{False{}}})), P.TrackChanged{handler, track}))

law refusal_denies_arrival:
  for +c: Nat
  for +h: Nat
  for +t: Nat
  for +n: Nat
  for +id: Nat
  for shown: Bool
  {refused_then_arrival(publishing(c, 1n+h, n, id, Nil{}, shown), id, 1n+h, 1n+t) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}

def settled(s: P.State, id: Nat, outcome: P.Outcome) -> P.Transition:
  P.step(s, P.Settled{id, outcome})

law refused_protection_stays_off:
  for +c: Nat
  for +h: Nat
  for +t: Nat
  for +n: Nat
  for +id: Nat
  for shown: Bool
  {command(settled(bound(P.Choice{True{}, shown, False{}}, True{}, c, P.Binding{1n+h, 1n+t}, n, [P.Entry{id, P.Protection{}}], False{}), id, P.Observed{False{}})) == P.Idle{} : P.Command}

law missing_ticket_is_inert:
  for +c: P.Choice
  for +a: P.Access
  for +b: P.Binding
  for +n: Nat
  for +entries: +List<P.Entry>
  for +owed: Bool
  for +ticket: Nat
  for +outcome: P.Outcome
  for +rest: +List<P.Entry>
  for absent: {P.remove_entry(entries, ticket) == P.Removal{None{}, rest} : P.Removal}
  {settled(P.Live{P.Active{c, a, b, P.Work{n, entries, owed}}}, ticket, outcome) == P.idle(P.Active{c, a, b, P.Work{n, entries, owed}}) : P.Transition}

law retired_track_is_inert:
  for +c: P.Choice
  for +a: P.Access
  for +current: Nat
  for +retired: Nat
  for +prior: Nat
  for +track: Nat
  for +w: P.Work
  for different: {Nat.is_eq(current, retired) == False{} : Bool}
  {P.step(P.Live{P.Active{c, a, P.Binding{current, prior}, w}}, P.TrackChanged{retired, track}) == P.idle(P.Active{c, a, P.Binding{current, prior}, w}) : P.Transition}

def overlap(+track: Nat) -> P.State:
  s = publishing(1n, 1n, 1n, 1n, Nil{}, False{})
  off = after(P.step(s, P.Set{1n, False{}}))
  arrival = after(P.step(off, P.TrackChanged{1n, 1n+track}))
  after(P.step(arrival, P.Set{1n, True{}}))

def wait_then_write(s: P.State, first: Nat, a: P.Outcome, second: Nat, b: P.Outcome) -> P.Command & P.Command:
  +first_result = settled(s, first, a)
  (command(first_result), command(settled(after(first_result), second, b)))

law publish_first:
  for +track: Nat
  for publish_outcome: P.Outcome
  for mute_outcome: P.Outcome
  {wait_then_write(overlap(track), 1n, publish_outcome, 2n, mute_outcome) == (P.Idle{}, P.SetTrack{3n, 1n, 1n+track, True{}}) : P.Command & P.Command}

law mute_first:
  for +track: Nat
  for publish_outcome: P.Outcome
  for mute_outcome: P.Outcome
  {wait_then_write(overlap(track), 2n, mute_outcome, 1n, publish_outcome) == (P.Idle{}, P.SetTrack{3n, 1n, 1n+track, True{}}) : P.Command & P.Command}

law unknown_stale_repairs_off:
  for +control: Nat
  for +h: Nat
  for +t: Nat
  for +n: Nat
  for +id: Nat
  {command(settled(bound(P.Choice{False{}, False{}, False{}}, True{}, control, P.Binding{1n+h, 1n+t}, n, [P.Entry{id, P.Obsolete{}}], False{}), id, P.Unknown{})) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}

law off_refusal_reports_on_but_denies_arrival:
  for +control: Nat
  for +h: Nat
  for +t: Nat
  for +n: Nat
  for +id: Nat
  {reporting(after(settled(bound(P.Choice{False{}, False{}, False{}}, True{}, control, P.Binding{1n+h, 1n+t}, n, [P.Entry{id, P.Current{}}], False{}), id, P.Observed{True{}}))) == (P.Choice{False{}, True{}, False{}}, True{}) : P.Choice & Bool}

law forced_policy_mutes_arrival:
  for +c: P.Choice
  for +control: Nat
  for +h: Nat
  for +prior: Nat
  for +t: Nat
  for +n: Nat
  for entries: +List<P.Entry>
  for owed: Bool
  {command(P.step(bound(c, False{}, control, P.Binding{1n+h, prior}, n, entries, owed), P.TrackChanged{1n+h, 1n+t})) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}

law off_mutes_any_arrival:
  for +shown: Bool
  for +admitted: Bool
  for +eligible: Bool
  for +control: Nat
  for +h: Nat
  for +prior: Nat
  for +t: Nat
  for +n: Nat
  for +entries: +List<P.Entry>
  for +owed: Bool
  {command(P.step(bound(P.Choice{False{}, shown, admitted}, eligible, control, P.Binding{1n+h, prior}, n, entries, owed), P.TrackChanged{1n+h, 1n+t})) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}
