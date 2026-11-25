# Copyright 2026 Element Creations Ltd.
# SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial

import Base

type State is Data:
  Ended{}
  Live{session: Session}

type Session is Data:
  Active{choice: Choice, access: Access, binding: Binding, work: Work}

type Choice is Data:
  Choice{intent: Bool, confirmed: Bool, admitted: Bool}

type Access is Data:
  Access{eligible: Bool, generation: Nat}

type Binding is Data:
  Binding{handler: Nat, track: Nat}

type Work is Data:
  Work{issued: Nat, outstanding: +List<Entry>, owed: Bool}

type Entry is Data:
  Entry{ticket: Nat, role: Role}

type Role is Data:
  Current{}
  Obsolete{}
  Protection{}

type MuteEvent is Data:
  Eligibility{available: Bool, forced: Bool}
  Set{control: Nat, enabled: Bool}
  Toggle{control: Nat}
  Attach{handler: Nat, track: Nat}
  Detach{handler: Nat}
  TrackChanged{handler: Nat, track: Nat}
  Settled{ticket: Nat, outcome: Outcome}
  End{}

type Outcome is Data:
  Observed{enabled: Bool}
  Published{enabled: Bool}
  Unknown{}

type Command is Data:
  Idle{}
  Lobby{ticket: Nat, enabled: Bool}
  PublishOn{ticket: Nat, handler: Nat}
  SetTrack{ticket: Nat, handler: Nat, track: Nat, enabled: Bool}

type Transition is Data:
  Transition{state: State, command: Command, accepted: Maybe<&2, Bool>}

type View is Data:
  View{enabled: Bool, syncing: Bool, control: Nat}

def empty(entries: +List<Entry>) -> Bool:
  match entries:
    case Nil{}:
      True{}
    case Con{_, _}:
      False{}

def intent_of(c: Choice) -> Bool:
  Choice{intent, _, _} = c
  intent

def eligible_of(a: Access) -> Bool:
  Access{eligible, _} = a
  eligible

def initial(default_on: Bool) -> State:
  Live{Active{Choice{default_on, False{}, False{}}, Access{False{}, 0n}, Binding{0n, 0n}, Work{0n, Nil{}, False{}}}}

def confirmed_of(c: Choice) -> Bool:
  Choice{_, confirmed, _} = c
  confirmed

def view(state: State) -> View:
  match state:
    case Ended{}:
      View{False{}, False{}, 0n}
    case Live{Active{c, Access{+eligible, epoch}, _, Work{_, entries, _}}}:
      View{eligible && confirmed_of(c), eligible && Bool.not(empty(entries)), Bool.pick(Nat, eligible, epoch, 0n)}

def idle(s: Session) -> Transition:
  Transition{Live{s}, Idle{}, None{}}

def issue(s: Session, cmd: Command) -> Transition:
  Transition{Live{s}, cmd, None{}}

def ordinary(binding: Binding, +ticket: Nat, target: Bool) -> Command:
  match binding:
    case Binding{0n, _}:
      Lobby{ticket, target}
    case Binding{1n+h, 0n}:
      Bool.pick(Command, target, PublishOn{ticket, 1n+h}, Lobby{ticket, False{}})
    case Binding{1n+h, 1n+t}:
      SetTrack{ticket, 1n+h, 1n+t, target}

def permitted(c: Choice) -> Bool:
  Choice{intent, _, admitted} = c
  intent && admitted

def allows(c: Choice, a: Access) -> Bool:
  eligible_of(a) && permitted(c)

# A replaced track wrapper can still write through the current publisher for its source.
def reconcile(s: Session) -> Transition:
  match s:
    case Active{+c, +a, +b, Work{+n, Nil{}, True{}}}:
      +ticket = {1n+n : Nat}
      issue(Active{c, a, b, Work{ticket, [Entry{ticket, Current{}}], False{}}}, ordinary(b, ticket, allows(c, a)))
    case Active{c, a, b, w}:
      idle(Active{c, a, b, w})

def invalidate(entries: +List<Entry>) -> +List<Entry>:
  match entries:
    case Nil{}:
      Nil{}
    case Con{Entry{id, Current{}}, rest}:
      Entry{id, Obsolete{}} <> invalidate(rest)
    case Con{entry, rest}:
      entry <> invalidate(rest)

def acknowledge(result: Transition, enabled: Bool) -> Transition:
  Transition{state, command, _} = result
  Transition{state, command, Some{enabled}}

def protect(+s: Session) -> Transition:
  match s:
    case Active{c, a, Binding{1n+h, 1n+t}, Work{n, entries, owed}}:
      +id = {1n+n : Nat}
      issue(Active{c, a, Binding{1n+h, 1n+t}, Work{id, Entry{id, Protection{}} <> entries, owed}}, SetTrack{id, 1n+h, 1n+t, False{}})
    case Active{c, a, b, w}:
      idle(Active{c, a, b, w})

def has_ordinary(entries: +List<Entry>) -> Bool:
  match entries:
    case Nil{}:
      False{}
    case Con{Entry{_, Protection{}}, tail}:
      has_ordinary(tail)
    case Con{_, _}:
      True{}

def apply_choice(b: Binding, urgent: Bool, +s: Session) -> Transition:
  match b urgent:
    case Binding{1n+h, 1n+t} True{}:
      protect(s)
    case _ _:
      reconcile(s)

def choose(s: Session, +enabled: Bool) -> Transition:
  Active{Choice{+intent, +confirmed, +admitted}, a, +b, Work{n, +entries, owed}} = s
  changed = Bool.xor(intent, enabled)
  retry = Bool.or(Bool.xor(confirmed, enabled), enabled && Bool.not(admitted))
  +supersede = changed || (enabled && Bool.not(admitted))
  +ordinary_pending = has_ordinary(entries)
  dirty = owed || (Bool.not(empty(entries)) && supersede) || (Bool.not(ordinary_pending) && retry)
  pending = Bool.pick(+List<Entry>, supersede, invalidate(entries), entries)
  urgent = intent && Bool.not(enabled) && ordinary_pending
  acknowledge(apply_choice(b, urgent, Active{Choice{enabled, confirmed, enabled}, a, b, Work{n, pending, dirty}}), enabled)

def request(valid: Bool, +s: Session, enabled: Bool) -> Transition:
  match valid:
    case True{}:
      choose(s, enabled)
    case False{}:
      idle(s)

def arrived(allowed: Bool, s: Session) -> Transition:
  match allowed:
    case True{}:
      idle(s)
    case False{}:
      protect(s)

def change_track(valid: Bool, +s: Session, track: Nat) -> Transition:
  match valid:
    case False{}:
      idle(s)
    case True{}:
      Active{+c, +a, Binding{handler, _}, work} = s
      arrived(allows(c, a), Active{c, a, Binding{handler, track}, work})

def lose(s: Session) -> Transition:
  Active{Choice{intent, _, _}, Access{_, epoch}, b, Work{n, entries, _}} = s
  protect(Active{Choice{intent, False{}, False{}}, Access{False{}, 1n+epoch}, b, Work{n, invalidate(entries), False{}}})

def restore(+s: Session) -> Transition:
  match s:
    case Active{Choice{+intent, _, _}, Access{_, epoch}, Binding{0n, _}, Work{n, entries, _}}:
      idle(Active{Choice{intent, intent, intent}, Access{True{}, 1n+epoch}, Binding{0n, 0n}, Work{n, invalidate(entries), False{}}})
    case Active{Choice{+intent, confirmed, _}, Access{_, epoch}, b, Work{n, entries, owed}}:
      reconcile(Active{Choice{intent, confirmed, intent}, Access{True{}, 1n+epoch}, b, Work{n, invalidate(entries), owed || Bool.xor(intent, confirmed)}})

def eligibility(was: Bool, now: Bool, s: Session) -> Transition:
  match was now:
    case True{} False{}:
      lose(s)
    case False{} True{}:
      restore(s)
    case _ _:
      idle(s)

def unconfirmed(c: Choice) -> Bool:
  Choice{intent, confirmed, _} = c
  Bool.xor(intent, confirmed)

def bind(s: Session, b: Binding) -> Transition:
  Active{+c, +a, _, Work{n, entries, owed}} = s
  handoff = Bool.not(empty(entries)) || owed
  reconcile(Active{c, a, b, Work{n, Nil{}, eligible_of(a) && handoff && unconfirmed(c)}})

def detach(valid: Bool, s: Session) -> Transition:
  match valid:
    case False{}:
      idle(s)
    case True{}:
      bind(s, Binding{0n, 0n})

type Removal is Data:
  Removal{role: Maybe<&2, Role>, rest: +List<Entry>}

def prepend(entry: Entry, removal: Removal) -> Removal:
  Removal{found, rest} = removal
  Removal{found, entry <> rest}

def remove_entry(entries: +List<Entry>, +ticket: Nat) -> Removal:
  match entries:
    case Nil{}:
      Removal{None{}, Nil{}}
    case Con{Entry{+id, +role}, +rest}:
      Bool.pick(Removal, Nat.is_eq(id, ticket), Removal{Some{role}, rest}, prepend(Entry{id, role}, remove_entry(rest, ticket)))

def may_disagree(outcome: Outcome, target: Bool) -> Bool:
  match outcome:
    case Unknown{}:
      True{}
    case Observed{value}:
      Bool.xor(value, target)
    case Published{_}:
      # A returned publication cannot attest to the order of intervening writes.
      True{}

def observed(c: Choice, outcome: Outcome) -> Choice:
  Choice{intent, confirmed, admitted} = c
  match outcome:
    case Observed{+value}:
      Choice{intent, value, admitted && value}
    case Published{+value}:
      Choice{intent, value, admitted && value}
    case Unknown{}:
      Choice{intent, confirmed, False{}}

def finish(role: Maybe<&2, Role>, rest: +List<Entry>, +s: Session, outcome: Outcome) -> Transition:
  match role:
    case None{}:
      idle(s)
    case Some{Current{}}:
      Active{c, a, b, Work{n, _, owed}} = s
      reconcile(Active{observed(c, outcome), a, b, Work{n, rest, owed}})
    case Some{_}:
      Active{+c, +a, b, Work{n, _, owed}} = s
      reconcile(Active{c, a, b, Work{n, rest, owed || may_disagree(outcome, allows(c, a))}})

def settle(removal: Removal, s: Session, outcome: Outcome) -> Transition:
  Removal{role, rest} = removal
  finish(role, rest, s, outcome)

def dispatch(event: MuteEvent, +s: Session) -> Transition:
  match event:
    case Eligibility{available, forced}:
      Active{_, Access{eligible, _}, _, _} = s
      eligibility(eligible, available && Bool.not(forced), s)
    case Set{control, enabled}:
      Active{_, Access{eligible, epoch}, _, _} = s
      request(eligible && Nat.is_eq(epoch, control), s, enabled)
    case Toggle{control}:
      Active{Choice{_, confirmed, _}, Access{eligible, epoch}, _, Work{_, entries, _}} = s
      request(eligible && Nat.is_eq(epoch, control) && empty(entries), s, Bool.not(confirmed))
    case Attach{handler, track}:
      bind(s, Binding{handler, track})
    case Detach{handler}:
      Active{_, _, Binding{id, _}, _} = s
      detach(Nat.is_eq(id, handler), s)
    case TrackChanged{handler, track}:
      Active{_, _, Binding{id, _}, _} = s
      change_track(Nat.is_eq(id, handler), s, track)
    case Settled{ticket, outcome}:
      Active{_, _, _, Work{_, entries, _}} = s
      settle(remove_entry(entries, ticket), s, outcome)
    case End{}:
      Transition{Ended{}, Idle{}, None{}}

def step(state: State, event: MuteEvent) -> Transition:
  match state:
    case Ended{}:
      Transition{Ended{}, Idle{}, None{}}
    case Live{s}:
      dispatch(event, s)
