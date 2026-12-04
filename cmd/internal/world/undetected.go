package world

import "github.com/shAsh-cy/switchyard/internal/core/mutation"

// Undetected reports whether mutation id is documented as not detected by
// the simulator, so that the mutation table and the mutation corpus accept
// that no search finds it. The reason is in docs/MUTATIONS.md.
//
// M01 skips only the bank's inbox replay. The per-transaction state table
// still refuses a second reserve, commit, void, or credit and answers a
// duplicate exactly as the inbox would, so M01 changes no message and no
// posting: it is an equivalent mutation (ADR 0017). I11 checks the property
// the inbox provides. M12 is the bug that bypasses both, and it is
// detected.
func Undetected(id mutation.ID) bool {
	return id == mutation.M01
}
