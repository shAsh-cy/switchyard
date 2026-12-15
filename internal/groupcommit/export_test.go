package groupcommit

// Steps returns the number of steps started since the last Commit or Abort.
func (g *Group[O, A]) Steps() int { return g.step + 1 }
