function word_to_u32(w) {
  let x = 0;
  for (let i = 0; w.$ === "WCon"; i++) {
    x |= Number(w.head) << i;
    w = w.tail;
  }
  return x >>> 0;
}

function u32_to_word(x) {
  let w = {$: "WNil"};
  for (let i = 31; i >= 0; i--) {
    w = {$: "WCon", head: ((x >>> i) & 1) === 1, tail: w};
  }
  return w;
}

function cmp_new(a, b) {
  return {$: a < b ? "LT" : a === b ? "EQ" : "GT"};
}

function tup_new(a, b) {
  return {$: "Tuple", fst: a, snd: b};
}

function nat_divmod(a, b) {
  return tup_new(b && Math.trunc(a / b), b ? a % b : a);
}

function nat_chk(n) {
  if (n > 281474976710655) {
    throw "bend: a Nat past the largest immediate 2^48-1";
  }
  return n;
}

function nat_in(n) {
  if (!Number.isInteger(n) || n < 0 || n > 2 ** 53) {
    throw "bend: expected a Nat host number: an integer from 0 to 2^53";
  }
  return n;
}

function f32_show(x) {
  let s = "nan";
  for (let p = 1; x === x && p <= 9 && f32_round(s) !== x; p += 1) {
    s = String(Number(x.toExponential(p - 1)));
  }
  return (Object.is(x, -0) ? "-0" : s).replace("Infinity", "inf");
}

function f32_bits(x) {
  return new Uint32Array(new Float32Array([x]).buffer)[0];
}

function f32_from_bits(u) {
  return new Float32Array(new Uint32Array([u]).buffer)[0];
}

function f32_read(s) {
  const re = /^[\t\n\v\f\r ]*[+-]?((\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?|inf(inity)?|nan)$/i;
  return re.test(s) ? {$: "Some", value: f32_round(
    s.replace(/inf\w*/i, "Infinity"))} : {$: "None"};
}

const f32_round = function f32_round(s) {
  const d = Number(s);
  const a = Math.abs(d);
  const f = Math.fround(a);
  const g = 2 * a - Math.min(f, 2 ** 128);
  if (g === f || Math.fround(g) !== g || g === Infinity) {
    return Math.sign(d) * f;
  }
  let k = 0;
  while (a * 2 ** k % 1 !== 0) {
    k += 1;
  }
  const [, i, r, e] = /(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(s);
  const n = Number(e ?? 0) - r.length;
  const x = BigInt(i + r) * 2n ** BigInt(k) * 10n ** BigInt(Math.max(n, 0));
  const y = BigInt(a * 2 ** k) * 10n ** BigInt(Math.max(-n, 0));
  return Math.sign(d) * (x === y || x > y !== g > f ? f : g);
};

const char_new = function char_new(c) {
  return c < 55296 || c >= 57344 && c <= 1114111 ? String.fromCodePoint(c) : String.fromCharCode(56320, c >>> 22, c >>> 11 & 2047, c & 2047);
};

function char_len(s, at = 0) {
  return s[at] === "\uDC00" ? 4 : s.codePointAt(at) > 0xFFFF ? 2 : 1;
}

function char_code(s) {
  return s.length < 4 ? s.codePointAt(0)
    : (s.charCodeAt(1) << 22 | s.charCodeAt(2) << 11 | s.charCodeAt(3)) >>> 0;
}

function string_contains(s, p) {
  // A match starts at a Char, not inside a packed U32 code.
  for (let at = 0; at <= s.length; at += char_len(s, at)) {
    if (s.startsWith(p, at)) {
      return true;
    }
  }
  return false;
}

function str_out(s) {
  return s.replace(/\uDC00[^]{3}/gu, "\uFFFD");
}

function str_in(s) {
  return s.replace(/\p{Cs}/gu, "\uFFFD");
}

// Array
// =====

function array_new(d, v, lgs) {
  if (d > 31 - lgs) {
    throw "bend: an array past the deepest block class 31 (depth + log2 words per cell)";
  }
  return Array(2 ** d).fill(v);
}

function array_node(a, b) {
  if (a.length !== b.length) {
    throw "bend: runtime fail-stop";
  }
  return a.concat(b);
}

function array_rmw(a, i, f) {
  const old = a[i %= a.length];
  a[i] = f(old);
  return tup_new(a, old);
}

// Run
// ===

function run_tail(f, x) {
  return {$: "$JMP", f: f.j?.f === f ? f.j : f, x};
}

function run_clo(j) {
  const f = (x) => run_loop(j(x));
  f.j = j;
  j.f = f;
  return f;
}

function run_loop(r) {
  while (r !== null && typeof r === "object" && r.$ === "$JMP") {
    r = r.f(r.x);
  }
  return r;
}

function run_lib(f, n) {
  return (...a) => a.length < n ? run_lib((...b) => f(...a, ...b), n - a.length)
    : run_loop(f(...a));
}

// Effect
// ======

const $0eff = Object.create(null);
const io_file_append = new Set();

function io_eff(k, run) {
  if (arguments.length > 2) {
    throw new Error("bend: " + k + " takes no need: an effect that waits parks itself");
  }
  if (k in $0eff) {
    throw new Error("bend: two effects register " + k);
  }
  $0eff[k] = run;
}
// Program
// =======

function $empty(_entries_0) {
  if (_entries_0.$ === "Nil") {
    return true;
  } else {
    return false;
  }
}

function $intent_of(_c_0) {
  const _intent_0 = _c_0["intent"];
  return _intent_0;
}

function $eligible_of(_a_0) {
  const _eligible_0 = _a_0["eligible"];
  return _eligible_0;
}

function $initial(_default_on_0) {
  return {$: "Live", "session": {$: "Active", "choice": {$: "Choice", "intent": _default_on_0, "confirmed": false, "admitted": false}, "access": {$: "Access", "eligible": false, "generation": 0}, "binding": {$: "Binding", "handler": 0, "track": 0}, "work": {$: "Work", "issued": 0, "outstanding": {$: "Nil"}, "owed": false}}};
}

function $confirmed_of(_c_0) {
  const _confirmed_0 = _c_0["confirmed"];
  return _confirmed_0;
}

function $view(_state_0) {
  if (_state_0.$ === "Ended") {
    return {$: "View", "enabled": false, "syncing": false, "control": 0};
  } else {
    const _t_0 = _state_0["session"];
    const _c_0 = _t_0["choice"];
    const _t_1 = _t_0["access"];
    const _eligible_0 = _t_1["eligible"];
    const _epoch_0 = _t_1["generation"];
    const _t_2 = _t_0["work"];
    const _entries_0 = _t_2["outstanding"];
    return {$: "View", "enabled": $$Bool_and(_eligible_0, $$confirmed_of(_c_0)), "syncing": $$Bool_and(_eligible_0, $$Bool_not($$empty(_entries_0))), "control": $$Bool_pick(_eligible_0, _epoch_0, 0)};
  }
}

function $idle(_s_0) {
  return {$: "Transition", "state": {$: "Live", "session": _s_0}, "command": {$: "Idle"}, "accepted": {$: "None"}};
}

function $issue(_s_0, _cmd_0) {
  return {$: "Transition", "state": {$: "Live", "session": _s_0}, "command": _cmd_0, "accepted": {$: "None"}};
}

function $ordinary(_binding_0, _ticket_0, _target_0) {
  const _t_0 = _binding_0["handler"];
  if (_t_0 == 0) {
    return {$: "Lobby", "ticket": _ticket_0, "enabled": _target_0};
  } else {
    const _t_1 = _binding_0["track"];
    if (_t_1 == 0) {
      return $Bool_pick(_target_0, {$: "PublishOn", "ticket": _ticket_0, "handler": _t_0}, {$: "Lobby", "ticket": _ticket_0, "enabled": false});
    } else {
      return {$: "SetTrack", "ticket": _ticket_0, "handler": _t_0, "track": _t_1, "enabled": _target_0};
    }
  }
}

function $permitted(_c_0) {
  const _intent_0 = _c_0["intent"];
  const _admitted_0 = _c_0["admitted"];
  return $Bool_and(_intent_0, _admitted_0);
}

function $allows(_c_0, _a_0) {
  return $Bool_and($$eligible_of(_a_0), $$permitted(_c_0));
}

function $reconcile(_s_0) {
  const _c_0 = _s_0["choice"];
  const _a_0 = _s_0["access"];
  const _b_0 = _s_0["binding"];
  const _t_0 = _s_0["work"];
  const _n_0 = _t_0["issued"];
  const _t_1 = _t_0["outstanding"];
  if (_t_1.$ === "Nil") {
    const _t_2 = _t_0["owed"];
    if (_t_2) {
      const _ticket_0 = nat_chk(_n_0 + 1);
      return $issue({$: "Active", "choice": _c_0, "access": _a_0, "binding": _b_0, "work": {$: "Work", "issued": _ticket_0, "outstanding": {$: "Con", "head": {$: "Entry", "ticket": _ticket_0, "role": {$: "Current"}}, "tail": {$: "Nil"}}, "owed": false}}, $$ordinary(_b_0, _ticket_0, $$allows(_c_0, _a_0)));
    } else {
      return $idle({$: "Active", "choice": _c_0, "access": _a_0, "binding": _b_0, "work": {$: "Work", "issued": _n_0, "outstanding": {$: "Nil"}, "owed": _t_2}});
    }
  } else {
    const _28_0 = _t_0["owed"];
    return $idle({$: "Active", "choice": _c_0, "access": _a_0, "binding": _b_0, "work": {$: "Work", "issued": _n_0, "outstanding": _t_1, "owed": _28_0}});
  }
}

function $invalidate(_entries_0) {
  if (_entries_0.$ === "Nil") {
    return {$: "Nil"};
  } else {
    const _t_0 = _entries_0["head"];
    const _id_0 = _t_0["ticket"];
    const _t_1 = _t_0["role"];
    if (_t_1.$ === "Current") {
      const _rest_0 = _entries_0["tail"];
      return {$: "Con", "head": {$: "Entry", "ticket": _id_0, "role": {$: "Obsolete"}}, "tail": $$invalidate(_rest_0)};
    } else {
      const _rest_1 = _entries_0["tail"];
      return {$: "Con", "head": {$: "Entry", "ticket": _id_0, "role": _t_1}, "tail": $$invalidate(_rest_1)};
    }
  }
}

function $acknowledge(_result_0, _enabled_0) {
  const _state_0 = _result_0["state"];
  const _command_0 = _result_0["command"];
  return {$: "Transition", "state": _state_0, "command": _command_0, "accepted": {$: "Some", "value": _enabled_0}};
}

function $protect(_s_0) {
  const _c_0 = _s_0["choice"];
  const _a_0 = _s_0["access"];
  const _t_0 = _s_0["binding"];
  const _t_1 = _t_0["handler"];
  if (_t_1 == 0) {
    const _32_0 = (_t_1 - 0);
    const _33_0 = _t_0["track"];
    const _31_0 = _s_0["work"];
    return $idle({$: "Active", "choice": _c_0, "access": _a_0, "binding": {$: "Binding", "handler": _32_0, "track": _33_0}, "work": _31_0});
  } else {
    const _t_2 = _t_0["track"];
    if (_t_2 == 0) {
      const _33_1 = (_t_2 - 0);
      const _31_1 = _s_0["work"];
      return $idle({$: "Active", "choice": _c_0, "access": _a_0, "binding": {$: "Binding", "handler": _t_1, "track": _33_1}, "work": _31_1});
    } else {
      const _t_3 = _s_0["work"];
      const _n_0 = _t_3["issued"];
      const _entries_0 = _t_3["outstanding"];
      const _owed_0 = _t_3["owed"];
      const _id_0 = nat_chk(_n_0 + 1);
      return $issue({$: "Active", "choice": _c_0, "access": _a_0, "binding": {$: "Binding", "handler": _t_1, "track": _t_2}, "work": {$: "Work", "issued": _id_0, "outstanding": {$: "Con", "head": {$: "Entry", "ticket": _id_0, "role": {$: "Protection"}}, "tail": _entries_0}, "owed": _owed_0}}, {$: "SetTrack", "ticket": _id_0, "handler": _t_1, "track": _t_2, "enabled": false});
    }
  }
}

function $has_ordinary($0) {
  for (;;) {
    {
      const _entries_0 = $0;
      if (_entries_0.$ === "Nil") {
        return false;
      } else {
        const _t_0 = _entries_0["head"];
        const _t_1 = _t_0["role"];
        if (_t_1.$ === "Protection") {
          const _tail_0 = _entries_0["tail"];
          $0 = _tail_0;
          continue;
        } else {
          return true;
        }
      }
    }
  }
}

function $apply_choice(_b_0, _urgent_0, _s_0) {
  const _t_0 = _b_0["handler"];
  if (_t_0 == 0) {
    return $reconcile(_s_0);
  } else {
    const _t_1 = _b_0["track"];
    if (_t_1 == 0) {
      return $reconcile(_s_0);
    } else {
      if (_urgent_0) {
        return $protect(_s_0);
      } else {
        return $reconcile(_s_0);
      }
    }
  }
}

function $choose(_s_0, _enabled_0) {
  const _t_0 = _s_0["choice"];
  const _intent_0 = _t_0["intent"];
  const _confirmed_0 = _t_0["confirmed"];
  const _admitted_0 = _t_0["admitted"];
  const _a_0 = _s_0["access"];
  const _b_0 = _s_0["binding"];
  const _t_1 = _s_0["work"];
  const _n_0 = _t_1["issued"];
  const _entries_0 = _t_1["outstanding"];
  const _owed_0 = _t_1["owed"];
  const _changed_0 = (_intent_0 !== _enabled_0);
  const _x_0 = (_confirmed_0 !== _enabled_0);
  const _x_1 = $$Bool_and(_enabled_0, $$Bool_not(_admitted_0));
  const _retry_0 = (_x_0 || _x_1);
  const _x_2 = $$Bool_and(_enabled_0, $$Bool_not(_admitted_0));
  const _supersede_0 = (_changed_0 || _x_2);
  const _ordinary_pending_0 = $$has_ordinary(_entries_0);
  const _x_3 = $$Bool_and($$Bool_not($$empty(_entries_0)), _supersede_0);
  const _x_4 = (_owed_0 || _x_3);
  const _x_5 = $$Bool_and($$Bool_not(_ordinary_pending_0), _retry_0);
  const _dirty_0 = (_x_4 || _x_5);
  const _pending_0 = $$Bool_pick(_supersede_0, $$invalidate(_entries_0), _entries_0);
  const _urgent_0 = $$Bool_and($$Bool_and(_intent_0, $$Bool_not(_enabled_0)), _ordinary_pending_0);
  return $acknowledge($$apply_choice(_b_0, _urgent_0, {$: "Active", "choice": {$: "Choice", "intent": _enabled_0, "confirmed": _confirmed_0, "admitted": _enabled_0}, "access": _a_0, "binding": _b_0, "work": {$: "Work", "issued": _n_0, "outstanding": _pending_0, "owed": _dirty_0}}), _enabled_0);
}

function $request(_valid_0, _s_0, _enabled_0) {
  if (_valid_0) {
    return $choose(_s_0, _enabled_0);
  } else {
    return $idle(_s_0);
  }
}

function $arrived(_allowed_0, _s_0) {
  if (_allowed_0) {
    return $idle(_s_0);
  } else {
    return $protect(_s_0);
  }
}

function $change_track(_valid_0, _s_0, _track_0) {
  if (!_valid_0) {
    return $idle(_s_0);
  } else {
    const _c_0 = _s_0["choice"];
    const _a_0 = _s_0["access"];
    const _t_0 = _s_0["binding"];
    const _handler_0 = _t_0["handler"];
    const _work_0 = _s_0["work"];
    return $arrived($$allows(_c_0, _a_0), {$: "Active", "choice": _c_0, "access": _a_0, "binding": {$: "Binding", "handler": _handler_0, "track": _track_0}, "work": _work_0});
  }
}

function $lose(_s_0) {
  const _t_0 = _s_0["choice"];
  const _intent_0 = _t_0["intent"];
  const _t_1 = _s_0["access"];
  const _epoch_0 = _t_1["generation"];
  const _b_0 = _s_0["binding"];
  const _t_2 = _s_0["work"];
  const _n_0 = _t_2["issued"];
  const _entries_0 = _t_2["outstanding"];
  return $protect({$: "Active", "choice": {$: "Choice", "intent": _intent_0, "confirmed": false, "admitted": false}, "access": {$: "Access", "eligible": false, "generation": nat_chk(_epoch_0 + 1)}, "binding": _b_0, "work": {$: "Work", "issued": _n_0, "outstanding": $$invalidate(_entries_0), "owed": false}});
}

function $restore(_s_0) {
  const _t_0 = _s_0["choice"];
  const _intent_0 = _t_0["intent"];
  const __0 = _t_0["confirmed"];
  const _t_1 = _s_0["access"];
  const _epoch_0 = _t_1["generation"];
  const _t_2 = _s_0["binding"];
  const _t_3 = _t_2["handler"];
  if (_t_3 == 0) {
    const _t_4 = _s_0["work"];
    const _n_0 = _t_4["issued"];
    const _entries_0 = _t_4["outstanding"];
    return $idle({$: "Active", "choice": {$: "Choice", "intent": _intent_0, "confirmed": _intent_0, "admitted": _intent_0}, "access": {$: "Access", "eligible": true, "generation": nat_chk(_epoch_0 + 1)}, "binding": {$: "Binding", "handler": 0, "track": 0}, "work": {$: "Work", "issued": _n_0, "outstanding": $$invalidate(_entries_0), "owed": false}});
  } else {
    const _47_0 = (_t_3 - 0);
    const __5 = _t_2["track"];
    const _t_5 = _s_0["work"];
    const _n_1 = _t_5["issued"];
    const _entries_1 = _t_5["outstanding"];
    const _owed_0 = _t_5["owed"];
    const _x_0 = (_intent_0 !== __0);
    return $reconcile({$: "Active", "choice": {$: "Choice", "intent": _intent_0, "confirmed": __0, "admitted": _intent_0}, "access": {$: "Access", "eligible": true, "generation": nat_chk(_epoch_0 + 1)}, "binding": {$: "Binding", "handler": _47_0, "track": __5}, "work": {$: "Work", "issued": _n_1, "outstanding": $$invalidate(_entries_1), "owed": (_owed_0 || _x_0)}});
  }
}

function $eligibility(_was_0, _now_0, _s_0) {
  if (_was_0) {
    if (!_now_0) {
      return $lose(_s_0);
    } else {
      return $idle(_s_0);
    }
  } else {
    if (_now_0) {
      return $restore(_s_0);
    } else {
      return $idle(_s_0);
    }
  }
}

function $unconfirmed(_c_0) {
  const _intent_0 = _c_0["intent"];
  const _confirmed_0 = _c_0["confirmed"];
  return (_intent_0 !== _confirmed_0);
}

function $bind(_s_0, _b_0) {
  const _c_0 = _s_0["choice"];
  const _a_0 = _s_0["access"];
  const _t_0 = _s_0["work"];
  const _n_0 = _t_0["issued"];
  const _entries_0 = _t_0["outstanding"];
  const _owed_0 = _t_0["owed"];
  const _x_0 = $$Bool_not($$empty(_entries_0));
  const _handoff_0 = (_x_0 || _owed_0);
  return $reconcile({$: "Active", "choice": _c_0, "access": _a_0, "binding": _b_0, "work": {$: "Work", "issued": _n_0, "outstanding": {$: "Nil"}, "owed": $$Bool_and($$Bool_and($$eligible_of(_a_0), _handoff_0), $$unconfirmed(_c_0))}});
}

function $detach(_valid_0, _s_0) {
  if (!_valid_0) {
    return $idle(_s_0);
  } else {
    return $bind(_s_0, {$: "Binding", "handler": 0, "track": 0});
  }
}

function $prepend(_entry_0, _removal_0) {
  const _found_0 = _removal_0["role"];
  const _rest_0 = _removal_0["rest"];
  return {$: "Removal", "role": _found_0, "rest": {$: "Con", "head": _entry_0, "tail": _rest_0}};
}

function $remove_entry(_entries_0, _ticket_0) {
  if (_entries_0.$ === "Nil") {
    return {$: "Removal", "role": {$: "None"}, "rest": {$: "Nil"}};
  } else {
    const _t_0 = _entries_0["head"];
    const _id_0 = _t_0["ticket"];
    const _role_0 = _t_0["role"];
    const _rest_0 = _entries_0["tail"];
    return $Bool_pick($$Nat_is_eq(_id_0, _ticket_0), {$: "Removal", "role": {$: "Some", "value": _role_0}, "rest": _rest_0}, $$prepend({$: "Entry", "ticket": _id_0, "role": _role_0}, $$remove_entry(_rest_0, _ticket_0)));
  }
}

function $may_disagree(_outcome_0, _target_0) {
  if (_outcome_0.$ === "Unknown") {
    return true;
  } else if (_outcome_0.$ === "Observed") {
    const _value_0 = _outcome_0["enabled"];
    return (_value_0 !== _target_0);
  } else {
    return true;
  }
}

function $observed(_c_0, _outcome_0) {
  const _intent_0 = _c_0["intent"];
  const _confirmed_0 = _c_0["confirmed"];
  const _admitted_0 = _c_0["admitted"];
  if (_outcome_0.$ === "Observed") {
    const _value_0 = _outcome_0["enabled"];
    return {$: "Choice", "intent": _intent_0, "confirmed": _value_0, "admitted": $$Bool_and(_admitted_0, _value_0)};
  } else if (_outcome_0.$ === "Published") {
    const _value_1 = _outcome_0["enabled"];
    return {$: "Choice", "intent": _intent_0, "confirmed": _value_1, "admitted": $$Bool_and(_admitted_0, _value_1)};
  } else {
    return {$: "Choice", "intent": _intent_0, "confirmed": _confirmed_0, "admitted": false};
  }
}

function $finish(_role_0, _rest_0, _s_0, _outcome_0) {
  if (_role_0.$ === "None") {
    return $idle(_s_0);
  } else {
    const _t_0 = _role_0["value"];
    if (_t_0.$ === "Current") {
      const _c_0 = _s_0["choice"];
      const _a_0 = _s_0["access"];
      const _b_0 = _s_0["binding"];
      const _t_1 = _s_0["work"];
      const _n_0 = _t_1["issued"];
      const _owed_0 = _t_1["owed"];
      return $reconcile({$: "Active", "choice": $$observed(_c_0, _outcome_0), "access": _a_0, "binding": _b_0, "work": {$: "Work", "issued": _n_0, "outstanding": _rest_0, "owed": _owed_0}});
    } else {
      const _c_1 = _s_0["choice"];
      const _a_1 = _s_0["access"];
      const _b_1 = _s_0["binding"];
      const _t_2 = _s_0["work"];
      const _n_1 = _t_2["issued"];
      const _owed_1 = _t_2["owed"];
      const _x_0 = $$may_disagree(_outcome_0, $$allows(_c_1, _a_1));
      return $reconcile({$: "Active", "choice": _c_1, "access": _a_1, "binding": _b_1, "work": {$: "Work", "issued": _n_1, "outstanding": _rest_0, "owed": (_owed_1 || _x_0)}});
    }
  }
}

function $settle(_removal_0, _s_0, _outcome_0) {
  const _role_0 = _removal_0["role"];
  const _rest_0 = _removal_0["rest"];
  return $finish(_role_0, _rest_0, _s_0, _outcome_0);
}

function $dispatch(_event_0, _s_0) {
  if (_event_0.$ === "Eligibility") {
    const _available_0 = _event_0["available"];
    const _forced_0 = _event_0["forced"];
    const __0 = _s_0["choice"];
    const _t_0 = _s_0["access"];
    const _eligible_0 = _t_0["eligible"];
    const __1 = _t_0["generation"];
    const __2 = _s_0["binding"];
    const __3 = _s_0["work"];
    return $eligibility(_eligible_0, $$Bool_and(_available_0, $$Bool_not(_forced_0)), {$: "Active", "choice": __0, "access": {$: "Access", "eligible": _eligible_0, "generation": __1}, "binding": __2, "work": __3});
  } else if (_event_0.$ === "Set") {
    const _control_0 = _event_0["control"];
    const _enabled_0 = _event_0["enabled"];
    const __4 = _s_0["choice"];
    const _t_1 = _s_0["access"];
    const _eligible_1 = _t_1["eligible"];
    const _epoch_0 = _t_1["generation"];
    const __5 = _s_0["binding"];
    const __6 = _s_0["work"];
    return $request($$Bool_and(_eligible_1, $$Nat_is_eq(_epoch_0, _control_0)), {$: "Active", "choice": __4, "access": {$: "Access", "eligible": _eligible_1, "generation": _epoch_0}, "binding": __5, "work": __6}, _enabled_0);
  } else if (_event_0.$ === "Toggle") {
    const _control_1 = _event_0["control"];
    const _t_2 = _s_0["choice"];
    const __7 = _t_2["intent"];
    const _confirmed_0 = _t_2["confirmed"];
    const __8 = _t_2["admitted"];
    const _t_3 = _s_0["access"];
    const _eligible_2 = _t_3["eligible"];
    const _epoch_1 = _t_3["generation"];
    const __9 = _s_0["binding"];
    const _t_4 = _s_0["work"];
    const __10 = _t_4["issued"];
    const _entries_0 = _t_4["outstanding"];
    const __11 = _t_4["owed"];
    return $request($$Bool_and($$Bool_and(_eligible_2, $$Nat_is_eq(_epoch_1, _control_1)), $$empty(_entries_0)), {$: "Active", "choice": {$: "Choice", "intent": __7, "confirmed": _confirmed_0, "admitted": __8}, "access": {$: "Access", "eligible": _eligible_2, "generation": _epoch_1}, "binding": __9, "work": {$: "Work", "issued": __10, "outstanding": _entries_0, "owed": __11}}, $$Bool_not(_confirmed_0));
  } else if (_event_0.$ === "Attach") {
    const _handler_0 = _event_0["handler"];
    const _track_0 = _event_0["track"];
    return $bind(_s_0, {$: "Binding", "handler": _handler_0, "track": _track_0});
  } else if (_event_0.$ === "Detach") {
    const _handler_1 = _event_0["handler"];
    const __12 = _s_0["choice"];
    const __13 = _s_0["access"];
    const _t_5 = _s_0["binding"];
    const _id_0 = _t_5["handler"];
    const __14 = _t_5["track"];
    const __15 = _s_0["work"];
    return $detach($$Nat_is_eq(_id_0, _handler_1), {$: "Active", "choice": __12, "access": __13, "binding": {$: "Binding", "handler": _id_0, "track": __14}, "work": __15});
  } else if (_event_0.$ === "TrackChanged") {
    const _handler_2 = _event_0["handler"];
    const _track_1 = _event_0["track"];
    const __16 = _s_0["choice"];
    const __17 = _s_0["access"];
    const _t_6 = _s_0["binding"];
    const _id_1 = _t_6["handler"];
    const __18 = _t_6["track"];
    const __19 = _s_0["work"];
    return $change_track($$Nat_is_eq(_id_1, _handler_2), {$: "Active", "choice": __16, "access": __17, "binding": {$: "Binding", "handler": _id_1, "track": __18}, "work": __19}, _track_1);
  } else if (_event_0.$ === "Settled") {
    const _ticket_0 = _event_0["ticket"];
    const _outcome_0 = _event_0["outcome"];
    const __20 = _s_0["choice"];
    const __21 = _s_0["access"];
    const __22 = _s_0["binding"];
    const _t_7 = _s_0["work"];
    const __23 = _t_7["issued"];
    const _entries_1 = _t_7["outstanding"];
    const __24 = _t_7["owed"];
    return $settle($$remove_entry(_entries_1, _ticket_0), {$: "Active", "choice": __20, "access": __21, "binding": __22, "work": {$: "Work", "issued": __23, "outstanding": _entries_1, "owed": __24}}, _outcome_0);
  } else {
    return {$: "Transition", "state": {$: "Ended"}, "command": {$: "Idle"}, "accepted": {$: "None"}};
  }
}

function $step(_state_0, _event_0) {
  if (_state_0.$ === "Ended") {
    return {$: "Transition", "state": {$: "Ended"}, "command": {$: "Idle"}, "accepted": {$: "None"}};
  } else {
    const _s_0 = _state_0["session"];
    return $dispatch(_event_0, _s_0);
  }
}

function $Bool_and(_a_0, _b_0) {
  if (!_a_0) {
    return false;
  } else {
    return _b_0;
  }
}

function $Bool_not(_b_0) {
  if (!_b_0) {
    return true;
  } else {
    return false;
  }
}

function $Bool_pick(_c_0, _a_0, _b_0) {
  if (!_c_0) {
    return _b_0;
  } else {
    return _a_0;
  }
}

function $Nat_is_eq(_a_0, _b_0) {
  return $Cmp_is_eq(cmp_new(_a_0, _b_0));
}

function $Cmp_is_eq(_c_0) {
  if (_c_0.$ === "EQ") {
    return true;
  } else {
    return false;
  }
}

const $$confirmed_of = $confirmed_of;
const $$Bool_and = $Bool_and;
const $$empty = $empty;
const $$Bool_not = $Bool_not;
const $$Bool_pick = $Bool_pick;
const $$eligible_of = $eligible_of;
const $$permitted = $permitted;
const $$allows = $allows;
const $$ordinary = $ordinary;
const $$invalidate = $invalidate;
const $$has_ordinary = $has_ordinary;
const $$apply_choice = $apply_choice;
const $$unconfirmed = $unconfirmed;
const $$Nat_is_eq = $Nat_is_eq;
const $$remove_entry = $remove_entry;
const $$prepend = $prepend;
const $$observed = $observed;
const $$may_disagree = $may_disagree;export default {
  "empty": run_lib((a0) => run_loop($empty(a0)), 1),
  "intent_of": run_lib((a0) => run_loop($intent_of(a0)), 1),
  "eligible_of": run_lib((a0) => run_loop($eligible_of(a0)), 1),
  "initial": run_lib((a0) => run_loop($initial(a0)), 1),
  "confirmed_of": run_lib((a0) => run_loop($confirmed_of(a0)), 1),
  "view": run_lib((a0) => run_loop($view(a0)), 1),
  "idle": run_lib((a0) => run_loop($idle(a0)), 1),
  "issue": run_lib((a0,a1) => run_loop($issue(a0,a1)), 2),
  "ordinary": run_lib((a0,a1,a2) => run_loop($ordinary(a0,nat_in(a1),a2)), 3),
  "permitted": run_lib((a0) => run_loop($permitted(a0)), 1),
  "allows": run_lib((a0,a1) => run_loop($allows(a0,a1)), 2),
  "reconcile": run_lib((a0) => run_loop($reconcile(a0)), 1),
  "invalidate": run_lib((a0) => run_loop($invalidate(a0)), 1),
  "acknowledge": run_lib((a0,a1) => run_loop($acknowledge(a0,a1)), 2),
  "protect": run_lib((a0) => run_loop($protect(a0)), 1),
  "has_ordinary": run_lib((a0) => run_loop($has_ordinary(a0)), 1),
  "apply_choice": run_lib((a0,a1,a2) => run_loop($apply_choice(a0,a1,a2)), 3),
  "choose": run_lib((a0,a1) => run_loop($choose(a0,a1)), 2),
  "request": run_lib((a0,a1,a2) => run_loop($request(a0,a1,a2)), 3),
  "arrived": run_lib((a0,a1) => run_loop($arrived(a0,a1)), 2),
  "change_track": run_lib((a0,a1,a2) => run_loop($change_track(a0,a1,nat_in(a2))), 3),
  "lose": run_lib((a0) => run_loop($lose(a0)), 1),
  "restore": run_lib((a0) => run_loop($restore(a0)), 1),
  "eligibility": run_lib((a0,a1,a2) => run_loop($eligibility(a0,a1,a2)), 3),
  "unconfirmed": run_lib((a0) => run_loop($unconfirmed(a0)), 1),
  "bind": run_lib((a0,a1) => run_loop($bind(a0,a1)), 2),
  "detach": run_lib((a0,a1) => run_loop($detach(a0,a1)), 2),
  "prepend": run_lib((a0,a1) => run_loop($prepend(a0,a1)), 2),
  "remove_entry": run_lib((a0,a1) => run_loop($remove_entry(a0,nat_in(a1))), 2),
  "may_disagree": run_lib((a0,a1) => run_loop($may_disagree(a0,a1)), 2),
  "observed": run_lib((a0,a1) => run_loop($observed(a0,a1)), 2),
  "finish": run_lib((a0,a1,a2,a3) => run_loop($finish(a0,a1,a2,a3)), 4),
  "settle": run_lib((a0,a1,a2) => run_loop($settle(a0,a1,a2)), 3),
  "dispatch": run_lib((a0,a1) => run_loop($dispatch(a0,a1)), 2),
  "step": run_lib((a0,a1) => run_loop($step(a0,a1)), 2),
};
