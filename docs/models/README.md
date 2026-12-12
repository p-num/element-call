# Call interruption model

Run the bounded recovery contract locally with Spock:

```sh
spock test docs/models/call-interruption.spock --workers 1 --max-distinct 100000 --json --no-cache
```

The valid model checks that an adopted capture belongs to the current choice,
publication and admission period. Blocking capture invalidates work even if
capture becomes allowed again before that work completes. A healthy source can
resume while its sibling is unavailable. Releasing an interruption preserves an
independent membership hold.

The bounds are two media sources, two outstanding tickets, two choice revisions
and two publication incarnations. Three deliberately broken models must fail
their declared invariants. `spock test` treats those failures as expected
outcomes. To inspect a counterexample directly, run:

```sh
spock check docs/models/call-interruption.spock --model stale_completion_mutation --workers 1 --json --no-cache
```

That command must reject the mutation. It permits an old successful acquisition
to enable capture after interruption has blocked it.

This is a separate finite contract model. It does not execute or prove the
TypeScript, patched SDK, Swift bridge or browser implementation. Runtime tests
must exercise those boundaries, including late acquisition disposal and sender
replacement. Receiver media checks and physical interruption tests supply
evidence that this model cannot provide.

## Healthy sender cancellation

```sh
spock test docs/models/healthy-capture-cancel.spock --workers 1 --json --no-cache
```

This separate model keeps the desired choice On while cancelling one healthy
capture reattachment. Cancellation disables its input immediately, and a late
sender acknowledgement cannot release its capture hold. A fresh operation can
still complete. The model retains an independent caller hold and permits an
already-issued sender acknowledgement to bind a disabled input.

The bounds are one source and two operations. Both deliberate mutations must
fail. It does not model browser packets or execute the SDK. The corresponding
public-ESM tests exercise microphone, camera and the queued raw-unmute path.

## Retained peer interruption status

```sh
spock test docs/models/peer-interruption-attributes.spock --workers 1 --max-distinct 100000 --json --no-cache
```

This separate finite contract covers two participant lifetimes, an obsolete hold,
a clear, and cleanup captured before submission. Immutable attribute revisions
retain the highest current state under either application order. The receiver
accepts only its current membership and SFU participant SID. Both the mutable-key
and missing-lifetime mutations must fail. A direct `spock check` of either
mutation must reject it.

The model does not execute the TypeScript or prove server delivery. Runtime tests
use the installed LiveKit APIs with controlled signaling effects, stored initial
snapshots, reconnects and failures. Server acknowledgement is separate from peer
observation. Network failure can delay notice; absent or ineligible status is
unknown. Hold publication does not write Matrix membership or delayed leaves.
