// Package mutation defines the injectable bugs used to measure how well the
// simulator finds bugs (docs/MUTATIONS.md).
//
// In normal builds Set is an empty struct whose Has method returns the
// constant false, so every hook compiles away. With the build tag "mutation"
// Set is a bitset chosen per run. There is no global state: a Set value is
// injected into each actor through core.Env.
package mutation

import (
	"errors"
	"strconv"
	"strings"
)

// ID names one injected bug.
type ID uint8

// The mutations. See docs/MUTATIONS.md for each bug and its catcher.
const (
	M01 ID = 1  // bank skips inbox dedup
	M02 ID = 2  // switch commits state and outbox separately
	M03 ID = 3  // bank voids an unseen transaction without a tombstone
	M04 ID = 4  // switch accepts a late RESERVED in REVERSAL_PENDING
	M05 ID = 5  // bank cancels an unseen credit without a tombstone
	M06 ID = 6  // bank emits its result before the commit is durable
	M07 ID = 7  // PSP ignores the request fingerprint
	M08 ID = 8  // switch derives a fresh msg_id on every retry
	M09 ID = 9  // recovery accepts a torn WAL record
	M10 ID = 10 // switch does not re-arm timers after a restart
	M11 ID = 11 // switch records a reversed payment as FAILED
	M12 ID = 12 // bank decides a repeated DebitReserve or Credit as new
	M13 ID = 13 // simulator WAL store lets a write made before recovery land
	M14 ID = 14 // bank ignores the payment's tenant
	M15 ID = 15 // bank answers OPENED to a conflicting OpenAccount
	M16 ID = 16 // switch notifies the PSP before the commit that decides the outcome is durable
	M17 ID = 17 // group commit sends messages before the group is durable
	M18 ID = 18 // actors prune settled records after a tenth of the retention window
	M19 ID = 19 // switch reports COMPLETED from CREDIT_UNCERTAIN, before the outcome is decided
	// Count is the number of mutations.
	Count = 19
)

// ErrDisabled reports a request to enable mutations in a binary built
// without the mutation build tag.
var ErrDisabled = errors.New("mutation: mutations are not compiled into this binary")

// ErrUnknown reports a mutation name that is not M01 to M19.
var ErrUnknown = errors.New("mutation: unknown mutation")

// Name returns "M01", "M02", and so on.
func (id ID) Name() string {
	const width = 2
	s := strconv.Itoa(int(id))
	return "M" + strings.Repeat("0", width-len(s)) + s
}

// ParseID parses a mutation name such as "M01" (case-insensitive).
func ParseID(s string) (ID, error) {
	if len(s) != 3 || (s[0] != 'M' && s[0] != 'm') {
		return 0, ErrUnknown
	}
	n, err := strconv.Atoi(s[1:])
	if err != nil || n < 1 || n > Count {
		return 0, ErrUnknown
	}
	return ID(n), nil
}

// All returns every mutation ID in order.
func All() []ID {
	ids := make([]ID, Count)
	for i := range ids {
		ids[i] = ID(i + 1)
	}
	return ids
}
