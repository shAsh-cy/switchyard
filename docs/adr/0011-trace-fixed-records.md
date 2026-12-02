# 0011 Traces use fixed 64-byte records with implicit sequence numbers

Status: accepted

Decision: see `docs/TRACE_FORMAT.md`. Every event is a 64-byte record; the
sequence number is the record index plus one, and the causal parent is
stored as a sequence number.

Why: the UI seeks to any event in O(1), builds a checkpoint index by striding,
and transfers the whole trace to the main thread as one `ArrayBuffer`.
Rejected: variable-length records or a general-purpose format such as
Protocol Buffers, which would need an index for seeking and a runtime
dependency in the browser.
