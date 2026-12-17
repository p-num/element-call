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

function $wants_on(_intent_0) {
  if (_intent_0.$ === "Off") {
    return false;
  } else {
    return true;
  }
}

function $permission(_intent_0) {
  if (_intent_0.$ === "Off") {
    return false;
  } else {
    const _admitted_0 = _intent_0["admitted"];
    return _admitted_0;
  }
}

function $choice(_enabled_0, _admitted_0) {
  return $Bool_pick(_enabled_0, {$: "On", "admitted": _admitted_0}, {$: "Off"});
}

function $present(_id_0) {
  if (_id_0 == 0) {
    return false;
  } else {
    return true;
  }
}

function $empty(_entries_0) {
  if (_entries_0.$ === "Nil") {
    return true;
  } else {
    return false;
  }
}

function $lobby() {
  return {$: "Binding", "handler": 0, "track": 0, "incarnation": 0, "track_state": {$: "CurrentTrack"}};
}

function $initial(_default_on_0) {
  return {$: "Live", "session": {$: "Active", "decision": {$: "Decision", "intent": $$choice(_default_on_0, false), "revision": 0}, "access": {$: "Access", "eligible": false, "epoch": 0, "held": false}, "binding": $$lobby(), "feedback": {$: "Feedback", "reported": false, "confidence": {$: "None"}, "unavailable": false}, "work": {$: "Work", "issued": 0, "pending": {$: "Nil"}, "repair": false}}};
}

function $awaiting(_slot_0) {
  if (_slot_0.$ === "Provisional") {
    return true;
  } else {
    return false;
  }
}

function $actuator(_state_0) {
  if (_state_0.$ === "Live") {
    const _t_0 = _state_0["session"];
    const _t_1 = _t_0["binding"];
    const _track_0 = _t_1["track"];
    return _track_0;
  } else {
    return 0;
  }
}

function $view(_state_0) {
  if (_state_0.$ === "Ended") {
    return {$: "View", "enabled": false, "syncing": false, "control": 0, "join": {$: "JoinDecision", "revision": 0, "publish": false}, "intent": false};
  } else {
    const _t_0 = _state_0["session"];
    const _t_1 = _t_0["decision"];
    const _intent_0 = _t_1["intent"];
    const _revision_0 = _t_1["revision"];
    const _t_2 = _t_0["access"];
    const _eligible_0 = _t_2["eligible"];
    const _epoch_0 = _t_2["epoch"];
    const _held_0 = _t_2["held"];
    const _t_3 = _t_0["binding"];
    const _slot_0 = _t_3["track_state"];
    const _t_4 = _t_0["feedback"];
    const _reported_0 = _t_4["reported"];
    const _unavailable_0 = _t_4["unavailable"];
    const _t_5 = _t_0["work"];
    const _entries_0 = _t_5["pending"];
    const _repair_0 = _t_5["repair"];
    const _x_0 = $$permission(_intent_0);
    const _accepted_0 = $$Bool_and($$wants_on(_intent_0), (_eligible_0 || _x_0));
    const _shown_0 = $$Bool_and(_eligible_0, $$Bool_pick(_held_0, $$wants_on(_intent_0), $$Bool_and(_reported_0, $$Bool_not(_unavailable_0))));
    const _publish_0 = $$Bool_and($$Bool_and($$Bool_and($$Bool_and($$Bool_and($$permission(_intent_0), _shown_0), $$Bool_not(_held_0)), $$empty(_entries_0)), $$Bool_not(_repair_0)), $$Bool_not($$awaiting(_slot_0)));
    return {$: "View", "enabled": _shown_0, "syncing": $$Bool_and($$Bool_and(_eligible_0, $$Bool_not(_held_0)), $$Bool_not($$empty(_entries_0))), "control": $$Bool_pick(_eligible_0, _epoch_0, 0), "join": {$: "JoinDecision", "revision": _revision_0, "publish": _publish_0}, "intent": _accepted_0};
  }
}

function $idle(_s_0) {
  return {$: "Transition", "state": {$: "Live", "session": _s_0}, "command": {$: "Idle"}, "accepted": {$: "None"}};
}

function $accept(_result_0, _enabled_0) {
  const _state_0 = _result_0["state"];
  const _command_0 = _result_0["command"];
  return {$: "Transition", "state": _state_0, "command": _command_0, "accepted": {$: "Some", "value": _enabled_0}};
}

function $command(_handler_0, _track_0, _ticket_0, _enabled_0) {
  if (_handler_0 == 0) {
    return {$: "Lobby", "ticket": _ticket_0, "enabled": _enabled_0};
  } else {
    if (_track_0 == 0) {
      return {$: "PublishOn", "ticket": _ticket_0, "handler": _handler_0};
    } else {
      return {$: "SetTrack", "ticket": _ticket_0, "handler": _handler_0, "track": _track_0, "enabled": _enabled_0};
    }
  }
}

function $retire_receipt(_slot_0) {
  if (_slot_0.$ === "Provisional") {
    return {$: "Provisional", "observation": {$: "None"}};
  } else {
    return _slot_0;
  }
}

function $snapshot(_b_0) {
  const _h_0 = _b_0["handler"];
  const _t_0 = _b_0["track"];
  const _inc_0 = _b_0["incarnation"];
  const _slot_0 = _b_0["track_state"];
  return {$: "Binding", "handler": _h_0, "track": _t_0, "incarnation": _inc_0, "track_state": $$retire_receipt(_slot_0)};
}

function $writing_track(_slot_0) {
  if (_slot_0.$ === "Provisional") {
    return {$: "Provisional", "observation": {$: "None"}};
  } else {
    return {$: "CurrentTrack"};
  }
}

function $issue(_s_0, _enabled_0, _repair_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const _rev_0 = _t_0["revision"];
  const _t_1 = _s_0["access"];
  const _eligible_0 = _t_1["eligible"];
  const _epoch_0 = _t_1["epoch"];
  const _held_0 = _t_1["held"];
  const _t_2 = _s_0["binding"];
  const _h_0 = _t_2["handler"];
  const _t_3 = _t_2["track"];
  const _inc_0 = _t_2["incarnation"];
  const _slot_0 = _t_2["track_state"];
  const _f_0 = _s_0["feedback"];
  const _t_4 = _s_0["work"];
  const _last_0 = _t_4["issued"];
  const _pending_0 = _t_4["pending"];
  const _id_0 = nat_chk(_last_0 + 1);
  const _entry_0 = {$: "Write", "ticket": _id_0, "revision": _rev_0, "epoch": _epoch_0, "handler": _h_0, "track": _t_3, "incarnation": _inc_0, "enabled": _enabled_0};
  const _next_0 = {$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": _held_0}, "binding": {$: "Binding", "handler": _h_0, "track": _t_3, "incarnation": _inc_0, "track_state": $$writing_track(_slot_0)}, "feedback": _f_0, "work": {$: "Work", "issued": _id_0, "pending": {$: "Con", "head": _entry_0, "tail": _pending_0}, "repair": _repair_0}};
  return {$: "Transition", "state": {$: "Live", "session": _next_0}, "command": $$command(_h_0, _t_3, _id_0, _enabled_0), "accepted": {$: "None"}};
}

function $apply(_target_0, _s_0, _repair_0) {
  if (!_target_0) {
    const _d_0 = _s_0["decision"];
    const _a_0 = _s_0["access"];
    const _t_0 = _s_0["binding"];
    const _t_1 = _t_0["handler"];
    if (_t_1 == 0) {
      const _33_0 = (_t_1 - 0);
      const _34_0 = _t_0["track"];
      const _inc_0 = _t_0["incarnation"];
      const _slot_0 = _t_0["track_state"];
      const _f_0 = _s_0["feedback"];
      const _32_0 = _s_0["work"];
      return $issue({$: "Active", "decision": _d_0, "access": _a_0, "binding": {$: "Binding", "handler": _33_0, "track": _34_0, "incarnation": _inc_0, "track_state": _slot_0}, "feedback": _f_0, "work": _32_0}, false, _repair_0);
    } else {
      const _t_2 = _t_0["track"];
      if (_t_2 == 0) {
        const _inc_1 = _t_0["incarnation"];
        const _slot_1 = _t_0["track_state"];
        const _f_1 = _s_0["feedback"];
        const _t_3 = _s_0["work"];
        const _n_0 = _t_3["issued"];
        const _pending_0 = _t_3["pending"];
        return $idle({$: "Active", "decision": _d_0, "access": _a_0, "binding": {$: "Binding", "handler": _t_1, "track": 0, "incarnation": _inc_1, "track_state": _slot_1}, "feedback": _f_1, "work": {$: "Work", "issued": _n_0, "pending": _pending_0, "repair": _repair_0}});
      } else {
        const _34_1 = (_t_2 - 0);
        const _inc_2 = _t_0["incarnation"];
        const _slot_2 = _t_0["track_state"];
        const _f_2 = _s_0["feedback"];
        const _32_1 = _s_0["work"];
        return $issue({$: "Active", "decision": _d_0, "access": _a_0, "binding": {$: "Binding", "handler": _t_1, "track": _34_1, "incarnation": _inc_2, "track_state": _slot_2}, "feedback": _f_2, "work": _32_1}, false, _repair_0);
      }
    }
  } else {
    return $issue(_s_0, _target_0, _repair_0);
  }
}

function $drain(_s_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const _rev_0 = _t_0["revision"];
  const _t_1 = _s_0["access"];
  const _eligible_0 = _t_1["eligible"];
  const _epoch_0 = _t_1["epoch"];
  const _t_2 = _t_1["held"];
  if (!_t_2) {
    const _b_0 = _s_0["binding"];
    const _f_0 = _s_0["feedback"];
    const _t_3 = _s_0["work"];
    const _n_0 = _t_3["issued"];
    const _t_4 = _t_3["pending"];
    if (_t_4.$ === "Nil") {
      const _t_5 = _t_3["repair"];
      if (_t_5) {
        return $apply($$Bool_and($$permission(_intent_0), _eligible_0), {$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": false}, "binding": _b_0, "feedback": _f_0, "work": {$: "Work", "issued": _n_0, "pending": {$: "Nil"}, "repair": false}}, false);
      } else {
        return $idle({$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": false}, "binding": _b_0, "feedback": _f_0, "work": {$: "Work", "issued": _n_0, "pending": {$: "Nil"}, "repair": _t_5}});
      }
    } else {
      const _35_0 = _t_3["repair"];
      return $idle({$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": false}, "binding": _b_0, "feedback": _f_0, "work": {$: "Work", "issued": _n_0, "pending": _t_4, "repair": _35_0}});
    }
  } else {
    const _b_1 = _s_0["binding"];
    const _f_1 = _s_0["feedback"];
    const _32_0 = _s_0["work"];
    return $idle({$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": _t_2}, "binding": _b_1, "feedback": _f_1, "work": _32_0});
  }
}

function $schedule(_s_0, _due_0) {
  const _d_0 = _s_0["decision"];
  const _a_0 = _s_0["access"];
  const _b_0 = _s_0["binding"];
  const _f_0 = _s_0["feedback"];
  const _t_0 = _s_0["work"];
  const _n_0 = _t_0["issued"];
  const _entries_0 = _t_0["pending"];
  return $drain({$: "Active", "decision": _d_0, "access": _a_0, "binding": _b_0, "feedback": _f_0, "work": {$: "Work", "issued": _n_0, "pending": _entries_0, "repair": _due_0}});
}

function $protect(_s_0, _due_0) {
  const __0 = _s_0["decision"];
  const __1 = _s_0["access"];
  const _t_0 = _s_0["binding"];
  const _t_1 = _t_0["handler"];
  if (_t_1 == 0) {
    const _26_0 = (_t_1 - 0);
    const _27_0 = _t_0["track"];
    const __2 = _t_0["incarnation"];
    const __3 = _t_0["track_state"];
    const __4 = _s_0["feedback"];
    const __5 = _s_0["work"];
    return $idle({$: "Active", "decision": __0, "access": __1, "binding": {$: "Binding", "handler": _26_0, "track": _27_0, "incarnation": __2, "track_state": __3}, "feedback": __4, "work": __5});
  } else {
    const _t_2 = _t_0["track"];
    if (_t_2 == 0) {
      const _27_1 = (_t_2 - 0);
      const __6 = _t_0["incarnation"];
      const __7 = _t_0["track_state"];
      const __8 = _s_0["feedback"];
      const __9 = _s_0["work"];
      return $idle({$: "Active", "decision": __0, "access": __1, "binding": {$: "Binding", "handler": _t_1, "track": _27_1, "incarnation": __6, "track_state": __7}, "feedback": __8, "work": __9});
    } else {
      const __10 = _t_0["incarnation"];
      const __11 = _t_0["track_state"];
      const __12 = _s_0["feedback"];
      const __13 = _s_0["work"];
      return $issue({$: "Active", "decision": __0, "access": __1, "binding": {$: "Binding", "handler": _t_1, "track": _t_2, "incarnation": __10, "track_state": __11}, "feedback": __12, "work": __13}, false, _due_0);
    }
  }
}

function $matches(_confidence_0, _enabled_0) {
  if (_confidence_0.$ === "None") {
    return false;
  } else {
    const _value_0 = _confidence_0["value"];
    return $Bool_not((_value_0 !== _enabled_0));
  }
}

function $needs_write(_b_0, _f_0, _enabled_0) {
  const _t_0 = _b_0["track"];
  if (_t_0 == 0) {
    const _t_1 = _b_0["track_state"];
    if (_t_1.$ === "Provisional") {
      const _observation_0 = _t_1["observation"];
      return $Bool_not($$matches(_observation_0, _enabled_0));
    } else {
      const _reported_1 = _f_0["reported"];
      return (_reported_1 !== _enabled_0);
    }
  } else {
    const _t_2 = _b_0["track_state"];
    if (_t_2.$ === "Provisional") {
      const _observation_1 = _t_2["observation"];
      return $Bool_not($$matches(_observation_1, _enabled_0));
    } else {
      const _confidence_1 = _f_0["confidence"];
      return $Bool_not($$matches(_confidence_1, _enabled_0));
    }
  }
}

function $choice_feedback(_enabled_0, _b_0, _f_0) {
  if (!_enabled_0) {
    const _t_0 = _b_0["handler"];
    if (_t_0 == 0) {
      return _f_0;
    } else {
      const _t_1 = _b_0["track"];
      if (_t_1 == 0) {
        return {$: "Feedback", "reported": false, "confidence": {$: "None"}, "unavailable": false};
      } else {
        return _f_0;
      }
    }
  } else {
    return _f_0;
  }
}

function $replace_choice(_change_0, _s_0, _enabled_0) {
  if (!_change_0) {
    return $idle(_s_0);
  } else {
    const _t_0 = _s_0["decision"];
    const _intent_0 = _t_0["intent"];
    const _rev_0 = _t_0["revision"];
    const _a_0 = _s_0["access"];
    const _b_0 = _s_0["binding"];
    const _f_0 = _s_0["feedback"];
    const _t_1 = _s_0["work"];
    const _n_0 = _t_1["issued"];
    const _entries_0 = _t_1["pending"];
    const _prior_0 = _t_1["repair"];
    const _rearm_0 = $$Bool_and($$Bool_and(_enabled_0, $$wants_on(_intent_0)), $$Bool_not($$permission(_intent_0)));
    const _busy_0 = $$Bool_not($$empty(_entries_0));
    const _binding_0 = $$snapshot(_b_0);
    const _x_0 = (_prior_0 || _busy_0);
    const _x_1 = (_x_0 || _rearm_0);
    const _x_2 = $$needs_write(_binding_0, _f_0, _enabled_0);
    const _due_0 = (_x_1 || _x_2);
    const _next_0 = {$: "Active", "decision": {$: "Decision", "intent": $$choice(_enabled_0, true), "revision": nat_chk(_rev_0 + 1)}, "access": _a_0, "binding": _binding_0, "feedback": $$choice_feedback(_enabled_0, _binding_0, _f_0), "work": {$: "Work", "issued": _n_0, "pending": _entries_0, "repair": _due_0}};
    return $Bool_pick($$Bool_and($$Bool_not(_enabled_0), _busy_0), $$protect(_next_0, _due_0), $$drain(_next_0));
  }
}

function $choose(_s_0, _enabled_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const __0 = _t_0["revision"];
  const __1 = _s_0["access"];
  const _b_0 = _s_0["binding"];
  const _f_0 = _s_0["feedback"];
  const _t_1 = _s_0["work"];
  const __2 = _t_1["issued"];
  const _entries_0 = _t_1["pending"];
  const __3 = _t_1["repair"];
  const _x_0 = $$wants_on(_intent_0);
  const _x_1 = (_x_0 !== _enabled_0);
  const _x_2 = $$Bool_and(_enabled_0, $$Bool_not($$permission(_intent_0)));
  const _changed_0 = (_x_1 || _x_2);
  const _retry_0 = $$Bool_and($$empty(_entries_0), $$needs_write(_b_0, _f_0, _enabled_0));
  return $accept($$replace_choice((_changed_0 || _retry_0), {$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": __0}, "access": __1, "binding": _b_0, "feedback": _f_0, "work": {$: "Work", "issued": __2, "pending": _entries_0, "repair": __3}}, _enabled_0), _enabled_0);
}

function $replace_saved_choice(_change_0, _s_0, _enabled_0) {
  if (!_change_0) {
    return $accept($$idle(_s_0), _enabled_0);
  } else {
    const _t_0 = _s_0["decision"];
    const _rev_0 = _t_0["revision"];
    const _a_0 = _s_0["access"];
    const _b_0 = _s_0["binding"];
    const _f_0 = _s_0["feedback"];
    const _w_0 = _s_0["work"];
    const _next_0 = {$: "Active", "decision": {$: "Decision", "intent": $$choice(_enabled_0, true), "revision": nat_chk(_rev_0 + 1)}, "access": _a_0, "binding": $$snapshot(_b_0), "feedback": _f_0, "work": _w_0};
    return $accept($$Bool_pick(_enabled_0, $$idle(_next_0), $$protect(_next_0, false)), _enabled_0);
  }
}

function $save_choice(_s_0, _enabled_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const __0 = _t_0["revision"];
  const __1 = _s_0["access"];
  const __2 = _s_0["binding"];
  const __3 = _s_0["feedback"];
  const __4 = _s_0["work"];
  const _x_0 = $$wants_on(_intent_0);
  return $replace_saved_choice((_x_0 !== _enabled_0), {$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": __0}, "access": __1, "binding": __2, "feedback": __3, "work": __4}, _enabled_0);
}

function $request(_valid_0, _s_0, _enabled_0) {
  if (_valid_0) {
    const __0 = _s_0["decision"];
    const _t_0 = _s_0["access"];
    const __1 = _t_0["eligible"];
    const __2 = _t_0["epoch"];
    const _held_0 = _t_0["held"];
    const __3 = _s_0["binding"];
    const __4 = _s_0["feedback"];
    const __5 = _s_0["work"];
    return $Bool_pick(_held_0, $$save_choice({$: "Active", "decision": __0, "access": {$: "Access", "eligible": __1, "epoch": __2, "held": _held_0}, "binding": __3, "feedback": __4, "work": __5}, _enabled_0), $$choose({$: "Active", "decision": __0, "access": {$: "Access", "eligible": __1, "epoch": __2, "held": _held_0}, "binding": __3, "feedback": __4, "work": __5}, _enabled_0));
  } else {
    return $idle(_s_0);
  }
}

function $host_request(_s_0, _enabled_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const __0 = _t_0["revision"];
  const _t_1 = _s_0["access"];
  const _eligible_0 = _t_1["eligible"];
  const __1 = _t_1["epoch"];
  const __2 = _t_1["held"];
  const __3 = _s_0["binding"];
  const __4 = _s_0["feedback"];
  const __5 = _s_0["work"];
  const _revoke_0 = $$Bool_and($$Bool_not(_enabled_0), $$permission(_intent_0));
  return $Bool_pick(_eligible_0, $$request(true, {$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": __0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": __1, "held": __2}, "binding": __3, "feedback": __4, "work": __5}, _enabled_0), $$Bool_pick(_revoke_0, $$save_choice({$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": __0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": __1, "held": __2}, "binding": __3, "feedback": __4, "work": __5}, false), $$idle({$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": __0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": __1, "held": __2}, "binding": __3, "feedback": __4, "work": __5})));
}

function $lose(_s_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const _rev_0 = _t_0["revision"];
  const _t_1 = _s_0["access"];
  const _epoch_0 = _t_1["epoch"];
  const _b_0 = _s_0["binding"];
  const _t_2 = _s_0["work"];
  const _n_0 = _t_2["issued"];
  const _entries_0 = _t_2["pending"];
  const _owed_0 = _t_2["repair"];
  const _x_0 = $$Bool_not($$empty(_entries_0));
  const _due_0 = (_owed_0 || _x_0);
  return $protect({$: "Active", "decision": {$: "Decision", "intent": $$choice($$wants_on(_intent_0), false), "revision": nat_chk(_rev_0 + 1)}, "access": {$: "Access", "eligible": false, "epoch": nat_chk(_epoch_0 + 1), "held": false}, "binding": $$snapshot(_b_0), "feedback": {$: "Feedback", "reported": false, "confidence": {$: "None"}, "unavailable": false}, "work": {$: "Work", "issued": _n_0, "pending": _entries_0, "repair": _due_0}}, _due_0);
}

function $needs_restored_mute(_b_0, _confidence_0) {
  const _t_0 = _b_0["handler"];
  if (_t_0 == 0) {
    return false;
  } else {
    const _t_1 = _b_0["track"];
    if (_t_1 == 0) {
      return false;
    } else {
      const _t_2 = _b_0["track_state"];
      if (_t_2.$ === "CurrentTrack") {
        return $Bool_not($$matches(_confidence_0, false));
      } else if (_t_2.$ === "Provisional") {
        const _observation_0 = _t_2["observation"];
        return $Bool_not($$matches(_observation_0, false));
      } else {
        return false;
      }
    }
  }
}

function $restore(_s_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const _rev_0 = _t_0["revision"];
  const _t_1 = _s_0["access"];
  const _epoch_0 = _t_1["epoch"];
  const _t_2 = _s_0["binding"];
  const _t_3 = _t_2["handler"];
  if (_t_3 == 0) {
    const _t_4 = _s_0["feedback"];
    const _t_5 = _s_0["work"];
    const _n_0 = _t_5["issued"];
    const _enabled_0 = $$wants_on(_intent_0);
    return $idle({$: "Active", "decision": {$: "Decision", "intent": $$choice(_enabled_0, true), "revision": nat_chk(_rev_0 + 1)}, "access": {$: "Access", "eligible": true, "epoch": nat_chk(_epoch_0 + 1), "held": false}, "binding": $$lobby(), "feedback": {$: "Feedback", "reported": _enabled_0, "confidence": {$: "Some", "value": _enabled_0}, "unavailable": false}, "work": {$: "Work", "issued": _n_0, "pending": {$: "Nil"}, "repair": false}});
  } else {
    const _70_0 = (_t_3 - 0);
    const __8 = _t_2["track"];
    const __9 = _t_2["incarnation"];
    const __10 = _t_2["track_state"];
    const _t_6 = _s_0["feedback"];
    const _reported_1 = _t_6["reported"];
    const _confidence_1 = _t_6["confidence"];
    const _t_7 = _s_0["work"];
    const _n_1 = _t_7["issued"];
    const _entries_0 = _t_7["pending"];
    const _owed_0 = _t_7["repair"];
    const _enabled_1 = $$wants_on(_intent_0);
    const _x_0 = (_owed_0 || _enabled_1);
    const _x_1 = (_x_0 || _reported_1);
    const _x_2 = $$needs_restored_mute({$: "Binding", "handler": _70_0, "track": __8, "incarnation": __9, "track_state": __10}, _confidence_1);
    const _due_0 = (_x_1 || _x_2);
    return $drain({$: "Active", "decision": {$: "Decision", "intent": $$choice(_enabled_1, true), "revision": nat_chk(_rev_0 + 1)}, "access": {$: "Access", "eligible": true, "epoch": nat_chk(_epoch_0 + 1), "held": false}, "binding": $$snapshot({$: "Binding", "handler": _70_0, "track": __8, "incarnation": __9, "track_state": __10}), "feedback": {$: "Feedback", "reported": _reported_1, "confidence": _confidence_1, "unavailable": false}, "work": {$: "Work", "issued": _n_1, "pending": _entries_0, "repair": _due_0}});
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

function $change_hold(_s_0, _eligible_0, _held_0, _forced_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const _rev_0 = _t_0["revision"];
  const _t_1 = _s_0["access"];
  const _was_eligible_0 = _t_1["eligible"];
  const _epoch_0 = _t_1["epoch"];
  const _b_0 = _s_0["binding"];
  const _t_2 = _s_0["work"];
  const _n_0 = _t_2["issued"];
  const _entries_0 = _t_2["pending"];
  const _enabled_0 = $$Bool_and(_eligible_0, $$wants_on(_intent_0));
  const _control_0 = $$Bool_pick((_was_eligible_0 !== _eligible_0), nat_chk(_epoch_0 + 1), _epoch_0);
  const _keep_sdk_intent_0 = $$Bool_and($$Bool_and($$Bool_not(_held_0), $$Bool_not(_forced_0)), _was_eligible_0);
  return $idle({$: "Active", "decision": {$: "Decision", "intent": $$choice($$wants_on(_intent_0), (_eligible_0 || _keep_sdk_intent_0)), "revision": nat_chk(_rev_0 + 1)}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _control_0, "held": _held_0}, "binding": $$snapshot(_b_0), "feedback": {$: "Feedback", "reported": _enabled_0, "confidence": {$: "None"}, "unavailable": false}, "work": {$: "Work", "issued": _n_0, "pending": _entries_0, "repair": false}});
}

function $live_access(_s_0, _was_eligible_0, _eligible_0, _forced_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const __0 = _t_0["revision"];
  const __1 = _s_0["access"];
  const __2 = _s_0["binding"];
  const __3 = _s_0["feedback"];
  const __4 = _s_0["work"];
  const _revoked_0 = $$Bool_and($$Bool_and(_forced_0, $$Bool_not(_was_eligible_0)), $$permission(_intent_0));
  return $Bool_pick(_revoked_0, $$lose({$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": __0}, "access": __1, "binding": __2, "feedback": __3, "work": __4}), $$eligibility(_was_eligible_0, _eligible_0, {$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": __0}, "access": __1, "binding": __2, "feedback": __3, "work": __4}));
}

function $apply_access(_changed_hold_0, _was_eligible_0, _eligible_0, _held_0, _forced_0, _s_0) {
  if (_changed_hold_0) {
    return $change_hold(_s_0, _eligible_0, _held_0, _forced_0);
  } else {
    if (_held_0) {
      return $Bool_pick((_was_eligible_0 !== _eligible_0), $$change_hold(_s_0, _eligible_0, true, _forced_0), $$idle(_s_0));
    } else {
      return $live_access(_s_0, _was_eligible_0, _eligible_0, _forced_0);
    }
  }
}

function $update_access(_s_0, _available_0, _forced_0, _held_0) {
  const __0 = _s_0["decision"];
  const _t_0 = _s_0["access"];
  const _was_eligible_0 = _t_0["eligible"];
  const __1 = _t_0["epoch"];
  const _was_held_0 = _t_0["held"];
  const __2 = _s_0["binding"];
  const __3 = _s_0["feedback"];
  const __4 = _s_0["work"];
  const _eligible_0 = $$Bool_and($$Bool_not(_forced_0), (_available_0 || _held_0));
  return $apply_access((_was_held_0 !== _held_0), _was_eligible_0, _eligible_0, _held_0, _forced_0, {$: "Active", "decision": __0, "access": {$: "Access", "eligible": _was_eligible_0, "epoch": __1, "held": _was_held_0}, "binding": __2, "feedback": __3, "work": __4});
}

function $capture_available(_valid_0, _available_0, _s_0) {
  if (_valid_0) {
    if (!_available_0) {
      const _d_0 = _s_0["decision"];
      const _a_0 = _s_0["access"];
      const _b_0 = _s_0["binding"];
      const _w_0 = _s_0["work"];
      return $idle({$: "Active", "decision": _d_0, "access": _a_0, "binding": _b_0, "feedback": {$: "Feedback", "reported": false, "confidence": {$: "None"}, "unavailable": true}, "work": _w_0});
    } else {
      const _t_0 = _s_0["decision"];
      const _intent_0 = _t_0["intent"];
      const _rev_0 = _t_0["revision"];
      const _a_1 = _s_0["access"];
      const _b_1 = _s_0["binding"];
      const _t_1 = _s_0["feedback"];
      const __1 = _t_1["reported"];
      const __2 = _t_1["confidence"];
      const _t_2 = _t_1["unavailable"];
      if (_t_2) {
        const _w_1 = _s_0["work"];
        const _enabled_0 = $$wants_on(_intent_0);
        return $idle({$: "Active", "decision": {$: "Decision", "intent": $$choice(_enabled_0, true), "revision": _rev_0}, "access": _a_1, "binding": _b_1, "feedback": {$: "Feedback", "reported": _enabled_0, "confidence": {$: "Some", "value": _enabled_0}, "unavailable": false}, "work": _w_1});
      } else {
        const _w_2 = _s_0["work"];
        return $idle({$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": _a_1, "binding": _b_1, "feedback": {$: "Feedback", "reported": __1, "confidence": __2, "unavailable": _t_2}, "work": _w_2});
      }
    }
  } else {
    return $idle(_s_0);
  }
}

function $observed(_s_0, _enabled_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const _rev_0 = _t_0["revision"];
  const _a_0 = _s_0["access"];
  const _b_0 = _s_0["binding"];
  const _t_1 = _s_0["feedback"];
  const _unavailable_0 = _t_1["unavailable"];
  const _w_0 = _s_0["work"];
  return {$: "Active", "decision": {$: "Decision", "intent": $$choice($$wants_on(_intent_0), $$Bool_and($$permission(_intent_0), _enabled_0)), "revision": _rev_0}, "access": _a_0, "binding": _b_0, "feedback": {$: "Feedback", "reported": _enabled_0, "confidence": {$: "Some", "value": _enabled_0}, "unavailable": _unavailable_0}, "work": _w_0};
}

function $failed(_s_0, _enabled_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const _rev_0 = _t_0["revision"];
  const _a_0 = _s_0["access"];
  const _b_0 = _s_0["binding"];
  const _t_1 = _s_0["feedback"];
  const _shown_0 = _t_1["reported"];
  const _unavailable_0 = _t_1["unavailable"];
  const _t_2 = _s_0["work"];
  const _n_0 = _t_2["issued"];
  const _pending_0 = _t_2["pending"];
  const _uncertain_0 = {$: "Active", "decision": {$: "Decision", "intent": $$choice($$wants_on(_intent_0), false), "revision": _rev_0}, "access": _a_0, "binding": _b_0, "feedback": {$: "Feedback", "reported": _shown_0, "confidence": {$: "None"}, "unavailable": _unavailable_0}, "work": {$: "Work", "issued": _n_0, "pending": _pending_0, "repair": false}};
  return $Bool_pick(_enabled_0, $$protect(_uncertain_0, false), $$idle(_uncertain_0));
}

function $attach_due(_seed_0, _revision_0, _allowed_0, _track_0) {
  if (_seed_0.$ === "None") {
    return _allowed_0;
  } else {
    const _t_0 = _seed_0["value"];
    const _issued_0 = _t_0["revision"];
    const _publish_0 = _t_0["publish"];
    const _mismatch_0 = (_allowed_0 !== _publish_0);
    const _refresh_0 = $$Bool_and($$Bool_and($$Bool_and(_allowed_0, _publish_0), $$present(_track_0)), $$Bool_not($$Nat_is_eq(_issued_0, _revision_0)));
    return (_mismatch_0 || _refresh_0);
  }
}

function $attach(_s_0, _handler_0, _track_0, _seed_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const _rev_0 = _t_0["revision"];
  const _t_1 = _s_0["access"];
  const _eligible_0 = _t_1["eligible"];
  const _epoch_0 = _t_1["epoch"];
  const _held_0 = _t_1["held"];
  const _t_2 = _s_0["feedback"];
  const _shown_0 = _t_2["reported"];
  const _t_3 = _s_0["work"];
  const _n_0 = _t_3["issued"];
  const _due_0 = $$attach_due(_seed_0, _rev_0, $$Bool_and($$Bool_and($$permission(_intent_0), _eligible_0), $$Bool_not(_held_0)), _track_0);
  return $drain({$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": _held_0}, "binding": {$: "Binding", "handler": _handler_0, "track": _track_0, "incarnation": 0, "track_state": {$: "Snapshot"}}, "feedback": {$: "Feedback", "reported": _shown_0, "confidence": {$: "None"}, "unavailable": false}, "work": {$: "Work", "issued": _n_0, "pending": {$: "Nil"}, "repair": _due_0}});
}

function $detach(_valid_0, _s_0) {
  if (!_valid_0) {
    return $idle(_s_0);
  } else {
    const _t_0 = _s_0["decision"];
    const _intent_0 = _t_0["intent"];
    const _rev_0 = _t_0["revision"];
    const _t_1 = _s_0["access"];
    const _eligible_0 = _t_1["eligible"];
    const _epoch_0 = _t_1["epoch"];
    const _held_0 = _t_1["held"];
    const _t_2 = _s_0["feedback"];
    const _shown_0 = _t_2["reported"];
    const _unavailable_0 = _t_2["unavailable"];
    const _t_3 = _s_0["work"];
    const _n_0 = _t_3["issued"];
    const _enabled_0 = $$Bool_and($$permission(_intent_0), _eligible_0);
    return $drain({$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": _held_0}, "binding": $$lobby(), "feedback": {$: "Feedback", "reported": _shown_0, "confidence": {$: "Some", "value": _shown_0}, "unavailable": _unavailable_0}, "work": {$: "Work", "issued": _n_0, "pending": {$: "Nil"}, "repair": (_enabled_0 !== _shown_0)}});
  }
}

function $arrived(_allowed_0, _s_0, _due_0) {
  if (_allowed_0) {
    return $schedule(_s_0, _due_0);
  } else {
    return $protect(_s_0, _due_0);
  }
}

function $different_track(_s_0, _track_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const _rev_0 = _t_0["revision"];
  const _t_1 = _s_0["access"];
  const _eligible_0 = _t_1["eligible"];
  const _epoch_0 = _t_1["epoch"];
  const _held_0 = _t_1["held"];
  const _t_2 = _s_0["binding"];
  const _h_0 = _t_2["handler"];
  const _prior_0 = _t_2["track"];
  const _inc_0 = _t_2["incarnation"];
  const _slot_0 = _t_2["track_state"];
  const _t_3 = _s_0["feedback"];
  const _shown_0 = _t_3["reported"];
  const _unavailable_0 = _t_3["unavailable"];
  const _t_4 = _s_0["work"];
  const _n_0 = _t_4["issued"];
  const _entries_0 = _t_4["pending"];
  const _owed_0 = _t_4["repair"];
  const _allowed_0 = $$Bool_and($$permission(_intent_0), _eligible_0);
  const _x_0 = $$awaiting(_slot_0);
  const _x_1 = (_owed_0 || _x_0);
  const _x_2 = $$Bool_and($$Bool_and(_allowed_0, $$present(_prior_0)), $$Bool_not($$empty(_entries_0)));
  const _due_0 = (_x_1 || _x_2);
  const _next_0 = {$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": _held_0}, "binding": {$: "Binding", "handler": _h_0, "track": _track_0, "incarnation": nat_chk(_inc_0 + 1), "track_state": {$: "CurrentTrack"}}, "feedback": {$: "Feedback", "reported": _shown_0, "confidence": {$: "None"}, "unavailable": _unavailable_0}, "work": {$: "Work", "issued": _n_0, "pending": _entries_0, "repair": _due_0}};
  return $arrived(_allowed_0, _next_0, _due_0);
}

function $same_track(_s_0) {
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const _rev_0 = _t_0["revision"];
  const _t_1 = _s_0["access"];
  const _eligible_0 = _t_1["eligible"];
  const _epoch_0 = _t_1["epoch"];
  const _held_0 = _t_1["held"];
  const _t_2 = _s_0["binding"];
  const _h_0 = _t_2["handler"];
  const _t_3 = _t_2["track"];
  const _inc_0 = _t_2["incarnation"];
  const _t_4 = _t_2["track_state"];
  if (_t_4.$ === "Provisional") {
    const _t_5 = _t_4["observation"];
    if (_t_5.$ === "Some") {
      const _value_0 = _t_5["value"];
      const _f_0 = _s_0["feedback"];
      const _w_0 = _s_0["work"];
      return $idle($$observed({$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": _held_0}, "binding": {$: "Binding", "handler": _h_0, "track": _t_3, "incarnation": _inc_0, "track_state": {$: "CurrentTrack"}}, "feedback": _f_0, "work": _w_0}, _value_0));
    } else {
      const _f_1 = _s_0["feedback"];
      const _t_6 = _s_0["work"];
      const _n_0 = _t_6["issued"];
      const _entries_0 = _t_6["pending"];
      const _due_0 = _t_6["repair"];
      const _next_0 = {$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": _held_0}, "binding": {$: "Binding", "handler": _h_0, "track": _t_3, "incarnation": _inc_0, "track_state": {$: "CurrentTrack"}}, "feedback": _f_1, "work": {$: "Work", "issued": _n_0, "pending": _entries_0, "repair": _due_0}};
      return $Bool_pick($$empty(_entries_0), $$arrived($$Bool_and($$permission(_intent_0), _eligible_0), _next_0, _due_0), $$idle(_next_0));
    }
  } else if (_t_4.$ === "Snapshot") {
    const _f_2 = _s_0["feedback"];
    const _t_7 = _s_0["work"];
    const _n_1 = _t_7["issued"];
    const _entries_1 = _t_7["pending"];
    const _due_1 = _t_7["repair"];
    return $arrived($$Bool_and($$permission(_intent_0), _eligible_0), {$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": _held_0}, "binding": {$: "Binding", "handler": _h_0, "track": _t_3, "incarnation": _inc_0, "track_state": {$: "CurrentTrack"}}, "feedback": _f_2, "work": {$: "Work", "issued": _n_1, "pending": _entries_1, "repair": _due_1}}, _due_1);
  } else {
    const _f_3 = _s_0["feedback"];
    const _w_1 = _s_0["work"];
    return $idle({$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": _rev_0}, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": _held_0}, "binding": {$: "Binding", "handler": _h_0, "track": _t_3, "incarnation": _inc_0, "track_state": _t_4}, "feedback": _f_3, "work": _w_1});
  }
}

function $change_track(_valid_0, _s_0, _track_0) {
  if (!_valid_0) {
    return $idle(_s_0);
  } else {
    const __0 = _s_0["decision"];
    const __1 = _s_0["access"];
    const _t_0 = _s_0["binding"];
    const __2 = _t_0["handler"];
    const _prior_0 = _t_0["track"];
    const __3 = _t_0["incarnation"];
    const __4 = _t_0["track_state"];
    const __5 = _s_0["feedback"];
    const __6 = _s_0["work"];
    return $Bool_pick($$Nat_is_eq(_prior_0, _track_0), $$same_track({$: "Active", "decision": __0, "access": __1, "binding": {$: "Binding", "handler": __2, "track": _prior_0, "incarnation": __3, "track_state": __4}, "feedback": __5, "work": __6}), $$different_track({$: "Active", "decision": __0, "access": __1, "binding": {$: "Binding", "handler": __2, "track": _prior_0, "incarnation": __3, "track_state": __4}, "feedback": __5, "work": __6}, _track_0));
  }
}

function $prepend(_entry_0, _removal_0) {
  const _found_0 = _removal_0["found"];
  const _rest_0 = _removal_0["rest"];
  return {$: "Removal", "found": _found_0, "rest": {$: "Con", "head": _entry_0, "tail": _rest_0}};
}

function $remove_entry(_entries_0, _ticket_0) {
  if (_entries_0.$ === "Nil") {
    return {$: "Removal", "found": {$: "None"}, "rest": {$: "Nil"}};
  } else {
    const _t_0 = _entries_0["head"];
    const _id_0 = _t_0["ticket"];
    const __0 = _t_0["revision"];
    const __1 = _t_0["epoch"];
    const __2 = _t_0["handler"];
    const __3 = _t_0["track"];
    const __4 = _t_0["incarnation"];
    const __5 = _t_0["enabled"];
    const _tail_0 = _entries_0["tail"];
    return $Bool_pick($$Nat_is_eq(_id_0, _ticket_0), {$: "Removal", "found": {$: "Some", "value": {$: "Write", "ticket": _id_0, "revision": __0, "epoch": __1, "handler": __2, "track": __3, "incarnation": __4, "enabled": __5}}, "rest": _tail_0}, $$prepend({$: "Write", "ticket": _id_0, "revision": __0, "epoch": __1, "handler": __2, "track": __3, "incarnation": __4, "enabled": __5}, $$remove_entry(_tail_0, _ticket_0)));
  }
}

function $destination(_h_0, _source_0, _start_0, _track_0, _inc_0) {
  if (_h_0 == 0) {
    return $Bool_pick($$Bool_and($$Nat_is_eq(_source_0, _track_0), $$Nat_is_eq(_start_0, _inc_0)), {$: "Here"}, {$: "Obsolete"});
  } else {
    if (_source_0 == 0) {
      const _before_0 = $$Bool_pick($$Bool_and($$Nat_is_eq(_start_0, _inc_0), $$Bool_not($$present(_track_0))), {$: "BeforeArrival"}, {$: "Obsolete"});
      return $Bool_pick($$Bool_and($$Nat_is_eq(nat_chk(_start_0 + 1), _inc_0), $$present(_track_0)), {$: "FirstArrival", "track": _track_0}, _before_0);
    } else {
      const _source_1 = (_source_0 - 0);
      return $Bool_pick($$Bool_and($$Nat_is_eq(_source_1, _track_0), $$Nat_is_eq(_start_0, _inc_0)), {$: "Here"}, {$: "Obsolete"});
    }
  }
}

function $authority(_entry_0, _s_0) {
  const _id_0 = _entry_0["ticket"];
  const _rev_0 = _entry_0["revision"];
  const _epoch_0 = _entry_0["epoch"];
  const _h_0 = _entry_0["handler"];
  const _source_0 = _entry_0["track"];
  const _start_0 = _entry_0["incarnation"];
  const _t_0 = _s_0["decision"];
  const _now_rev_0 = _t_0["revision"];
  const _t_1 = _s_0["access"];
  const _now_epoch_0 = _t_1["epoch"];
  const _t_2 = _s_0["binding"];
  const _now_handler_0 = _t_2["handler"];
  const _track_0 = _t_2["track"];
  const _inc_0 = _t_2["incarnation"];
  const _t_3 = _s_0["work"];
  const _latest_0 = _t_3["issued"];
  const _current_0 = $$Bool_and($$Bool_and($$Bool_and($$Nat_is_eq(_id_0, _latest_0), $$Nat_is_eq(_rev_0, _now_rev_0)), $$Nat_is_eq(_epoch_0, _now_epoch_0)), $$Nat_is_eq(_h_0, _now_handler_0));
  return $Bool_pick(_current_0, $$destination(_h_0, _source_0, _start_0, _track_0, _inc_0), {$: "Obsolete"});
}

function $agrees(_outcome_0, _target_0) {
  if (_outcome_0.$ === "Observed") {
    const _value_0 = _outcome_0["enabled"];
    return $Bool_not((_value_0 !== _target_0));
  } else {
    return false;
  }
}

function $protectable_return(_target_0, _b_0, _entry_0, _outcome_0) {
  if (!_target_0) {
    const _t_0 = _b_0["handler"];
    if (_t_0 == 0) {
      return 0;
    } else {
      const _handler_0 = (_t_0 - 1);
      const _t_1 = _b_0["track"];
      if (_t_1 == 0) {
        const _incarnation_1 = _b_0["incarnation"];
        const _t_2 = _entry_0["handler"];
        if (_t_2 == 0) {
          return 0;
        } else {
          const _author_0 = (_t_2 - 1);
          const _t_3 = _entry_0["track"];
          if (_t_3 == 0) {
            const _start_1 = _entry_0["incarnation"];
            const _t_4 = _entry_0["enabled"];
            if (_t_4) {
              if (_outcome_0.$ === "Published") {
                const _track_0 = _outcome_0["track"];
                return $Bool_pick($$Bool_and($$Nat_is_eq(_handler_0, _author_0), $$Nat_is_eq(_incarnation_1, _start_1)), _track_0, 0);
              } else {
                return 0;
              }
            } else {
              return 0;
            }
          } else {
            return 0;
          }
        }
      } else {
        return 0;
      }
    }
  } else {
    return 0;
  }
}

function $stale_return(_track_0, _s_0, _due_0) {
  if (_track_0 == 0) {
    return $schedule(_s_0, _due_0);
  } else {
    const _d_0 = _s_0["decision"];
    const _a_0 = _s_0["access"];
    const _t_0 = _s_0["binding"];
    const _h_0 = _t_0["handler"];
    const _inc_0 = _t_0["incarnation"];
    const _f_0 = _s_0["feedback"];
    const _t_1 = _s_0["work"];
    const _n_0 = _t_1["issued"];
    const _entries_0 = _t_1["pending"];
    const _owed_0 = _t_1["repair"];
    return $issue({$: "Active", "decision": _d_0, "access": _a_0, "binding": {$: "Binding", "handler": _h_0, "track": _track_0, "incarnation": nat_chk(_inc_0 + 1), "track_state": {$: "Provisional", "observation": {$: "None"}}}, "feedback": _f_0, "work": {$: "Work", "issued": _n_0, "pending": _entries_0, "repair": _owed_0}}, false, $$Bool_not($$empty(_entries_0)));
  }
}

function $obsolete(_entry_0, _outcome_0, _s_0) {
  const __0 = _entry_0["ticket"];
  const __1 = _entry_0["revision"];
  const __2 = _entry_0["epoch"];
  const __3 = _entry_0["handler"];
  const __4 = _entry_0["track"];
  const __5 = _entry_0["incarnation"];
  const _enabled_0 = _entry_0["enabled"];
  const _t_0 = _s_0["decision"];
  const _intent_0 = _t_0["intent"];
  const __6 = _t_0["revision"];
  const _t_1 = _s_0["access"];
  const _eligible_0 = _t_1["eligible"];
  const __7 = _t_1["epoch"];
  const __8 = _t_1["held"];
  const _b_0 = _s_0["binding"];
  const _f_0 = _s_0["feedback"];
  const _t_2 = _s_0["work"];
  const __9 = _t_2["issued"];
  const _pending_0 = _t_2["pending"];
  const _owed_0 = _t_2["repair"];
  const _target_0 = $$Bool_and($$permission(_intent_0), _eligible_0);
  const _unconfirmed_0 = $$Bool_and($$empty(_pending_0), $$needs_write(_b_0, _f_0, _target_0));
  const _x_0 = (_enabled_0 !== _target_0);
  const _x_1 = (_owed_0 || _x_0);
  const _x_2 = $$Bool_not($$agrees(_outcome_0, _target_0));
  const _x_3 = (_x_1 || _x_2);
  const _due_0 = (_x_3 || _unconfirmed_0);
  return $stale_return($$protectable_return(_target_0, _b_0, {$: "Write", "ticket": __0, "revision": __1, "epoch": __2, "handler": __3, "track": __4, "incarnation": __5, "enabled": _enabled_0}, _outcome_0), {$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": __6}, "access": {$: "Access", "eligible": _eligible_0, "epoch": __7, "held": __8}, "binding": _b_0, "feedback": _f_0, "work": {$: "Work", "issued": __9, "pending": _pending_0, "repair": _owed_0}}, _due_0);
}

function $record_observation(_s_0, _value_0) {
  const _d_0 = _s_0["decision"];
  const _a_0 = _s_0["access"];
  const _t_0 = _s_0["binding"];
  const _h_0 = _t_0["handler"];
  const _t_1 = _t_0["track"];
  const _inc_0 = _t_0["incarnation"];
  const _t_2 = _t_0["track_state"];
  if (_t_2.$ === "Provisional") {
    const _f_0 = _s_0["feedback"];
    const _w_0 = _s_0["work"];
    return {$: "Active", "decision": _d_0, "access": _a_0, "binding": {$: "Binding", "handler": _h_0, "track": _t_1, "incarnation": _inc_0, "track_state": {$: "Provisional", "observation": {$: "Some", "value": _value_0}}}, "feedback": _f_0, "work": _w_0};
  } else {
    const _f_1 = _s_0["feedback"];
    const _w_1 = _s_0["work"];
    return $observed({$: "Active", "decision": _d_0, "access": _a_0, "binding": {$: "Binding", "handler": _h_0, "track": _t_1, "incarnation": _inc_0, "track_state": _t_2}, "feedback": _f_1, "work": _w_1}, _value_0);
  }
}

function $complete(_s_0, _expected_0, _value_0) {
  const __0 = _s_0["decision"];
  const __1 = _s_0["access"];
  const __2 = _s_0["binding"];
  const __3 = _s_0["feedback"];
  const _t_0 = _s_0["work"];
  const __4 = _t_0["issued"];
  const __5 = _t_0["pending"];
  const _owed_0 = _t_0["repair"];
  return $schedule($$record_observation({$: "Active", "decision": __0, "access": __1, "binding": __2, "feedback": __3, "work": {$: "Work", "issued": __4, "pending": __5, "repair": _owed_0}}, _value_0), $$Bool_and(_owed_0, $$Bool_not((_expected_0 !== _value_0))));
}

function $buffer(_s_0, _track_0, _enabled_0) {
  const _d_0 = _s_0["decision"];
  const _a_0 = _s_0["access"];
  const _t_0 = _s_0["binding"];
  const _h_0 = _t_0["handler"];
  const _inc_0 = _t_0["incarnation"];
  const _f_0 = _s_0["feedback"];
  const _w_0 = _s_0["work"];
  return $idle({$: "Active", "decision": _d_0, "access": _a_0, "binding": {$: "Binding", "handler": _h_0, "track": _track_0, "incarnation": nat_chk(_inc_0 + 1), "track_state": {$: "Provisional", "observation": {$: "Some", "value": _enabled_0}}}, "feedback": _f_0, "work": _w_0});
}

function $write_value(_entry_0) {
  const _enabled_0 = _entry_0["enabled"];
  return _enabled_0;
}

function $receipt(_owner_0, _entry_0, _outcome_0, _s_0) {
  if (_owner_0.$ === "Obsolete") {
    return $obsolete(_entry_0, _outcome_0, _s_0);
  } else if (_owner_0.$ === "Here") {
    if (_outcome_0.$ === "Observed") {
      const _value_0 = _outcome_0["enabled"];
      return $complete(_s_0, $$write_value(_entry_0), _value_0);
    } else {
      return $failed(_s_0, $$write_value(_entry_0));
    }
  } else if (_owner_0.$ === "FirstArrival") {
    const _current_0 = _owner_0["track"];
    if (_outcome_0.$ === "Published") {
      const _returned_0 = _outcome_0["track"];
      const _value_1 = _outcome_0["enabled"];
      return $Bool_pick($$Nat_is_eq(_current_0, _returned_0), $$complete(_s_0, true, _value_1), $$schedule(_s_0, true));
    } else {
      return $failed(_s_0, $$write_value(_entry_0));
    }
  } else {
    if (_outcome_0.$ === "Published") {
      const _track_0 = _outcome_0["track"];
      const _value_2 = _outcome_0["enabled"];
      return $buffer(_s_0, _track_0, _value_2);
    } else {
      return $failed(_s_0, $$write_value(_entry_0));
    }
  }
}

function $settle(_removal_0, _outcome_0, _s_0) {
  const _t_0 = _removal_0["found"];
  if (_t_0.$ === "None") {
    return $idle(_s_0);
  } else {
    const _entry_0 = _t_0["value"];
    const __1 = _removal_0["rest"];
    const _d_0 = _s_0["decision"];
    const _a_0 = _s_0["access"];
    const _b_0 = _s_0["binding"];
    const _f_0 = _s_0["feedback"];
    const _t_1 = _s_0["work"];
    const _n_0 = _t_1["issued"];
    const __2 = _t_1["pending"];
    const _owed_0 = _t_1["repair"];
    return $receipt($$authority(_entry_0, {$: "Active", "decision": _d_0, "access": _a_0, "binding": _b_0, "feedback": _f_0, "work": {$: "Work", "issued": _n_0, "pending": __2, "repair": _owed_0}}), _entry_0, _outcome_0, {$: "Active", "decision": _d_0, "access": _a_0, "binding": _b_0, "feedback": _f_0, "work": {$: "Work", "issued": _n_0, "pending": __1, "repair": _owed_0}});
  }
}

function $dispatch(_event_0, _s_0) {
  if (_event_0.$ === "Eligibility") {
    const _available_0 = _event_0["available"];
    const _forced_0 = _event_0["forced"];
    const _held_0 = _event_0["held"];
    return $update_access(_s_0, _available_0, _forced_0, _held_0);
  } else if (_event_0.$ === "Set") {
    const _control_0 = _event_0["control"];
    const _enabled_0 = _event_0["enabled"];
    const __0 = _s_0["decision"];
    const _t_0 = _s_0["access"];
    const _eligible_0 = _t_0["eligible"];
    const _epoch_0 = _t_0["epoch"];
    const __1 = _t_0["held"];
    const __2 = _s_0["binding"];
    const __3 = _s_0["feedback"];
    const __4 = _s_0["work"];
    return $request($$Bool_and(_eligible_0, $$Nat_is_eq(_epoch_0, _control_0)), {$: "Active", "decision": __0, "access": {$: "Access", "eligible": _eligible_0, "epoch": _epoch_0, "held": __1}, "binding": __2, "feedback": __3, "work": __4}, _enabled_0);
  } else if (_event_0.$ === "HostSet") {
    const _enabled_1 = _event_0["enabled"];
    return $host_request(_s_0, _enabled_1);
  } else if (_event_0.$ === "Toggle") {
    const _control_1 = _event_0["control"];
    const _t_1 = _s_0["decision"];
    const _intent_0 = _t_1["intent"];
    const __5 = _t_1["revision"];
    const _t_2 = _s_0["access"];
    const _eligible_1 = _t_2["eligible"];
    const _epoch_1 = _t_2["epoch"];
    const _held_1 = _t_2["held"];
    const __6 = _s_0["binding"];
    const _t_3 = _s_0["feedback"];
    const _reported_0 = _t_3["reported"];
    const __7 = _t_3["confidence"];
    const _unavailable_0 = _t_3["unavailable"];
    const _t_4 = _s_0["work"];
    const __8 = _t_4["issued"];
    const _pending_0 = _t_4["pending"];
    const __9 = _t_4["repair"];
    const _shown_0 = $$Bool_pick(_held_1, $$wants_on(_intent_0), $$Bool_and(_reported_0, $$Bool_not(_unavailable_0)));
    const _x_0 = $$empty(_pending_0);
    return $request($$Bool_and($$Bool_and(_eligible_1, $$Nat_is_eq(_epoch_1, _control_1)), (_held_1 || _x_0)), {$: "Active", "decision": {$: "Decision", "intent": _intent_0, "revision": __5}, "access": {$: "Access", "eligible": _eligible_1, "epoch": _epoch_1, "held": _held_1}, "binding": __6, "feedback": {$: "Feedback", "reported": _reported_0, "confidence": __7, "unavailable": _unavailable_0}, "work": {$: "Work", "issued": __8, "pending": _pending_0, "repair": __9}}, $$Bool_not(_shown_0));
  } else if (_event_0.$ === "Attach") {
    const _handler_0 = _event_0["handler"];
    const _track_0 = _event_0["track"];
    const _seed_0 = _event_0["seed"];
    return $attach(_s_0, _handler_0, _track_0, _seed_0);
  } else if (_event_0.$ === "CaptureAvailable") {
    const _handler_1 = _event_0["handler"];
    const _available_1 = _event_0["available"];
    const __10 = _s_0["decision"];
    const _t_5 = _s_0["access"];
    const _eligible_2 = _t_5["eligible"];
    const __11 = _t_5["epoch"];
    const _held_2 = _t_5["held"];
    const _t_6 = _s_0["binding"];
    const _current_0 = _t_6["handler"];
    const __12 = _t_6["track"];
    const __13 = _t_6["incarnation"];
    const __14 = _t_6["track_state"];
    const __15 = _s_0["feedback"];
    const __16 = _s_0["work"];
    return $capture_available($$Bool_and($$Bool_and(_eligible_2, $$Bool_not(_held_2)), $$Nat_is_eq(_current_0, _handler_1)), _available_1, {$: "Active", "decision": __10, "access": {$: "Access", "eligible": _eligible_2, "epoch": __11, "held": _held_2}, "binding": {$: "Binding", "handler": _current_0, "track": __12, "incarnation": __13, "track_state": __14}, "feedback": __15, "work": __16});
  } else if (_event_0.$ === "Detach") {
    const _handler_2 = _event_0["handler"];
    const __17 = _s_0["decision"];
    const __18 = _s_0["access"];
    const _t_7 = _s_0["binding"];
    const _current_1 = _t_7["handler"];
    const __19 = _t_7["track"];
    const __20 = _t_7["incarnation"];
    const __21 = _t_7["track_state"];
    const __22 = _s_0["feedback"];
    const __23 = _s_0["work"];
    return $detach($$Nat_is_eq(_current_1, _handler_2), {$: "Active", "decision": __17, "access": __18, "binding": {$: "Binding", "handler": _current_1, "track": __19, "incarnation": __20, "track_state": __21}, "feedback": __22, "work": __23});
  } else if (_event_0.$ === "TrackChanged") {
    const _handler_3 = _event_0["handler"];
    const _track_1 = _event_0["track"];
    const __24 = _s_0["decision"];
    const __25 = _s_0["access"];
    const _t_8 = _s_0["binding"];
    const _current_2 = _t_8["handler"];
    const __26 = _t_8["track"];
    const __27 = _t_8["incarnation"];
    const __28 = _t_8["track_state"];
    const __29 = _s_0["feedback"];
    const __30 = _s_0["work"];
    return $change_track($$Nat_is_eq(_current_2, _handler_3), {$: "Active", "decision": __24, "access": __25, "binding": {$: "Binding", "handler": _current_2, "track": __26, "incarnation": __27, "track_state": __28}, "feedback": __29, "work": __30}, _track_1);
  } else if (_event_0.$ === "Settled") {
    const _ticket_0 = _event_0["ticket"];
    const _outcome_0 = _event_0["outcome"];
    const __31 = _s_0["decision"];
    const __32 = _s_0["access"];
    const __33 = _s_0["binding"];
    const __34 = _s_0["feedback"];
    const _t_9 = _s_0["work"];
    const __35 = _t_9["issued"];
    const _pending_1 = _t_9["pending"];
    const __36 = _t_9["repair"];
    return $settle($$remove_entry(_pending_1, _ticket_0), _outcome_0, {$: "Active", "decision": __31, "access": __32, "binding": __33, "feedback": __34, "work": {$: "Work", "issued": __35, "pending": _pending_1, "repair": __36}});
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

function $Bool_pick(_c_0, _a_0, _b_0) {
  if (!_c_0) {
    return _b_0;
  } else {
    return _a_0;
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

const $$choice = $choice;
const $$lobby = $lobby;
const $$wants_on = $wants_on;
const $$permission = $permission;
const $$Bool_and = $Bool_and;
const $$Bool_not = $Bool_not;
const $$Bool_pick = $Bool_pick;
const $$empty = $empty;
const $$awaiting = $awaiting;
const $$retire_receipt = $retire_receipt;
const $$writing_track = $writing_track;
const $$command = $command;
const $$matches = $matches;
const $$snapshot = $snapshot;
const $$needs_write = $needs_write;
const $$choice_feedback = $choice_feedback;
const $$protect = $protect;
const $$drain = $drain;
const $$replace_choice = $replace_choice;
const $$idle = $idle;
const $$save_choice = $save_choice;
const $$choose = $choose;
const $$request = $request;
const $$needs_restored_mute = $needs_restored_mute;
const $$lose = $lose;
const $$eligibility = $eligibility;
const $$change_hold = $change_hold;
const $$present = $present;
const $$Nat_is_eq = $Nat_is_eq;
const $$attach_due = $attach_due;
const $$observed = $observed;
const $$arrived = $arrived;
const $$same_track = $same_track;
const $$different_track = $different_track;
const $$remove_entry = $remove_entry;
const $$prepend = $prepend;
const $$destination = $destination;
const $$agrees = $agrees;
const $$protectable_return = $protectable_return;
const $$record_observation = $record_observation;
const $$write_value = $write_value;
const $$complete = $complete;
const $$schedule = $schedule;
const $$authority = $authority;export default {
  "wants_on": run_lib((a0) => run_loop($wants_on(a0)), 1),
  "permission": run_lib((a0) => run_loop($permission(a0)), 1),
  "choice": run_lib((a0,a1) => run_loop($choice(a0,a1)), 2),
  "present": run_lib((a0) => run_loop($present(nat_in(a0))), 1),
  "empty": run_lib((a0) => run_loop($empty(a0)), 1),
  "lobby": run_lib(() => run_loop($lobby()), 0),
  "initial": run_lib((a0) => run_loop($initial(a0)), 1),
  "awaiting": run_lib((a0) => run_loop($awaiting(a0)), 1),
  "actuator": run_lib((a0) => run_loop($actuator(a0)), 1),
  "view": run_lib((a0) => run_loop($view(a0)), 1),
  "idle": run_lib((a0) => run_loop($idle(a0)), 1),
  "accept": run_lib((a0,a1) => run_loop($accept(a0,a1)), 2),
  "command": run_lib((a0,a1,a2,a3) => run_loop($command(nat_in(a0),nat_in(a1),nat_in(a2),a3)), 4),
  "retire_receipt": run_lib((a0) => run_loop($retire_receipt(a0)), 1),
  "snapshot": run_lib((a0) => run_loop($snapshot(a0)), 1),
  "writing_track": run_lib((a0) => run_loop($writing_track(a0)), 1),
  "issue": run_lib((a0,a1,a2) => run_loop($issue(a0,a1,a2)), 3),
  "apply": run_lib((a0,a1,a2) => run_loop($apply(a0,a1,a2)), 3),
  "drain": run_lib((a0) => run_loop($drain(a0)), 1),
  "schedule": run_lib((a0,a1) => run_loop($schedule(a0,a1)), 2),
  "protect": run_lib((a0,a1) => run_loop($protect(a0,a1)), 2),
  "matches": run_lib((a0,a1) => run_loop($matches(a0,a1)), 2),
  "needs_write": run_lib((a0,a1,a2) => run_loop($needs_write(a0,a1,a2)), 3),
  "choice_feedback": run_lib((a0,a1,a2) => run_loop($choice_feedback(a0,a1,a2)), 3),
  "replace_choice": run_lib((a0,a1,a2) => run_loop($replace_choice(a0,a1,a2)), 3),
  "choose": run_lib((a0,a1) => run_loop($choose(a0,a1)), 2),
  "replace_saved_choice": run_lib((a0,a1,a2) => run_loop($replace_saved_choice(a0,a1,a2)), 3),
  "save_choice": run_lib((a0,a1) => run_loop($save_choice(a0,a1)), 2),
  "request": run_lib((a0,a1,a2) => run_loop($request(a0,a1,a2)), 3),
  "host_request": run_lib((a0,a1) => run_loop($host_request(a0,a1)), 2),
  "lose": run_lib((a0) => run_loop($lose(a0)), 1),
  "needs_restored_mute": run_lib((a0,a1) => run_loop($needs_restored_mute(a0,a1)), 2),
  "restore": run_lib((a0) => run_loop($restore(a0)), 1),
  "eligibility": run_lib((a0,a1,a2) => run_loop($eligibility(a0,a1,a2)), 3),
  "change_hold": run_lib((a0,a1,a2,a3) => run_loop($change_hold(a0,a1,a2,a3)), 4),
  "live_access": run_lib((a0,a1,a2,a3) => run_loop($live_access(a0,a1,a2,a3)), 4),
  "apply_access": run_lib((a0,a1,a2,a3,a4,a5) => run_loop($apply_access(a0,a1,a2,a3,a4,a5)), 6),
  "update_access": run_lib((a0,a1,a2,a3) => run_loop($update_access(a0,a1,a2,a3)), 4),
  "capture_available": run_lib((a0,a1,a2) => run_loop($capture_available(a0,a1,a2)), 3),
  "observed": run_lib((a0,a1) => run_loop($observed(a0,a1)), 2),
  "failed": run_lib((a0,a1) => run_loop($failed(a0,a1)), 2),
  "attach_due": run_lib((a0,a1,a2,a3) => run_loop($attach_due(a0,nat_in(a1),a2,nat_in(a3))), 4),
  "attach": run_lib((a0,a1,a2,a3) => run_loop($attach(a0,nat_in(a1),nat_in(a2),a3)), 4),
  "detach": run_lib((a0,a1) => run_loop($detach(a0,a1)), 2),
  "arrived": run_lib((a0,a1,a2) => run_loop($arrived(a0,a1,a2)), 3),
  "different_track": run_lib((a0,a1) => run_loop($different_track(a0,nat_in(a1))), 2),
  "same_track": run_lib((a0) => run_loop($same_track(a0)), 1),
  "change_track": run_lib((a0,a1,a2) => run_loop($change_track(a0,a1,nat_in(a2))), 3),
  "prepend": run_lib((a0,a1) => run_loop($prepend(a0,a1)), 2),
  "remove_entry": run_lib((a0,a1) => run_loop($remove_entry(a0,nat_in(a1))), 2),
  "destination": run_lib((a0,a1,a2,a3,a4) => run_loop($destination(nat_in(a0),nat_in(a1),nat_in(a2),nat_in(a3),nat_in(a4))), 5),
  "authority": run_lib((a0,a1) => run_loop($authority(a0,a1)), 2),
  "agrees": run_lib((a0,a1) => run_loop($agrees(a0,a1)), 2),
  "protectable_return": run_lib((a0,a1,a2,a3) => run_loop($protectable_return(a0,a1,a2,a3)), 4),
  "stale_return": run_lib((a0,a1,a2) => run_loop($stale_return(nat_in(a0),a1,a2)), 3),
  "obsolete": run_lib((a0,a1,a2) => run_loop($obsolete(a0,a1,a2)), 3),
  "record_observation": run_lib((a0,a1) => run_loop($record_observation(a0,a1)), 2),
  "complete": run_lib((a0,a1,a2) => run_loop($complete(a0,a1,a2)), 3),
  "buffer": run_lib((a0,a1,a2) => run_loop($buffer(a0,nat_in(a1),a2)), 3),
  "write_value": run_lib((a0) => run_loop($write_value(a0)), 1),
  "receipt": run_lib((a0,a1,a2,a3) => run_loop($receipt(a0,a1,a2,a3)), 4),
  "settle": run_lib((a0,a1,a2) => run_loop($settle(a0,a1,a2)), 3),
  "dispatch": run_lib((a0,a1) => run_loop($dispatch(a0,a1)), 2),
  "step": run_lib((a0,a1) => run_loop($step(a0,a1)), 2),
};
