# Copyright 2026 Element Creations Ltd.
# SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial

import Base

# Safe Bend definitions must precede their callers, so step follows its event handlers.
type State is Data:
  Ended{}
  Live{session: Session}

type Session is Data:
  Active{decision: Decision, access: Access, binding: Binding, feedback: Feedback, work: Work}

type Intent is Data:
  Off{}
  On{admitted: Bool}

type Decision is Data:
  Decision{intent: Intent, revision: Nat}

type Access is Data:
  Access{eligible: Bool, epoch: Nat}

type Binding is Data:
  Binding{handler: Nat, track: Nat, incarnation: Nat, track_state: TrackState}

type TrackState is Data:
  Snapshot{}
  CurrentTrack{}
  Provisional{observation: Maybe<&2, Bool>}

type Feedback is Data:
  Feedback{reported: Bool, confidence: Maybe<&2, Bool>}

type Work is Data:
  Work{issued: Nat, pending: +List<Write>, repair: Bool}

type Write is Data:
  Write{ticket: Nat, revision: Nat, epoch: Nat, handler: Nat, track: Nat, incarnation: Nat, enabled: Bool}

type JoinDecision is Data:
  JoinDecision{revision: Nat, publish: Bool}

type MuteEvent is Data:
  Eligibility{available: Bool, forced: Bool}
  Set{control: Nat, enabled: Bool}
  Toggle{control: Nat}
  Attach{handler: Nat, track: Nat, seed: Maybe<&2, JoinDecision>}
  Detach{handler: Nat}
  TrackChanged{handler: Nat, track: Nat}
  Settled{ticket: Nat, outcome: Outcome}
  End{}

type Outcome is Data:
  Observed{enabled: Bool}
  Published{track: Nat, enabled: Bool}
  Unknown{}

type Command is Data:
  Idle{}
  Lobby{ticket: Nat, enabled: Bool}
  PublishOn{ticket: Nat, handler: Nat}
  SetTrack{ticket: Nat, handler: Nat, track: Nat, enabled: Bool}

type Transition is Data:
  Transition{state: State, command: Command, accepted: Maybe<&2, Bool>}

type View is Data:
  View{enabled: Bool, syncing: Bool, control: Nat, join: JoinDecision}

def wants_on(intent: Intent) -> Bool:
  match intent:
    case Off{}:
      False{}
    case On{_}:
      True{}

def permission(intent: Intent) -> Bool:
  match intent:
    case Off{}:
      False{}
    case On{admitted}:
      admitted

def choice(enabled: Bool, admitted: Bool) -> Intent:
  Bool.pick(Intent, enabled, On{admitted}, Off{})

def present(id: Nat) -> Bool:
  match id:
    case 0n:
      False{}
    case 1n+_:
      True{}

def empty(entries: +List<Write>) -> Bool:
  match entries:
    case Nil{}:
      True{}
    case Con{_, _}:
      False{}

def lobby() -> Binding:
  Binding{0n, 0n, 0n, CurrentTrack{}}

def initial(default_on: Bool) -> State:
  Live{Active{Decision{choice(default_on, False{}), 0n}, Access{False{}, 0n}, lobby(), Feedback{False{}, None{}}, Work{0n, Nil{}, False{}}}}

def awaiting(slot: TrackState) -> Bool:
  match slot:
    case Provisional{_}:
      True{}
    case _:
      False{}

def actuator(state: State) -> Nat:
  match state:
    case Live{Active{_, _, Binding{_, track, _, _}, _, _}}:
      track
    case Ended{}:
      0n

def view(state: State) -> View:
  match state:
    case Ended{}:
      View{False{}, False{}, 0n, JoinDecision{0n, False{}}}
    case Live{Active{Decision{intent, revision}, Access{+eligible, epoch}, Binding{_, _, _, slot}, Feedback{+reported, _}, Work{_, +entries, repair}}}:
      publish = permission(intent) && eligible && reported && empty(entries) && Bool.not(repair) && Bool.not(awaiting(slot))
      View{eligible && reported, eligible && Bool.not(empty(entries)), Bool.pick(Nat, eligible, epoch, 0n), JoinDecision{revision, publish}}

def idle(s: Session) -> Transition:
  Transition{Live{s}, Idle{}, None{}}

def accept(result: Transition, enabled: Bool) -> Transition:
  Transition{state, command, _} = result
  Transition{state, command, Some{enabled}}

def command(handler: Nat, track: Nat, +ticket: Nat, enabled: Bool) -> Command:
  match handler track:
    case 0n _:
      Lobby{ticket, enabled}
    case 1n+h 0n:
      PublishOn{ticket, 1n+h}
    case 1n+h 1n+t:
      SetTrack{ticket, 1n+h, 1n+t, enabled}

def retire_receipt(slot: TrackState) -> TrackState:
  match slot:
    case Provisional{_}:
      Provisional{None{}}
    case _:
      slot

def snapshot(b: Binding) -> Binding:
  Binding{h, t, inc, slot} = b
  Binding{h, t, inc, retire_receipt(slot)}

def writing_track(slot: TrackState) -> TrackState:
  match slot:
    case Provisional{_}:
      Provisional{None{}}
    case _:
      CurrentTrack{}

def issue(s: Session, +enabled: Bool, repair: Bool) -> Transition:
  Active{Decision{intent, +rev}, Access{eligible, +epoch}, Binding{+h, +t, +inc, slot}, f, Work{last, pending, _}} = s
  +id = {1n+last : Nat}
  entry = {Write{id, rev, epoch, h, t, inc, enabled} : Write}
  next = {Active{Decision{intent, rev}, Access{eligible, epoch}, Binding{h, t, inc, writing_track(slot)}, f, Work{id, entry <> pending, repair}} : Session}
  Transition{Live{next}, command(h, t, id, enabled), None{}}

def apply(target: Bool, +s: Session, repair: Bool) -> Transition:
  match target s:
    case False{} Active{d, a, Binding{1n+h, 0n, inc, slot}, f, Work{n, pending, _}}:
      idle(Active{d, a, Binding{1n+h, 0n, inc, slot}, f, Work{n, pending, repair}})
    case _ _:
      issue(s, target, repair)

def drain(s: Session) -> Transition:
  match s:
    case Active{Decision{+intent, rev}, Access{+eligible, epoch}, b, f, Work{n, Nil{}, True{}}}:
      apply(permission(intent) && eligible, Active{Decision{intent, rev}, Access{eligible, epoch}, b, f, Work{n, Nil{}, False{}}}, False{})
    case Active{d, a, b, f, w}:
      idle(Active{d, a, b, f, w})

def schedule(s: Session, due: Bool) -> Transition:
  Active{d, a, b, f, Work{n, entries, _}} = s
  drain(Active{d, a, b, f, Work{n, entries, due}})

def protect(+s: Session, due: Bool) -> Transition:
  match s:
    case Active{_, _, Binding{1n+_, 1n+_, _, _}, _, _}:
      issue(s, False{}, due)
    case _:
      idle(s)

def matches(confidence: Maybe<&2, Bool>, enabled: Bool) -> Bool:
  match confidence:
    case None{}:
      False{}
    case Some{value}:
      Bool.not(Bool.xor(value, enabled))

def needs_write(b: Binding, f: Feedback, +enabled: Bool) -> Bool:
  match b f:
    case Binding{_, _, _, Provisional{observation}} _:
      Bool.not(matches(observation, enabled))
    case Binding{_, 0n, _, _} Feedback{reported, _}:
      Bool.xor(reported, enabled)
    case Binding{_, 1n+_, _, _} Feedback{_, confidence}:
      Bool.not(matches(confidence, enabled))

def choice_feedback(enabled: Bool, b: Binding, f: Feedback) -> Feedback:
  match enabled b:
    case False{} Binding{1n+_, 0n, _, _}:
      Feedback{False{}, None{}}
    case _ _:
      f

def replace_choice(change: Bool, +s: Session, +enabled: Bool) -> Transition:
  match change:
    case False{}:
      idle(s)
    case True{}:
      Active{Decision{+intent, rev}, a, +b, +f, Work{n, +entries, prior}} = s
      rearm = enabled && wants_on(intent) && Bool.not(permission(intent))
      +busy = Bool.not(empty(entries))
      +binding = snapshot(b)
      +due = prior || busy || rearm || needs_write(binding, f, enabled)
      +next = {Active{Decision{choice(enabled, True{}), 1n+rev}, a, binding, choice_feedback(enabled, binding, f), Work{n, entries, due}} : Session}
      Bool.pick(Transition, Bool.not(enabled) && busy, protect(next, due), drain(next))

def choose(+s: Session, +enabled: Bool) -> Transition:
  Active{Decision{+intent, _}, _, b, f, Work{_, entries, _}} = s
  changed = Bool.xor(wants_on(intent), enabled) || (enabled && Bool.not(permission(intent)))
  retry = empty(entries) && needs_write(b, f, enabled)
  accept(replace_choice(changed || retry, s, enabled), enabled)

def request(valid: Bool, +s: Session, enabled: Bool) -> Transition:
  match valid:
    case True{}:
      choose(s, enabled)
    case False{}:
      idle(s)

def lose(s: Session) -> Transition:
  Active{Decision{intent, rev}, Access{_, epoch}, b, _, Work{n, +entries, owed}} = s
  +due = owed || Bool.not(empty(entries))
  protect(Active{Decision{choice(wants_on(intent), False{}), 1n+rev}, Access{False{}, 1n+epoch}, snapshot(b), Feedback{False{}, None{}}, Work{n, entries, due}}, due)

def needs_restored_mute(b: Binding, confidence: Maybe<&2, Bool>) -> Bool:
  match b:
    case Binding{1n+_, 1n+_, _, CurrentTrack{}}:
      Bool.not(matches(confidence, False{}))
    case Binding{1n+_, 1n+_, _, Provisional{observation}}:
      Bool.not(matches(observation, False{}))
    case _:
      False{}

def restore(s: Session) -> Transition:
  match s:
    case Active{Decision{intent, rev}, Access{_, epoch}, Binding{0n, _, _, _}, _, Work{n, _, _}}:
      +enabled = wants_on(intent)
      idle(Active{Decision{choice(enabled, True{}), 1n+rev}, Access{True{}, 1n+epoch}, lobby(), Feedback{enabled, Some{enabled}}, Work{n, Nil{}, False{}}})
    case Active{Decision{intent, rev}, Access{_, epoch}, +b, Feedback{+reported, +confidence}, Work{n, entries, owed}}:
      +enabled = wants_on(intent)
      due = owed || enabled || reported || needs_restored_mute(b, confidence)
      drain(Active{Decision{choice(enabled, True{}), 1n+rev}, Access{True{}, 1n+epoch}, snapshot(b), Feedback{reported, confidence}, Work{n, entries, due}})

def eligibility(was: Bool, now: Bool, s: Session) -> Transition:
  match was now:
    case True{} False{}:
      lose(s)
    case False{} True{}:
      restore(s)
    case _ _:
      idle(s)

def observed(+s: Session, +enabled: Bool) -> Session:
  Active{Decision{+intent, rev}, a, b, _, w} = s
  Active{Decision{choice(wants_on(intent), permission(intent) && enabled), rev}, a, b, Feedback{enabled, Some{enabled}}, w}

def failed(s: Session, enabled: Bool) -> Transition:
  Active{Decision{intent, rev}, a, b, Feedback{shown, _}, Work{n, pending, _}} = s
  +uncertain = {Active{Decision{choice(wants_on(intent), False{}), rev}, a, b, Feedback{shown, None{}}, Work{n, pending, False{}}} : Session}
  Bool.pick(Transition, enabled, protect(uncertain, False{}), idle(uncertain))

def attach_due(seed: Maybe<&2, JoinDecision>, +revision: Nat, +allowed: Bool, track: Nat) -> Bool:
  match seed:
    case None{}:
      allowed
    case Some{JoinDecision{issued, +publish}}:
      mismatch = Bool.xor(allowed, publish)
      refresh = allowed && publish && present(track) && Bool.not(Nat.is_eq(issued, revision))
      mismatch || refresh

def attach(s: Session, handler: Nat, +track: Nat, seed: Maybe<&2, JoinDecision>) -> Transition:
  Active{Decision{+intent, +rev}, Access{+eligible, epoch}, _, Feedback{shown, _}, Work{n, _, _}} = s
  due = attach_due(seed, rev, permission(intent) && eligible, track)
  drain(Active{Decision{intent, rev}, Access{eligible, epoch}, Binding{handler, track, 0n, Snapshot{}}, Feedback{shown, None{}}, Work{n, Nil{}, due}})

def detach(valid: Bool, +s: Session) -> Transition:
  match valid:
    case False{}:
      idle(s)
    case True{}:
      Active{Decision{+intent, rev}, Access{+eligible, epoch}, _, Feedback{+shown, _}, Work{n, _, _}} = s
      +enabled = permission(intent) && eligible
      drain(Active{Decision{intent, rev}, Access{eligible, epoch}, lobby(), Feedback{shown, Some{shown}}, Work{n, Nil{}, Bool.xor(enabled, shown)}})

def arrived(allowed: Bool, +s: Session, due: Bool) -> Transition:
  match allowed:
    case True{}:
      schedule(s, due)
    case False{}:
      protect(s, due)

def different_track(s: Session, +track: Nat) -> Transition:
  Active{Decision{+intent, rev}, Access{+eligible, epoch}, Binding{h, +prior, inc, slot}, Feedback{shown, _}, Work{n, +entries, owed}} = s
  +allowed = permission(intent) && eligible
  +due = owed || awaiting(slot) || (allowed && present(prior) && Bool.not(empty(entries)))
  next = {Active{Decision{intent, rev}, Access{eligible, epoch}, Binding{h, track, 1n+inc, CurrentTrack{}}, Feedback{shown, None{}}, Work{n, entries, due}} : Session}
  arrived(allowed, next, due)

def same_track(+s: Session) -> Transition:
  match s:
    case Active{d, a, Binding{h, t, inc, Provisional{Some{value}}}, f, w}:
      idle(observed(Active{d, a, Binding{h, t, inc, CurrentTrack{}}, f, w}, value))
    case Active{Decision{+intent, rev}, Access{+eligible, epoch}, Binding{h, t, inc, Provisional{None{}}}, f, Work{n, +entries, +due}}:
      +next = {Active{Decision{intent, rev}, Access{eligible, epoch}, Binding{h, t, inc, CurrentTrack{}}, f, Work{n, entries, due}} : Session}
      Bool.pick(Transition, empty(entries), arrived(permission(intent) && eligible, next, due), idle(next))
    case Active{Decision{+intent, rev}, Access{+eligible, epoch}, Binding{h, t, inc, Snapshot{}}, f, Work{n, entries, +due}}:
      arrived(permission(intent) && eligible, Active{Decision{intent, rev}, Access{eligible, epoch}, Binding{h, t, inc, CurrentTrack{}}, f, Work{n, entries, due}}, due)
    case _:
      idle(s)

def change_track(valid: Bool, +s: Session, +track: Nat) -> Transition:
  match valid:
    case False{}:
      idle(s)
    case True{}:
      Active{_, _, Binding{_, prior, _, _}, _, _} = s
      Bool.pick(Transition, Nat.is_eq(prior, track), same_track(s), different_track(s, track))

type Removal is Data:
  Removal{found: Maybe<&2, Write>, rest: +List<Write>}

def prepend(entry: Write, removal: Removal) -> Removal:
  Removal{found, rest} = removal
  Removal{found, entry <> rest}

def remove_entry(entries: +List<Write>, +ticket: Nat) -> Removal:
  match entries:
    case Nil{}:
      Removal{None{}, Nil{}}
    case Con{+entry, +tail}:
      Write{id, _, _, _, _, _, _} = entry
      Bool.pick(Removal, Nat.is_eq(id, ticket), Removal{Some{entry}, tail}, prepend(entry, remove_entry(tail, ticket)))

type Authority is Data:
  Obsolete{}
  Here{}
  FirstArrival{track: Nat}
  BeforeArrival{}

def destination(h: Nat, source: Nat, +start: Nat, +track: Nat, +inc: Nat) -> Authority:
  match h source:
    case 1n+_ 0n:
      before = Bool.pick(Authority, Nat.is_eq(start, inc) && Bool.not(present(track)), BeforeArrival{}, Obsolete{})
      Bool.pick(Authority, Nat.is_eq(1n+start, inc) && present(track), FirstArrival{track}, before)
    case _ _:
      Bool.pick(Authority, Nat.is_eq(source, track) && Nat.is_eq(start, inc), Here{}, Obsolete{})

def authority(entry: Write, s: Session) -> Authority:
  Write{id, rev, epoch, +h, source, start, _} = entry
  Active{Decision{_, now_rev}, Access{_, now_epoch}, Binding{now_handler, track, inc, _}, _, Work{latest, _, _}} = s
  current = Nat.is_eq(id, latest) && Nat.is_eq(rev, now_rev) && Nat.is_eq(epoch, now_epoch) && Nat.is_eq(h, now_handler)
  Bool.pick(Authority, current, destination(h, source, start, track, inc), Obsolete{})

def agrees(outcome: Outcome, target: Bool) -> Bool:
  match outcome:
    case Observed{value}:
      Bool.not(Bool.xor(value, target))
    case _:
      False{}

# The receipt can supply an actuator even after it loses authority to report.
def protectable_return(target: Bool, b: Binding, entry: Write, outcome: Outcome) -> Nat:
  match target b entry outcome:
    case False{} Binding{1n+handler, 0n, incarnation, _} Write{_, _, _, 1n+author, 0n, start, True{}} Published{track, _}:
      Bool.pick(Nat, Nat.is_eq(handler, author) && Nat.is_eq(incarnation, start), track, 0n)
    case _ _ _ _:
      0n

def stale_return(track: Nat, +s: Session, due: Bool) -> Transition:
  match track:
    case 0n:
      schedule(s, due)
    case 1n+t:
      Active{d, a, Binding{h, _, inc, _}, f, Work{n, +entries, owed}} = s
      issue(Active{d, a, Binding{h, 1n+t, 1n+inc, Provisional{None{}}}, f, Work{n, entries, owed}}, False{}, Bool.not(empty(entries)))

def obsolete(+entry: Write, +outcome: Outcome, +s: Session) -> Transition:
  Write{_, _, _, _, _, _, enabled} = entry
  Active{Decision{intent, _}, Access{eligible, _}, +b, f, Work{_, pending, owed}} = s
  +target = permission(intent) && eligible
  unconfirmed = empty(pending) && needs_write(b, f, target)
  due = owed || Bool.xor(enabled, target) || Bool.not(agrees(outcome, target)) || unconfirmed
  stale_return(protectable_return(target, b, entry, outcome), s, due)

def record_observation(+s: Session, value: Bool) -> Session:
  match s:
    case Active{d, a, Binding{h, t, inc, Provisional{_}}, f, w}:
      Active{d, a, Binding{h, t, inc, Provisional{Some{value}}}, f, w}
    case _:
      observed(s, value)

def complete(+s: Session, expected: Bool, +value: Bool) -> Transition:
  Active{_, _, _, _, Work{_, _, owed}} = s
  schedule(record_observation(s, value), owed && Bool.not(Bool.xor(expected, value)))

def buffer(s: Session, track: Nat, enabled: Bool) -> Transition:
  Active{d, a, Binding{h, _, inc, _}, f, w} = s
  idle(Active{d, a, Binding{h, track, 1n+inc, Provisional{Some{enabled}}}, f, w})

def write_value(entry: Write) -> Bool:
  Write{_, _, _, _, _, _, enabled} = entry
  enabled

def receipt(owner: Authority, +entry: Write, +outcome: Outcome, +s: Session) -> Transition:
  match owner:
    case Obsolete{}:
      obsolete(entry, outcome, s)
    case Here{}:
      match outcome:
        case Observed{value}:
          complete(s, write_value(entry), value)
        case _:
          failed(s, write_value(entry))
    case FirstArrival{current}:
      match outcome:
        case Published{returned, value}:
          Bool.pick(Transition, Nat.is_eq(current, returned), complete(s, True{}, value), schedule(s, True{}))
        case _:
          failed(s, write_value(entry))
    case BeforeArrival{}:
      match outcome:
        case Published{track, value}:
          buffer(s, track, value)
        case _:
          failed(s, write_value(entry))

def settle(removal: Removal, outcome: Outcome, +s: Session) -> Transition:
  match removal:
    case Removal{None{}, _}:
      idle(s)
    case Removal{Some{+entry}, rest}:
      Active{d, a, b, f, Work{n, _, owed}} = s
      receipt(authority(entry, s), entry, outcome, Active{d, a, b, f, Work{n, rest, owed}})

def dispatch(event: MuteEvent, +s: Session) -> Transition:
  match event:
    case Eligibility{available, forced}:
      Active{_, Access{eligible, _}, _, _, _} = s
      eligibility(eligible, available && Bool.not(forced), s)
    case Set{control, enabled}:
      Active{_, Access{eligible, epoch}, _, _, _} = s
      request(eligible && Nat.is_eq(epoch, control), s, enabled)
    case Toggle{control}:
      Active{_, Access{eligible, epoch}, _, Feedback{reported, _}, Work{_, pending, _}} = s
      request(eligible && Nat.is_eq(epoch, control) && empty(pending), s, Bool.not(reported))
    case Attach{handler, track, seed}:
      attach(s, handler, track, seed)
    case Detach{handler}:
      Active{_, _, Binding{current, _, _, _}, _, _} = s
      detach(Nat.is_eq(current, handler), s)
    case TrackChanged{handler, track}:
      Active{_, _, Binding{current, _, _, _}, _, _} = s
      change_track(Nat.is_eq(current, handler), s, track)
    case Settled{ticket, outcome}:
      Active{_, _, _, _, Work{_, pending, _}} = s
      settle(remove_entry(pending, ticket), outcome, s)
    case End{}:
      Transition{Ended{}, Idle{}, None{}}

def step(state: State, event: MuteEvent) -> Transition:
  match state:
    case Ended{}:
      Transition{Ended{}, Idle{}, None{}}
    case Live{s}:
      dispatch(event, s)
