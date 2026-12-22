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
stations and the width. From 880 px it lays out a wide yard 370 px high:
client and PSP across the top, the switch in the middle with the payer
bank to its left and the payee bank to its right, a manifest under each
bank, the switch's points under the switch across the panel between the
manifests, and the weighbridge under all three. Below 880 px it lays out
a tall yard down one spine, the banks side by side under the switch, the
weighbridge under their manifests and the points at the foot, its height
computed (706 px at 806 px wide, 617 px on a 340 px phone). On a phone
the yard and the start of the step list fit the first screen at
390 x 844, so the tall yard keeps no row for the alarm or the phase: its
alarm is the red frame and a lit alarm lamp in the top corner, the
violation's words being in the page's verdict under the yard, and the
phase is in the text alternative.

Every label has a box sized from the monospace advance (0.6 of the type
size) of the yard's type: from 600 px wide, labels 12 px on 15 px lines
and station names 14 px (`DESK_TYPE`); on a phone, labels 11 px on
12 px lines, names 13 px and the points' state names 11 px
(`PHONE_TYPE`). The canvas draws text with `textRendering` set to
`geometricPrecision`, so glyphs take the advance the boxes are measured
with rather than one rounded to whole pixels (Chromium on Linux rounds
11 px to 7 px a glyph otherwise). A car holds three lines of 19 characters.
Each link has two car places, the most any bundled story has on a link
at once; a car the network holds back waits in its place, outlined, and
says "delayed" or "reordered". The widths the recorder lays out are
listed in `yard/sizes.ts`: 892 and 966 px (desktop, wide), 806 px (a
1280 px screen), 710 and 340 px (tablet and phone, tall), as measured in
Chromium.

What is drawn, and why each shape is there:

- **Track.** Each section is solid mimic-panel track 6 px wide, stopping
  4 px short of the plates at its ends, so its ends show, with an
  arrowhead on its longest free stretch for the way its messages go,
  clear of a bend (where a tall yard's bank link bends down from the
  switch, each section's corner is mitred, so its stretches run parallel
  to the link's and each head lies along its own section). A
  section a car is on is occupied: 8 px wide in the caution colour. Once
  a car has crossed it, it stays lit, 6 px in the lit track's colour, so
  the route the payment has taken shows behind the car.
- **Signals.** A colour-light signal head at each station with a state:
  a hooded backplate in the panel's colour with an edge, a lamp 11 px
  across, a post and its foot; the state's exact name beside it in the
  aspect's colour. The client has none: it holds no protocol state.
- **Points.** The switch's state machine is drawn as points on a plate
  joined to the switch: the main line INITIATED, DEBIT_RESERVED,
  CREDIT_POSTED, COMPLETED; a siding off INITIATED to FAILED; a loop from
  DEBIT_RESERVED through CREDIT_UNCERTAIN back to CREDIT_POSTED; a siding
  under them through REVERSAL_PENDING to REVERSED. Each transition is
  track in track weight, whole from the line it leaves to the line it
  reaches: nothing is cut out of a leg, so every leg, lit or not, reads
  as track, and where two legs meet the corner is filled. No leg passes
  under a signal or a name. The route taken is lit; at a state the route
  can leave more than one way a blade lies on the exit it left by (else
  on the main line) and is thrown when the switch moves; every state has
  a signal head, lit at the current state.
  The plate is titled "switch points: txn state"; on a phone the main
  line's signals stand in state order, INITIATED, DEBIT_RESERVED and
  CREDIT_POSTED over the line and COMPLETED under its end, the line
  running to it; the loop through CREDIT_UNCERTAIN runs level over that
  name before it rises; and the title stands under the sidings.
- **Instrument plates.** The deadlines (with the deadline's signal head,
  or without one where a phone has no room beside it), the manifests
  (under their banks; the payer's lists a voided hold as a posting line,
  styled as the payee's credit), the simulator phase (titled so, on the
  panel's top corner of a wide yard) and the weighbridge (conservation
  and drift in one line, under both manifests, each joined to it by a
  stub) are framed plates beside what they describe.
- **Buffer stop.** A clamp across a bank's end of a link, at track
  weight, labelled on a plate joined to it: on, solid with a lock
  ("clamp on: tombstone"), while the bank holds a tombstone; where the
  bank answered a cancel CANCELLED without one, its place stays empty, a
  dashed outline with an open lock ("no clamp: no tombstone", or "no
  clamp" where the label has room for fewer words). A request that
  arrives through the empty place stays drawn there in the frames after
  it arrives: across it, at the station, on a level link; on a link that
  runs down (a tall yard's bank), where the bar would cross the car's
  last line of words, with its leading edge at the bar's outline.
- **A payment within one bank.** Its one bank is drawn on the right,
  both roles on its plate ("payer and payee bank"). The switch arms the
  reserve and the credit deadline over the same section, so its deadline
  plate writes a line for each ("reserve 1.977 s left", "credit 1.500 s
  left"), shortened as far as the plate needs ("reserve 977.1 ms,
  stale", "reserve stale"; the text alternative keeps the whole note)
  rather than dropping one. Where the role on one line would leave the
  bank's link a single car place (a wide yard) or does not fit the plate
  (a phone), it takes two lines ("payer and" over "payee bank"): a wide
  yard's plate is centred on the track, reaching into the free room over
  it, and a phone's one-bank yard is a line taller. Its manifest lists
  all five roles, so a voided hold's line takes the place of the holds
  account's line, which the void brought back to zero, rather than a
  sixth line that would make the wide yard taller than 380 px.
- **Commit lock.** A station that commits closes the lock at its plate's
  top right corner, and its tag says "committed". At a bank the tag's
  place may hold the clamp's label; then "committed" stands by the lock
  instead, just above the plate and ending at the lock in a wide yard
  (the client's deadline plate stands 2 px under the client's tag to
  leave the payer bank that line), and just above the clamp's label in a
  tall one, where the tag is wide enough for the word (it is at every
  width the recorder lays out, the phone's included), so neither label
  gives way to the other and no yard grows.

`YardScene` (`yard/scene.ts`) places every frame of the model in the
geometry once, when the payment or the width changes: car boxes and
labels, signals, notes, manifests, the weighbridge (conservation), the
phase board and the alarm, and a text alternative per frame. `at(seq)`
returns the precomputed frame without allocating.

No text is written over other text, in any frame of any run. A last
pass over each frame (`settle` in `yard/scene.ts`) takes its lines in
the order in which labels give way and keeps a line only where its
glyphs overlap no line kept before it; the alarm's plate may stand over
what its veil dims. The order, highest first: the alarm; the station
names and the points' state names, which never give way (the geometry
keeps them clear of every other label's place); a car's name; a
signal's state name; a car's other words; a station's tag and the
clamp's label; the weighbridge and the phase plate; a deadline's plate;
a manifest. Within a label a lower line gives way first and takes the
lines under it with it, so a manifest loses its last postings, never a
line from its middle. What a frame leaves out, these lines with the cars
and car words without a place and the deadline lines without room on
their plate, is counted on the train graph's chip, "N labels hidden",
drawn only when there are any in the yard's bottom right corner, at the
free end of the weighbridge's row (on a phone, where the weighbridge's
line leaves too little room, "N hidden", then the line without its lead
word, "balanced, drift +0.00 INR"; then the top left corner where
nothing of the frame stands), and said at the end of the frame's text
alternative.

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

The canvas renderer draws the fixed parts (panel and frame, unlit
track, the points' plate and unlit track, the beam, nameplates) once per
scene, size and palette into an offscreen layer. A second layer holds,
per move, that layer and what the move does not change: the frame's
words and plates, and the sections, signals, station plates and points
it leaves as they were. Each frame copies the second layer and draws
only what moves or fades, from the scene frame's precomputed items, with
constant dash arrays and no allocation (ADR 0025). The renderer is
loaded when the yard's canvas is attached (`ui/yard/palette.ts`), not
with the page's first script; until it has loaded, a stand-in sizes the
canvas as the renderer will, so the yard has its height in the first
frame and nothing under it moves. A new way of drawing the yard is a new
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
- **The switch's signal is on its points.** The switch's nameplate has
  no lamp; the signal of its current state on the points is lit in its
  aspect.
- **A violation stops the yard.** The panel's frame turns red and the
  alarm's lamp lights; everything else dims but the violation's link and
  its cars, the banks with their signals and manifests (the payer's
  voided hold and the payee's credit marked), the open buffer stop and
  the weighbridge. The veil is 30% of the panel's colour in the dark
  theme and 25% in the light one, not half: at those strengths every
  dimmed mark keeps 3:1 against the dimmed panel (`contrast.test.ts`).
  A wide yard's alarm plate stands under the PSP's row, clear of every
  station, and names the invariant, the bank and the event.
- **Rest states.** Before the first event the yard is idle, not blank:
  its track unlit, every signal unlit, the manifests saying "no postings
  yet" and the phase plate "not started". After the last event the
  route the payment took stays lit end to end with the final manifests.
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
  fits, every car drawn and named, every signal named. And no text overlaps
  other text in any frame, checked glyph box by glyph box apart from the
  legibility test, which compares the labels' boxes.
- `yard/scene.test.ts`: a payment within one bank's deadlines, its
  manifest, the last pass's order of giving way, and the chip.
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
