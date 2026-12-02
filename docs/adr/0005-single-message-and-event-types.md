# 0005 One flat Message type and one flat Event type

Status: accepted

Decision: every protocol message is a `core.Message`, a fixed-layout value
type with a 104-byte binary encoding. Every observation is a `core.Event`,
recorded as a fixed 64-byte trace record.

Why: the simulator queues messages by value in a preallocated heap without
allocation, the codec is trivially versioned, the trace supports O(1)
seeking, and the TypeScript decoder is a few dozen lines of `DataView` reads.

Rejected: one Go type per message kind behind an interface. It would box
values on the hot path and require a type switch in every consumer.

Cost: some fields are unused for some kinds, which wastes bytes. Traces of
100,000 events are 6.4 MB, which is acceptable for the UI.
