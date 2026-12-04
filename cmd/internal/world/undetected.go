package world

import "github.com/shAsh-cy/switchyard/internal/core/mutation"

// Undetected reports whether mutation id is documented as not detected by
// the simulator, so that the mutation table and the mutation corpus accept
// that no search finds it. The reason is in docs/MUTATIONS.md.
//
// M01 skips only the bank's inbox replay. The per-transaction state table
// still refuses a second reserve, commit, void, or credit and answers a
// duplicate with the result it recorded, so as modelled the inbox is
// redundant with the state table for safety. M12 is the bug that bypasses
// both, and it is detected.
func Undetected(id mutation.ID) bool {
	return id == mutation.M01
}
