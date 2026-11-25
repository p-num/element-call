# Copyright 2026 Element Creations Ltd.
# SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial

import Base
import ./MutePolicy.bend as P
import ./LAWS.bend as L

def reflexive(+n: Nat) -> {Nat.is_eq(n, n) == True{} : Bool}:
  match n:
    case 0n:
      {==}
    case 1n+p:
      reflexive(p)

def comparison(+n: Nat) -> {True{} == Nat.is_eq(n, n) : Bool}:
  Equal.sym(Bool, Nat.is_eq(n, n), True{}, reflexive(n))

def L.off_preempts_publish(c, h, t, n, ticket, rest, shown):
  -s = {P.Active{P.Choice{True{}, shown, True{}}, P.Access{True{}, 1n+c}, P.Binding{1n+h, 0n}, P.Work{n, P.Entry{ticket, P.Current{}} <> rest, False{}}} : P.Session}
  %comparison(c) : {L.command(P.step(L.after(P.request(_, s, False{})), P.TrackChanged{1n+h, 1n+t})) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}
  -muted = {P.Active{P.Choice{False{}, shown, False{}}, P.Access{True{}, 1n+c}, P.Binding{1n+h, 0n}, P.Work{n, P.Entry{ticket, P.Obsolete{}} <> P.invalidate(rest), True{}}} : P.Session}
  %comparison(h) : {L.command(P.change_track(_, muted, 1n+t)) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}
  {==}

def reconcile_reports(c: P.Choice, yes: Bool, control: Nat, b: P.Binding, n: Nat, rest: +List<P.Entry>, owed: Bool) -> {L.reporting(L.after(P.reconcile(P.Active{c, P.Access{yes, control}, b, P.Work{n, rest, owed}}))) == (c, yes && P.confirmed_of(c)) : P.Choice & Bool}:
  match rest owed:
    case Nil{} False{}:
      {==}
    case Nil{} True{}:
      {==}
    case Con{_, _} _:
      {==}

def L.stale_keeps_reporting(c, eligible, control, b, n, entries, owed, id, rest, outcome, found):
  -s = {P.Active{c, P.Access{eligible, control}, b, P.Work{n, entries, owed}} : P.Session}
  %Equal.sym(P.Removal, P.remove_entry(entries, id), P.Removal{Some{P.Obsolete{}}, rest}, found) : {L.reporting(L.after(P.settle(_, s, outcome))) == L.reporting(P.Live{s}) : P.Choice & Bool}
  reconcile_reports(c, eligible, control, b, n, rest, owed || P.may_disagree(outcome, P.allows(c, P.Access{eligible, control})))

def L.stale_control_is_inert(c, current, retired, b, work, enabled, different):
  -s = {P.Active{c, P.Access{True{}, current}, b, work} : P.Session}
  %Equal.sym(Bool, Nat.is_eq(current, retired), False{}, different) : {P.request(_, s, enabled) == P.idle(s) : P.Transition}
  {==}

def L.ended_is_inert(event):
  {==}

def L.known_track_preempts_enable(c, h, t, n, ticket, rest, shown):
  -s = {P.Active{P.Choice{True{}, shown, True{}}, P.Access{True{}, 1n+c}, P.Binding{1n+h, 1n+t}, P.Work{n, P.Entry{ticket, P.Current{}} <> rest, False{}}} : P.Session}
  %comparison(c) : {L.command(P.request(_, s, False{})) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}
  {==}

def reconcile_intent(intent: Bool, confirmed: Bool, admitted: Bool, a: P.Access, b: P.Binding, n: Nat, entries: +List<P.Entry>, owed: Bool) -> {P.intent_of(L.choice(L.after(P.reconcile(P.Active{P.Choice{intent, confirmed, admitted}, a, b, P.Work{n, entries, owed}})))) == intent : Bool}:
  match entries owed:
    case Nil{} False{}:
      {==}
    case Nil{} True{}:
      {==}
    case Con{_, _} _:
      {==}

def L.preserve_intent_when_forced(intent, shown, admitted, control, handler, track, issued, entries, owed):
  match handler track:
    case 0n _:
      {==}
    case 1n+h 0n:
      reconcile_intent(intent, False{}, intent, P.Access{True{}, 2n+control}, P.Binding{1n+h, 0n}, issued, P.invalidate(P.invalidate(entries)), Bool.xor(intent, False{}))
    case 1n+h 1n+t:
      {==}

def L.fresh_on_after_drain(c, handler, track, issued):
  -b = {P.Binding{1n+handler, 1n+track} : P.Binding}
  -s = {P.Active{P.Choice{False{}, False{}, False{}}, P.Access{True{}, 1n+c}, b, P.Work{issued, Nil{}, False{}}} : P.Session}
  %comparison(c) : {L.reporting(L.after(P.step(L.after(P.request(_, s, True{})), P.Settled{1n+issued, P.Observed{True{}}}))) == (P.Choice{True{}, True{}, True{}}, True{}) : P.Choice & Bool}
  -pending = {P.Active{P.Choice{True{}, False{}, True{}}, P.Access{True{}, 1n+c}, b, P.Work{1n+issued, [P.Entry{1n+issued, P.Current{}}], False{}}} : P.Session}
  %comparison(issued) : {L.reporting(L.after(P.settle(Bool.pick(P.Removal, _, P.Removal{Some{P.Current{}}, Nil{}}, P.Removal{None{}, [P.Entry{1n+issued, P.Current{}}]}), pending, P.Observed{True{}}))) == (P.Choice{True{}, True{}, True{}}, True{}) : P.Choice & Bool}
  {==}

def L.refusal_denies_arrival(c, h, t, n, id, shown):
  -s = {P.Active{P.Choice{True{}, shown, True{}}, P.Access{True{}, c}, P.Binding{1n+h, 0n}, P.Work{n, [P.Entry{id, P.Current{}}], False{}}} : P.Session}
  %comparison(id) : {L.command(P.step(L.after(P.settle(Bool.pick(P.Removal, _, P.Removal{Some{P.Current{}}, Nil{}}, P.Removal{None{}, [P.Entry{id, P.Current{}}]}), s, P.Observed{False{}})), P.TrackChanged{1n+h, 1n+t})) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}
  -refused = {P.Active{P.Choice{True{}, False{}, False{}}, P.Access{True{}, c}, P.Binding{1n+h, 0n}, P.Work{n, Nil{}, False{}}} : P.Session}
  %comparison(h) : {L.command(P.change_track(_, refused, 1n+t)) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}
  {==}

def L.refused_protection_stays_off(c, h, t, n, id, shown):
  -s = {P.Active{P.Choice{True{}, shown, False{}}, P.Access{True{}, c}, P.Binding{1n+h, 1n+t}, P.Work{n, [P.Entry{id, P.Protection{}}], False{}}} : P.Session}
  %comparison(id) : {L.command(P.settle(Bool.pick(P.Removal, _, P.Removal{Some{P.Protection{}}, Nil{}}, P.Removal{None{}, [P.Entry{id, P.Protection{}}]}), s, P.Observed{False{}})) == P.Idle{} : P.Command}
  {==}

def L.missing_ticket_is_inert(c, a, b, n, entries, owed, ticket, outcome, rest, absent):
  -s = {P.Active{c, a, b, P.Work{n, entries, owed}} : P.Session}
  %Equal.sym(P.Removal, P.remove_entry(entries, ticket), P.Removal{None{}, rest}, absent) : {P.settle(_, s, outcome) == P.idle(s) : P.Transition}
  {==}

def L.retired_track_is_inert(c, a, current, retired, prior, track, w, different):
  -s = {P.Active{c, a, P.Binding{current, prior}, w} : P.Session}
  %Equal.sym(Bool, Nat.is_eq(current, retired), False{}, different) : {P.change_track(_, s, track) == P.idle(s) : P.Transition}
  {==}

def L.publish_first(track, publish_outcome, mute_outcome):
  {==}

def L.mute_first(track, publish_outcome, mute_outcome):
  {==}

def L.unknown_stale_repairs_off(control, h, t, n, id):
  -s = {P.Active{P.Choice{False{}, False{}, False{}}, P.Access{True{}, control}, P.Binding{1n+h, 1n+t}, P.Work{n, [P.Entry{id, P.Obsolete{}}], False{}}} : P.Session}
  %comparison(id) : {L.command(P.settle(Bool.pick(P.Removal, _, P.Removal{Some{P.Obsolete{}}, Nil{}}, P.Removal{None{}, [P.Entry{id, P.Obsolete{}}]}), s, P.Unknown{})) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}
  {==}

def L.off_refusal_reports_on_but_denies_arrival(control, h, t, n, id):
  -s = {P.Active{P.Choice{False{}, False{}, False{}}, P.Access{True{}, control}, P.Binding{1n+h, 1n+t}, P.Work{n, [P.Entry{id, P.Current{}}], False{}}} : P.Session}
  %comparison(id) : {L.reporting(L.after(P.settle(Bool.pick(P.Removal, _, P.Removal{Some{P.Current{}}, Nil{}}, P.Removal{None{}, [P.Entry{id, P.Current{}}]}), s, P.Observed{True{}}))) == (P.Choice{False{}, True{}, False{}}, True{}) : P.Choice & Bool}
  {==}

def L.forced_policy_mutes_arrival(c, control, h, prior, t, n, entries, owed):
  -s = {P.Active{c, P.Access{False{}, control}, P.Binding{1n+h, prior}, P.Work{n, entries, owed}} : P.Session}
  %comparison(h) : {L.command(P.change_track(_, s, 1n+t)) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}
  {==}

def no_permission(eligible: Bool) -> {False{} == (eligible && False{}) : Bool}:
  match eligible:
    case True{}:
      {==}
    case False{}:
      {==}

def L.off_mutes_any_arrival(shown, admitted, eligible, control, h, prior, t, n, entries, owed):
  -c = {P.Choice{False{}, shown, admitted} : P.Choice}
  -a = {P.Access{eligible, control} : P.Access}
  -w = {P.Work{n, entries, owed} : P.Work}
  -s = {P.Active{c, a, P.Binding{1n+h, prior}, w} : P.Session}
  %comparison(h) : {L.command(P.change_track(_, s, 1n+t)) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}
  %no_permission(eligible) : {L.command(P.arrived(_, P.Active{c, a, P.Binding{1n+h, 1n+t}, w})) == P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}
  {==}
