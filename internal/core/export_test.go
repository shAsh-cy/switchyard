package core

// Enabled reports whether the actor prunes at all.
func (r *Retention[K]) Enabled() bool { return r.window > 0 }
