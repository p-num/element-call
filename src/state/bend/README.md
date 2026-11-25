# Capture mute policy

Each microphone and camera binding runs its own `MutePolicy.step`. The renderer imports the JavaScript generated from `MutePolicy.bend`. The local proof imports the same Bend file.

A user's accepted choice, the last confirmed enabled state, and permission for an arriving track to stay enabled are distinct. A fresh eligible On opens permission. A refused On keeps the choice, closes permission, and reports the SDK's observation. A rejected operation keeps the previous confirmation. Eligibility loss immediately suppresses the visible enabled state and revokes the old control generation. Restoration reapplies the saved choice.

Bend selects the command and issues its ticket. The adapter invokes the SDK and returns `Settled` for every command, including a protective mute. A synchronous track notification can occur inside publication. An Off then issues a mute against that track immediately, even though the publication promise is still unresolved. A known track also receives an urgent mute if Off supersedes a pending enable. When the user subsequently requests On, the source waits for every conflicting write, including mutes issued through older track wrappers. A publication returned after an intervening write requires reconciliation. A current uninterrupted publication uses the returned track's observed state.

A fresh handler identifies a new RTC participation. Its ledger starts empty and ticket numbers continue increasing across bindings. A settled lobby default seeds the initial joining publications. An outstanding lobby choice can transfer to the newly attached handler.

## Verify locally

The app consumes the committed module during its normal build. For policy changes, use Bend 2.0.40. To verify the laws, install its matching BendTT kernel built with Lean 4.34.0, or install the matching Lean toolchain supported by Bend. Set `BEND` and `BENDTT` when using explicit executable paths. From the renderer repository root run

```sh
node scripts/bend-mute-policy.mjs --generate
node scripts/bend-mute-policy.mjs --verify
```

The verification command checks the compiler version, regenerates the module into a temporary directory and compares all bytes. It then runs `PROOF.bend --verdict`. Finally, it changes the actual arrival rule in a temporary copy to allow an outstanding ordinary request to override Off. That mutant must typecheck, and the unchanged proof must fail at `off_preempts_publish`.

The generated `.mjs` is excluded from formatting and linting so the regeneration check can compare the compiler output exactly. The exclusion covers this one compiler output. The Bend source, proof, declaration, and TypeScript adapter remain authored code.

To check the built embedded module, reserve the local build slot and supply a new output directory.

```sh
pnpm bend:verify-embedded /absolute/path/to/new-embedded-output
```

This command uses the embedded Vite configuration in development mode. A verification-only chunk partition keeps the generated policy importable with native ESM. The renderer consumes that same chunk. The check compares its source-map content with the generated source, then executes both completion orders for both media sources from the built chunk. It writes `bend-policy-verification.json` into the output directory. This check uses controlled policy events and does not run the SDK or transmit media.

## What the laws check

| Laws in `LAWS.bend`                                                                                   | Checked against the production transition                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off_preempts_publish`, `known_track_preempts_enable`, `off_mutes_any_arrival`                        | An accepted Off preempts a held enable on an arriving or already known track. An Off choice issues a mute on any current arrival regardless of eligibility, confirmation or pending work.                                                                                                                              |
| `stale_keeps_reporting`, `unknown_stale_repairs_off`                                                  | Removing an obsolete write from anywhere in the ledger preserves the entire choice and visible enabled state for every outcome. A final uncertain obsolete write issues a compensating Off on a bound track.                                                                                                           |
| `preserve_intent_when_forced`, `forced_policy_mutes_arrival`, `stale_control_is_inert`                | A forced loss and restoration retain the accepted choice. Ineligible arrivals receive Off. A setter with a different control generation leaves state and effects intact.                                                                                                                                               |
| `refusal_denies_arrival`, `refused_protection_stays_off`, `off_refusal_reports_on_but_denies_arrival` | A refused On mutes the next observed track. A successful protective mute after refusal completes without retrying On. A refused Off can honestly report On while admission stays closed.                                                                                                                               |
| `publish_first`, `mute_first`, `fresh_on_after_drain`                                                 | The overlap trace starts with a held publish, accepts Off, observes a track, and accepts On. For every outcome of each old write and each ordering, the first settlement waits and the second issues the final On. A fresh eligible On from a drained Off reaches confirmed On on a successful current acknowledgment. |
| `missing_ticket_is_inert`, `retired_track_is_inert`, `ended_is_inert`                                 | Unrecognized tickets (including duplicate and retired completions), track observations with another handler's ID, and all events received after End produce no effect.                                                                                                                                                 |

The laws quantify over their declared inputs. The two ordering laws use concrete consecutive ticket numbers and arbitrary track IDs and outcomes. The stale-completion law uses a witness from the production ledger lookup, allowing other pending writes before or after that ticket.

## Runtime boundary

BendTT verifies pure decisions over mathematical naturals. The JavaScript compiler, generated runtime, handwritten declaration, adapter, RxJS delivery and SDK effects belong to the execution boundary. The adapter must assign fresh positive resource IDs, execute each command on the indicated binding, preserve callback order and feed the actual observation or failure back once. Zero denotes an absent handle. The generated runtime supports checked natural successors through `2^48 - 1`. Both sides must keep IDs inside that range.

The production binding starts in `src/room/InCallView.tsx`, where the scope creates a new RTC slot, joins it, and passes that participation to `createCallViewModel$`. Its handler ID identifies that participation. The policy assumes retired participations address independent SDK resources. A caller that reuses one participation must retain its binding. In `LocalMedia.ts`, a prior wrapper can still write through the current publisher for its source. Replacing a wrapper therefore retains all outstanding writes for that source. Ending a scope retires its decisions. An SDK operation already started can still complete afterwards.

A renderer mute command begins when a track becomes observable. The SDK can reject that command, take time to apply it, or leave its promise pending. An unresolved older write can keep a fresh On waiting indefinitely. Fake-track checks establish local invocation and acknowledgment ordering. Measuring capture before observation or media received by a remote participant requires an instrumented device or a separate receiver.
