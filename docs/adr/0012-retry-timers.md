# 0012 At most one pending retry timer per transaction

Status: accepted

Context: timers are not cancellable. If every transition armed a new retry
timer, a transaction that moves through four states would have four timers
re-sending in parallel, multiplying traffic.

Decision: an actor keeps an in-memory flag per transaction saying a retry
timer is pending. A transition sends its new request immediately and arms a
retry timer only if none is pending. When the timer fires it clears the flag,
re-sends the current outstanding request if there is one, and re-arms. Flags
are not persisted: `Recover` clears them and re-arms one timer per
non-terminal transaction.
