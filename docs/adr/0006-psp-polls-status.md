# 0006 The PSP learns outcomes by polling, not by push

Status: superseded by 0016. The PSP still polls, and polling remains the
liveness mechanism, but the switch now also notifies the PSP of a terminal
status as a best-effort hint.

Decision: the switch answers `Pay` and `Status` with the current status and
never sends unsolicited messages to the PSP. After its `Pay` is acknowledged
the PSP polls `Status` with exponential backoff and jitter.

Why: a push would need its own outbox entry and acknowledgement at the
switch, adding a second outstanding request per transaction and another
state to fence. Polling keeps one outstanding request per transaction and
makes the PSP's view a pure function of replies it received, which is what I5
needs.

Cost: extra messages, and up to one poll interval of extra latency. The
sandbox API hides this by waiting on the PSP in-process.
