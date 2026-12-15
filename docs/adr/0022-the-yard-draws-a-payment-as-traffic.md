# 0022 The yard draws a payment as traffic on a signalling panel

Status: accepted; implemented in the web recorder
(`web/src/engine/payment/`, `web/src/engine/yard/`, `web/src/ui/yard/`).
Adds a hero view above the recorder's timeline.

## Context

The recorder shows a payment as a sequence diagram over time (ADR 0020),
a caption per story step, and an inspector. Each view derived its own
picture of the payment from the trace: the narration kept its own map of
message trips, the timeline its own flights, the inspector its own ledger
rows. A new view of the same payment, the yard, would have been a fourth.

The yard is a railway signalling mimic panel: each actor is a station
with a nameplate and signals, each pair of actors is joined by two
sections (requests one way, replies the other), and each message copy on
the network is a car on its section. The theme is visual only: every
label uses the protocol's own message, state and actor names.

## Decision

### One model of a payment

`web/src/engine/payment/` builds, once per run and payment, everything a
view of the payment draws. `PaymentModels.of(txn)` returns the shared
`PaymentModel` (or null), built on first use and kept for the run.

- `PaymentModel` (`model.ts`) holds the payment's `facts` (its Pay:
  amount, payer, payee, banks; `facts.ts`), its `stations` (the client,
  then `TimelineModel.lanesFor`), its `links` (each station joined to the
  one before it on the way from the client), its `cars` (one per flight
  of the timeline model, plus the client's flights found through the
  causal chain), its fired `deadlines`, its `captions` and `steps`
  (`narrate`), and its `frames`.
- A `PaymentFrame` is the picture after one event: cars and where they
  are (running, held, arrived, lost), each station's signals from the
  replayed `TxnView`, down, restarted, committing and tombstone flags, the
  switch's route as indices into `diagramEdges`, armed deadlines,
  partitioned links, the payment ledger (`paymentLedger`), conservation
  and drift (`conservation`), and the violation with the car whose
  delivery led to it.
- Frames are built in one walk of a `ReplayState` from the checkpoint
  before the payment, one per event that changes the picture.
  `frameAt(seq)` is a binary search and allocates nothing; `departed(seq)`
  counts the cars that have left, for a departure board.
- Every event kind has a part of the picture (`EVENT_PARTS` in
  `parts.ts`, typed over `EventKind`), and every part has the yard
  element that shows it (`YARD_ELEMENTS` in `yard/scene.ts`). A kind
  added to the generated constants fails to compile and fails a test
  until both name it.
- Message trips (`SendTrips`, `trips.ts`), payment facts, and reply
  reasons (`messageResult` in `model/describe.ts`) moved out of the
  narration so the model and the narration share them. The recorder's
  caption strip and step list now read `captions` and `steps` from the
  shared model, which tells them in `payment/captions.ts` (ADR 0029).

### Geometry

`layoutYard(spec)` (`yard/geometry.ts`) is a pure function of the
stations and the width. From 880 px it lays out a wide yard 340 px high:
client and PSP across the top, the switch in the middle with the payer
bank to its left and the payee bank to its right, the switch's route
under it, a manifest under each bank. Below 880 px it lays out a tall
yard down one spine, the banks side by side under the switch, its height
computed (compact since ADR 0025: 606 px high at 340 px). Every label has a box sized from a fixed monospace advance
(6 px a character, 12 px a line), each link has up to three car places
and a passing loop where there is room. The widths the recorder lays out
are listed in `yard/sizes.ts`: 892 and 966 px (desktop, wide), 710 and
340 px (tablet and phone, tall), as measured in Chromium.

`YardScene` (`yard/scene.ts`) places every frame of the model in the
geometry once, when the payment or the width changes: car boxes and
labels, signals, notes, manifests, the weighbridge (conservation), the
phase board and the alarm, and a text alternative per frame. `at(seq)`
returns the precomputed frame without allocating.

### Canvas, not SVG

Measured on every frame of the bug story in Chromium (`?bench=yard`,
`web/e2e/yard.spec.ts`), 300 animation frames each, at 1366 x 768:

| Run | Renderer | Mean ms | p95 ms | fps |
| --- | --- | --- | --- | --- |
| 1 | canvas | 1.49 | 1.60 | 57.7 |
| 1 | SVG | 1.46 | 3.60 | 60.0 |
| 2 | canvas | 1.59 | 4.90 | 58.9 |
| 2 | SVG | 1.86 | 6.20 | 59.8 |

106 scene frames, cycled. Playwright 1.65.2 headless Chromium on a
shared WSL2 machine under load (load average 18 to 40), so the samples
are noisy. A canvas frame's time includes rasterising it (a pixel is read
back); an SVG frame's includes style and layout but not paint, which
happens after the timed code, so SVG's numbers flatter it.

Both are well inside a 16.7 ms frame today. The canvas renderer is used:
its 95th percentile is lower in both runs although it pays for its paint
and SVG does not, its cost does not grow with elements in the document
once cars move every animation frame, and the recorder's timeline already
draws with canvas, so both views share one approach to palettes, device
pixels and the frame loop.

The canvas renderer draws the fixed parts (panel, tracks,
loops, nameplates, route labels) once per scene, size and palette into an
offscreen layer, and each frame copies that layer and draws only what
changes from the scene frame's precomputed items, with constant dash
arrays and no allocation. A new way of drawing the yard is a new
`YardRenderer`.

### One frame loop

`YardStage` (`yard/stage.ts`) subscribes to the recorder's
`TracePlaybackController`, the one requestAnimationFrame loop of the
recorder, and draws when the frame's event changes the yard's picture.
It rebuilds the scene when the selected payment or the width changes,
and publishes the frame's text alternative in a store the view reads.
The React view (`ui/yard/Yard.tsx`) only hosts the canvas, passes the
width and the theme's palette, and lists the text alternative for
assistive technology. Motion between frames runs from the same loop
(ADR 0025); under prefers-reduced-motion the yard steps between frames.

### Smaller decisions

- **Caption and transport under the yard.** At 1366 x 768 the yard, the
  caption and the transport fit above the fold; the timeline follows them.
  The timeline keeps the height it had as the first view under the story
  picker, so its canvas keeps the sizes its layout tests draw.
- **Countdowns use the frame's own time.** A deadline's time left is
  computed at the virtual time of the frame's event.
- **The switch's signal is its route.** The switch shows no lamp; its
  current state is outlined on the route in its aspect.
- **A violation stops the yard.** Everything but the violation's link,
  its car, its station, the weighbridge and the alarm is dimmed.
- **Tokens.** The yard has its own palette in `web/src/ui/tokens.css`
  for both themes, and `contrast.test.ts` checks its pairs.

## Tests

- `payment/model.test.ts`: the model of every bundled story agrees with
  the trace, the replayed state, the ledger, conservation and the
  narration, frame by frame.
- `payment/parts.test.ts` and `yard/elements.test.ts`: every `EventKind`
  has a part and a yard element; the text alternative names it.
- `yard/geometry.test.ts`: both layouts at every yard width, with two
  banks and with one.
- `yard/stories.layout.test.ts`: every frame of every bundled story at
  every yard width is legible: no overlap, inside the canvas, every label
  fits, every car drawn and named, every signal named.
- `yard/renderer.test.ts`: the canvas renderer writes every label of
  every frame, caches the fixed layer, and the stage draws from the
  playback controller.

## Alternatives rejected

- **SVG.** Retained elements make hit-testing and text selection free,
  but had the higher 95th percentile (above) without counting paint, and
  put a hundred or more nodes in the document for a picture that changes
  on every event.
- **A view model per renderer.** Each view deriving its own picture of
  the payment repeats the derivations and lets them drift apart (trip
  numbers, reply reasons); with one model they cannot.

## Costs

- The model builds every frame of a payment up front: a few milliseconds
  for the bundled stories, paid once per payment selected.
- Canvas text is not selectable; the text alternative and the step list
  carry the same content.
