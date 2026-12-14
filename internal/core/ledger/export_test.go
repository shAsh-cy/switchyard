package ledger

// Seq returns the sequence number of the last journal record.
func (l *Ledger) Seq() uint64 { return l.seq }
