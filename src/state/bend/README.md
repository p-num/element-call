# Capture mute policy

Each microphone and camera has its own Bend state. `MuteStates.ts` imports the generated `MutePolicy.mjs`, sends each input to `step`, installs the returned state, and delivers its command to the lobby or the SDK. The UI and host notifications observe `view.enabled`. Host request replies use the accepted intent, or the current Bend projection when the request is declined. The proof imports the production `MutePolicy.bend`.

## What a receipt can confirm

`Decision` records the user's accepted intent and its revision. An On also records whether capture is currently admitted. Losing eligibility closes admission, masks the enabled display, and retires the old UI controls. Restoration uses the saved choice. Retaining a setter across an eligibility change cannot grant capture.

`Feedback.reported` is the last enabled state available for display. Its separate `confidence` field records whether the renderer has a matching observation for the current target. An SDK rejection can follow a partial effect. When a current On fails with a known track, Bend sends one protective Off immediately. If that Off also fails, the result remains unknown until another user, track, or eligibility event. The next explicit Off can therefore act on a known track even when the display already says Off.

Each asynchronous command gets a ticket in `Work.pending`. The write records the decision revision, eligibility epoch, handler, track handle, track incarnation, and requested value. The latest issued ticket can change the report and admission only while all its stamps apply. A wrapper change increments the incarnation. Returning to the same wrapper after a replacement still invalidates its old receipt. A successful protective Off can update the host and UI when it owns the current target.

An arriving track receives Off immediately whenever admission is closed. Fresh On waits for all outstanding renderer writes in that participation, including protective writes on earlier wrappers. An obsolete receipt can release the last write or schedule one more correction on the current target. For example, if an old Off succeeds after a newer wrapper refused Off, the renderer asks the current wrapper again. The current wrapper's new receipt determines what the host sees. If the final attempt refuses, the renderer waits for another event.

## Interruption and recovery

Native hold keeps existing choices and leaves eligible controls usable even when the device list is empty. The join plan and pending renderer writes cannot start capture while held. Hold and release retire earlier reporting authority. Outstanding writes stay tracked so late effects can still be corrected against the latest choice.

The `view.intent` projection delivers the current eligible choice to SDK recovery before the renderer issues any effect. When native hold clears before enumeration catches up, the SDK keeps the saved On so it can recover the source. Capture commands still require eligibility. A fresh Off from the host or a forced mute revokes the retained intent even before devices are available. An On still needs eligible devices after hold, and a stale UI action cannot revoke or enable capture. Device availability feedback belongs to the currently attached participation and source. An unavailable source displays Off without losing its accepted On. Recovery of that source updates the display without changing its saved choice.

## Publication and join ordering

`PublishOn` starts without a track. Its receipt can confirm only the first uninterrupted wrapper from that publication, using the actual handle returned by the SDK. If the receipt arrives first, Bend retains the actuator in `Provisional`. Its optional observation carries a current receipt, separately from the ability to address that wrapper. The host waits for a matching notification before consuming the observation. A different notification requires control of the announced target. Advancing the decision revision or losing eligibility invalidates a saved observation.

An obsolete publication can still supply a usable actuator while admission is closed, but only for the current handler with no intervening notification incarnation and no known track. Bend retains that actuator without accepting the old enabled observation and immediately issues a ticketed Off. Its current receipt waits for notification before reporting. The retained handle allows another explicit Off after failed protection and a fresh On after earlier writes drain. Retired handlers and intervening announcements cannot supply it. A stalled notification can leave the display waiting for confirmation.

Both renderer join paths take one `captureJoinPlan` snapshot for microphone and camera. Its per-source `JoinDecision` carries the revision and the actual choice to include that source in the SDK's initial request. The same seed reaches `Attach`. A stable lobby On keeps the SDK's batched request. A pending lobby On transfers to the new handler once. An accepted Off excludes the source even while an earlier acknowledgment still displays On. A changed choice between selection and attachment is reconciled against the issued seed.

Accepted Off during a seeded join with no actuator immediately clears the enabled display and leaves physical confidence unknown. The next idle toggle can request On. This display acknowledgment does not establish that SDK-owned acquisition has stopped. Renderer-issued writes remain in the ledger and retain the existing syncing guard.

## Local verification

Use Bend 2.0.40 and its matching BendTT kernel built with Lean 4.34.0. Set `BEND` and `BENDTT` when using explicit executable paths. From the renderer repository root, run

```sh
node scripts/bend-mute-policy.mjs --generate
node scripts/bend-mute-policy.mjs --verify
```

Verification regenerates the committed module in a temporary directory and compares every byte. It then runs `PROOF.bend --verdict` and checks six compiling mutations of the actual policy. Letting an outstanding write delay a denied arrival breaks `off_preempts_publish`. Ignoring track incarnation breaks `returned_to_same_wrapper_needs_new_incarnation`. Discarding the usable stale publication return breaks `returned_track_gets_off_before_notification`. Allowing held publication breaks `hold_blocks_publish_but_keeps_saved_on`. Dropping intent before enumeration breaks `hold_release_retains_sdk_on_before_enumeration`. Dropping an available host Off breaks `host_off_revokes_sdk_on_during_enumeration_gap`.

`LAWS.bend` checks the production `step` and `view` across these transitions.

- Arbitrary pending work and feedback still produce an immediate Off on a new denied track. The held-publication trace checks this after On and superseding Off inputs to `step`.
- The general stale-receipt law covers any position in the ledger. Its premises use the production lookup and authority calculation. Event sequences also derive the loss of authority through Set, eligibility change, ordinary track replacement, A→B→A, publication replacement, and successive protective writes.
- Both completion orders preserve reporting and admit a fresh On only after both renderer writes drain. Other laws cover current refusal, partial failure, one corrective Off, an explicit retry after continued uncertainty, and restoration of saved intent.
- Join traces cover pending and refused Off, a stable On seed, pending lobby On, and changes after seed selection. Publication traces cover matching and mismatched wrappers in both notification orders.
- Stale controls, retired track notifications, missing or duplicate tickets, and events after End are inert.

The ordering traces use consecutive ticket numbers allocated by the actual transitions. The laws quantify over the stated outcomes, wrapper handles, and state fields.

To exercise the imported policy inside a locally built embedded renderer, reserve the workspace build slot and supply a new output directory.

```sh
pnpm bend:verify-embedded /absolute/path/to/new-embedded-output
```

The check uses the embedded Vite configuration in development mode. A verification-only chunk partition exposes the policy for native ESM execution. The check finds the renderer's import of that chunk and compares its source map with the generated module. It writes `bend-policy-verification.json` with the hashes and controlled traces it ran.

## SDK boundary

The adapter must deliver inputs in order, issue each command on the addressed resource, and return its actual observation or rejection once. It allocates fresh positive handler IDs and stable per-participation wrapper IDs. Zero represents absence. The `2^48 - 1` bound is a proof-to-runtime precondition for arithmetic and every handle supplied to Bend. The adapter does not impose a counter limit, and generated arithmetic checks do not validate every nested host field. The proof covers mathematical naturals and does not establish execution beyond that bound. The compiler, generated JavaScript, declaration, RxJS delivery, and SDK remain execution dependencies.

One synchronous input queue per `MuteStates` instance serves both sources. A host request reserves both field events and its reply position when received, before any of those events drain. Reentrant host, footer and eligibility inputs therefore retain their arrival order. Host events read the current control stamp at their reserved position; UI callbacks retain their rendered stamp. Replies use Bend acknowledgments for supplied fields and current projections for omitted fields. Empty replies also occupy a queue position. A host reply exception is logged without abandoning later inputs. Cleanup is ordered after earlier queued events. Standalone `MuteState` instances get their own queue.

A queued publication receipt retains its actual wrapper until the outcome is materialized. Bend's `actuator` projection then selects the one wrapper the adapter keeps strongly for future control. Older wrapper registry entries are weak; pending effects retain their own addressed wrapper. Changing or retiring the actuator releases that strong reference. These references adapt object lifetime without deciding media authority.

A handler identifies one new RTC participation. Binding a successor retires its predecessor's ledger while preserving monotonic ticket allocation. The current production join paths create a new participation. Reusing an existing participation requires keeping its binding. In `LocalMedia.ts`, `setEnabled` captures a publisher before awaiting, and different track wrappers may address the same media source. Keeping pending writes across wrapper changes accounts for both behaviors.

SDK-owned initial and reconnect publications have no paired per-source completion receipt at this boundary. `Publisher.start()` can request microphone and camera together and retry microphone alone. Bend controls the initial seed and the next observable track. Its drain covers commands issued by this renderer. An unannounced publisher change, capture before a wrapper is available, and a promise that never settles lie outside those guarantees. Unit tests observe command delivery and fake-track acknowledgments. The [peer regression protocol](../../../docs/testing-capture-mute.md) checks decoded synthetic media through real local services in standalone, widget, and component. Physical interruption recovery requires device measurement.
