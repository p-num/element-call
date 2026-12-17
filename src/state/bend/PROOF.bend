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

def L.off_preempts_publish(t):
  {==}

def L.denied_arrival_preempts_all_pending_writes(intent, eligible, epoch, rev, h, prior, t, inc, slot, f, n, pending, owed, denied, different):
  match f:
    case P.Feedback{shown, confidence, unavailable}:
      -d = {P.Decision{intent, rev} : P.Decision}
      -a = {P.Access{eligible, epoch, False{}} : P.Access}
      -s = {P.Active{d, a, P.Binding{1n+h, prior, inc, slot}, P.Feedback{shown, confidence, unavailable}, P.Work{n, pending, owed}} : P.Session}
      -cmd = {P.SetTrack{1n+n, 1n+h, 1n+t, False{}} : P.Command}
      %comparison(h) : {L.command(P.change_track(_, s, 1n+t)) == cmd : P.Command}
      %Equal.sym(Bool, Nat.is_eq(prior, 1n+t), False{}, different) : {L.command(Bool.pick(P.Transition, _, P.same_track(s), P.different_track(s, 1n+t))) == cmd : P.Command}
      -allowed = P.permission(intent) && eligible
      -due = owed || P.awaiting(slot) || (allowed && P.present(prior) && Bool.not(P.empty(pending)))
      -next = {P.Active{d, a, P.Binding{1n+h, 1n+t, 1n+inc, P.CurrentTrack{}}, P.Feedback{shown, None{}, unavailable}, P.Work{n, pending, due}} : P.Session}
      %Equal.sym(Bool, allowed, False{}, denied) : {L.command(P.arrived(_, next, due)) == cmd : P.Command}
      {==}

def L.first_snapshot_is_protected_once():
  {==}

def L.initial_announced_snapshot_receives_off():
  {==}

def L.known_track_preempts_enable():
  {==}

def L.current_protective_mute_reports_off(t):
  -entry = {P.Write{4n, 3n, 1n, 1n, 2n+t, 2n, False{}} : P.Write}
  -s = {P.Active{P.Decision{P.Off{}, 3n}, P.Access{True{}, 1n, False{}}, P.Binding{1n, 2n+t, 2n, P.CurrentTrack{}}, P.Feedback{True{}, None{}, False{}}, P.Work{4n, Nil{}, False{}}} : P.Session}
  %comparison(t) : {L.effect(P.receipt(Bool.pick(P.Authority, _ && True{}, P.Here{}, P.Obsolete{}), entry, P.Observed{False{}}, s)) == L.Effect{False{}, False{}, P.Idle{}} : L.Effect}
  {==}

def L.previous_protection_cannot_report(outcome):
  {==}

def L.current_protection_reports_after_older_receipt(outcome):
  match outcome:
    case P.Observed{True{}}:
      {==}
    case P.Observed{False{}}:
      {==}
    case P.Published{_, _}:
      {==}
    case P.Unknown{}:
      {==}

def L.older_matching_mute_repairs_current_refusal():
  {==}

def L.repair_after_refusal_runs_once(value):
  match value:
    case True{}:
      {==}
    case False{}:
      {==}

def L.replaced_enable_needs_current_track(outcome):
  {==}

def L.returned_to_same_wrapper_needs_new_incarnation(outcome):
  {==}

def L.replaced_publication_cannot_confirm(outcome):
  {==}

def L.current_unknown_publication_protects_known_track(t):
  {==}

def L.current_unknown_track_enable_protects_known_track():
  {==}

def L.unknown_protection_waits_for_new_event():
  {==}

def L.explicit_off_after_unknown_protection_retries():
  {==}

def L.first_arrival_uses_returned_publication(value):
  match value:
    case True{}:
      {==}
    case False{}:
      {==}

def L.mismatched_return_needs_current_track(t, value):
  {==}

def L.early_receipt_waits_for_identity(value):
  {==}

def L.matching_notification_consumes_receipt(value):
  match value:
    case True{}:
      {==}
    case False{}:
      {==}

def L.different_notification_repairs_early_receipt(t, value):
  {==}

def L.off_can_control_unannounced_returned_track(value):
  {==}

def L.publish_first(t, publication, mute):
  {==}

def L.mute_first(t, publication, mute):
  {==}

def L.held_enable_cannot_report_while_off(outcome):
  {==}

def L.unknown_stale_enable_repairs_off_after_drain(t):
  -entry = {P.Write{2n, 3n, 1n, 1n, 1n+t, 1n, False{}} : P.Write}
  -old = {P.Write{1n, 2n, 1n, 1n, 0n, 0n, True{}} : P.Write}
  -s = {P.Active{P.Decision{P.Off{}, 3n}, P.Access{True{}, 1n, False{}}, P.Binding{1n, 1n+t, 1n, P.CurrentTrack{}}, P.Feedback{False{}, None{}, False{}}, P.Work{2n, [old], True{}}} : P.Session}
  %comparison(t) : {L.effect(L.settle(L.after(P.receipt(Bool.pick(P.Authority, _ && True{}, P.Here{}, P.Obsolete{}), entry, P.Observed{False{}}, s)), 1n, P.Unknown{})) == L.Effect{False{}, False{}, P.SetTrack{3n, 1n, 1n+t, False{}}} : L.Effect}
  {==}

def L.fresh_on_after_drain(first, second):
  {==}

def L.refused_on_denies_arrival_without_retry(t):
  {==}

def L.refused_off_reports_on_without_capture_permission():
  {==}

def L.refused_protection_waits_for_new_event(value):
  match value:
    case True{}:
      {==}
    case False{}:
      {==}

def L.pending_lobby_off_excludes_join():
  {==}

def L.stable_on_uses_issued_join_seed(t):
  match t:
    case 0n:
      {==}
    case 1n+_:
      {==}

def L.pending_on_hands_off_once():
  {==}

def L.superseded_lobby_receipt_is_inert(outcome):
  {==}

def L.newer_off_controls_track_from_issued_on_seed(t):
  {==}

def L.newer_on_reconciles_issued_off_seed():
  {==}

def L.duplicate_completion_is_inert(outcome):
  {==}

def L.stale_control_is_inert(d, epoch, old, b, f, w, enabled, different):
  -s = {P.Active{d, P.Access{True{}, epoch, False{}}, b, f, w} : P.Session}
  %Equal.sym(Bool, Nat.is_eq(epoch, old), False{}, different) : {P.request(_, s, enabled) == P.idle(s) : P.Transition}
  {==}

def L.retired_track_is_inert(d, a, h, old, prior, inc, slot, f, w, t, different):
  -s = {P.Active{d, a, P.Binding{h, prior, inc, slot}, f, w} : P.Session}
  %Equal.sym(Bool, Nat.is_eq(h, old), False{}, different) : {P.change_track(_, s, t) == P.idle(s) : P.Transition}
  {==}

def L.missing_ticket_is_inert(d, a, b, f, n, entries, owed, ticket, outcome, rest, absent):
  -s = {P.Active{d, a, b, f, P.Work{n, entries, owed}} : P.Session}
  %Equal.sym(P.Removal, P.remove_entry(entries, ticket), P.Removal{None{}, rest}, absent) : {P.settle(_, outcome, s) == P.idle(s) : P.Transition}
  {==}

def apply_preserves_reporting(+target: Bool, +d: P.Decision, +a: P.Access, b: P.Binding, +f: P.Feedback, n: Nat) -> {L.reporting(L.after(P.apply(target, P.Active{d, a, b, f, P.Work{n, Nil{}, False{}}}, False{}))) == L.Reporting{d, a, f} : L.Reporting}:
  match target d a b:
    case True{} P.Decision{_, _} P.Access{_, _, _} P.Binding{_, _, _, _}:
      {==}
    case False{} P.Decision{_, _} P.Access{_, _, _} P.Binding{0n, _, _, _}:
      {==}
    case False{} P.Decision{_, _} P.Access{_, _, _} P.Binding{1n+_, 0n, _, _}:
      {==}
    case False{} P.Decision{_, _} P.Access{_, _, _} P.Binding{1n+_, 1n+_, _, _}:
      {==}

def drain_preserves_reporting(+d: P.Decision, +a: P.Access, b: P.Binding, +f: P.Feedback, n: Nat, pending: +List<P.Write>, due: Bool) -> {L.reporting(L.after(P.drain(P.Active{d, a, b, f, P.Work{n, pending, due}}))) == L.Reporting{d, a, f} : L.Reporting}:
  match d a pending due:
    case P.Decision{intent, rev} P.Access{eligible, epoch, False{}} Nil{} True{}:
      apply_preserves_reporting(P.permission(intent) && eligible, P.Decision{intent, rev}, P.Access{eligible, epoch, False{}}, b, f, n)
    case P.Decision{_, _} P.Access{_, _, True{}} Nil{} _:
      {==}
    case P.Decision{_, _} P.Access{_, _, False{}} Nil{} False{}:
      {==}
    case P.Decision{_, _} P.Access{_, _, _} Con{_, _} _:
      {==}

def stale_return_preserves_reporting(track: Nat, +d: P.Decision, +a: P.Access, +b: P.Binding, +f: P.Feedback, +n: Nat, +pending: +List<P.Write>, +owed: Bool, +due: Bool) -> {L.reporting(L.after(P.stale_return(track, P.Active{d, a, b, f, P.Work{n, pending, owed}}, due))) == L.Reporting{d, a, f} : L.Reporting}:
  match track:
    case 0n:
      drain_preserves_reporting(d, a, b, f, n, pending, due)
    case 1n+_:
      match d a b:
        case P.Decision{_, _} P.Access{_, _, _} P.Binding{_, _, _, _}:
          {==}

def obsolete_preserves_reporting(+write: P.Write, +d: P.Decision, +a: P.Access, +b: P.Binding, +f: P.Feedback, n: Nat, +pending: +List<P.Write>, +owed: Bool, +outcome: P.Outcome) -> {L.reporting(L.after(P.obsolete(write, outcome, P.Active{d, a, b, f, P.Work{n, pending, owed}}))) == L.Reporting{d, a, f} : L.Reporting}:
  match write d a:
    case P.Write{id, revision, issued_epoch, h, source, start, +enabled} P.Decision{intent, rev} P.Access{eligible, epoch, held}:
      +target = P.permission(intent) && eligible
      unknown = P.empty(pending) && P.needs_write(b, f, target)
      due = owed || Bool.xor(enabled, target) || Bool.not(P.agrees(outcome, target)) || unknown
      entry = {P.Write{id, revision, issued_epoch, h, source, start, enabled} : P.Write}
      stale_return_preserves_reporting(P.protectable_return(target, b, entry, outcome), P.Decision{intent, rev}, P.Access{eligible, epoch, held}, b, f, n, pending, owed, due)

def L.stale_keeps_reporting(d, a, b, f, n, entries, owed, ticket, outcome, rest, write, found, stale):
  -s = {P.Active{d, a, b, f, P.Work{n, entries, owed}} : P.Session}
  -next = {P.Active{d, a, b, f, P.Work{n, rest, owed}} : P.Session}
  %Equal.sym(P.Removal, P.remove_entry(entries, ticket), P.Removal{Some{write}, rest}, found) : {L.reporting(L.after(P.settle(_, outcome, s))) == L.Reporting{d, a, f} : L.Reporting}
  %Equal.sym(P.Authority, P.authority(write, s), P.Obsolete{}, stale) : {L.reporting(L.after(P.receipt(_, write, outcome, next))) == L.Reporting{d, a, f} : L.Reporting}
  obsolete_preserves_reporting(write, d, a, b, f, n, rest, owed, outcome)

def drain_keeps_intent(+d: P.Decision, +a: P.Access, +b: P.Binding, +f: P.Feedback, +n: Nat, +pending: +List<P.Write>, +due: Bool) -> {L.intent(L.after(P.drain(P.Active{d, a, b, f, P.Work{n, pending, due}}))) == L.report_intent(L.Reporting{d, a, f}) : Bool}:
  -s = {P.Active{d, a, b, f, P.Work{n, pending, due}} : P.Session}
  %Equal.sym(L.Reporting, L.reporting(L.after(P.drain(s))), L.Reporting{d, a, f}, drain_preserves_reporting(d, a, b, f, n, pending, due)) : {L.report_intent(_) == L.report_intent(L.Reporting{d, a, f}) : Bool}
  {==}

def L.preserve_intent_when_forced(decision, rev, epoch, b, f, w):
  match decision b w:
    case P.Off{} P.Binding{0n, _, _, _} P.Work{_, _, _}:
      {==}
    case P.On{_} P.Binding{0n, _, _, _} P.Work{_, _, _}:
      {==}
    case P.Off{} P.Binding{1n+_, 1n+_, _, _} P.Work{_, _, _}:
      {==}
    case P.On{_} P.Binding{1n+_, 1n+_, _, _} P.Work{_, _, _}:
      {==}
    case P.Off{} P.Binding{1n+h, 0n, inc, slot} P.Work{n, +pending, owed}:
      due = owed || Bool.not(P.empty(pending)) || False{} || False{} || False{}
      drain_keeps_intent(P.Decision{P.Off{}, 2n+rev}, P.Access{True{}, 2n+epoch, False{}}, P.Binding{1n+h, 0n, inc, P.retire_receipt(P.retire_receipt(slot))}, P.Feedback{False{}, None{}, False{}}, n, pending, due)
    case P.On{_} P.Binding{1n+h, 0n, inc, slot} P.Work{n, +pending, owed}:
      due = owed || Bool.not(P.empty(pending)) || True{} || False{} || False{}
      drain_keeps_intent(P.Decision{P.On{True{}}, 2n+rev}, P.Access{True{}, 2n+epoch, False{}}, P.Binding{1n+h, 0n, inc, P.retire_receipt(P.retire_receipt(slot))}, P.Feedback{False{}, None{}, False{}}, n, pending, due)

def L.restoration_retries_an_uncertain_known_off():
  {==}

def L.obsolete_completion_after_restoration_cannot_report(outcome):
  {==}

def L.ended_is_inert(event):
  {==}

def L.returned_track_gets_off_before_notification(t, old_value):
  {==}

def L.seeded_off_reports_before_notification():
  {==}

def L.seeded_off_skips_publication():
  {==}

def L.next_seeded_toggle_can_publish():
  {==}

def L.protecting_return_holds_actuator(t, old_value):
  {==}

def L.unknown_return_protection_stops():
  {==}

def L.unknown_return_protection_allows_explicit_off_retry():
  {==}

def L.refusal_of_return_protection_allows_explicit_off_retry():
  {==}

def L.protection_before_announcement_keeps_reporting(value):
  {==}

def L.matching_announcement_after_protection_reports(value):
  match value:
    case True{}:
      {==}
    case False{}:
      {==}

def L.matching_announcement_preserves_live_protection():
  {==}

def L.protection_after_matching_announcement_reports(value):
  match value:
    case True{}:
      {==}
    case False{}:
      {==}

def L.replacement_before_protection_keeps_reporting(value):
  {==}

def L.replacement_after_protection_requires_own_mute(value):
  {==}

def L.current_on_waits_for_return_protection():
  {==}

def L.drained_return_protection_grants_current_on(old):
  {==}

def L.new_on_discards_unannounced_observation(old_value):
  match old_value:
    case True{}:
      {==}
    case False{}:
      {==}

def L.fresh_on_succeeds_on_retained_actuator(old_value):
  match old_value:
    case True{}:
      {==}
    case False{}:
      {==}

def L.forced_loss_discards_unannounced_observation():
  {==}

def L.removed_notification_prevents_return_adoption(t, value):
  {==}

def L.retired_handler_prevents_return_adoption(t, value):
  {==}

def L.duplicate_publication_cannot_replace_actuator(t, value):
  {==}

def L.teardown_releases_actuator():
  {==}

def L.returned_protection_keeps_pending_writes(prior, t, old):
  {==}

def L.wrong_publisher_cannot_supply_actuator(t, old):
  {==}

def L.intervening_incarnation_cannot_adopt_return(inc, t, old):
  {==}

def L.ineligible_return_protects_saved_on(t, old_value):
  {==}


def L.hold_blocks_publish_but_keeps_saved_on():
  {==}


def L.held_control_accepts_on_without_device_or_publish():
  {==}


def L.off_during_hold_protects_late_return_after_release():
  {==}


def L.unavailable_capture_keeps_accepted_on():
  {==}


def L.recovery_is_distinct_from_accepted_on():
  {==}


def L.current_recovery_restores_on():
  {==}


def L.recovery_does_not_restore_after_off():
  {==}


def L.unrelated_recovery_cannot_restore_on():
  {==}


def L.hold_release_retains_sdk_on_before_enumeration():
  {==}


def L.forced_mute_during_enumeration_gap_revokes_sdk_on():
  {==}


def L.hold_off_cannot_reappear_during_enumeration_gap():
  {==}


def L.enumerating_after_hold_preserves_sdk_on():
  {==}


def L.host_off_revokes_sdk_on_during_enumeration_gap():
  {==}


def L.host_on_does_not_bypass_missing_devices():
  {==}


def L.stale_renderer_set_cannot_override_retained_intent():
  {==}


def L.input_return_does_not_restore_revoked_sdk_on():
  {==}
