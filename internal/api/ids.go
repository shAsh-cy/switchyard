package api

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Identifier prefixes. Every public identifier is a prefix followed by 16
// lowercase hex digits of a 64-bit value.
const (
	prefixAccount = "acc_"
	prefixPayment = "txn_"
	prefixSandbox = "sbx_"
	hexDigits     = 16
)

func formatID(prefix string, v uint64) string { return fmt.Sprintf("%s%016x", prefix, v) }

// parseID parses prefix followed by exactly 16 lowercase hex digits.
func parseID(prefix, s string) (uint64, bool) {
	rest, ok := strings.CutPrefix(s, prefix)
	if !ok || len(rest) != hexDigits {
		return 0, false
	}
	for _, c := range rest {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return 0, false
		}
	}
	v, err := strconv.ParseUint(rest, 16, 64)
	return v, err == nil
}

// FormatAccount returns the public ID of an account.
func FormatAccount(a core.AccountID) string { return formatID(prefixAccount, uint64(a)) }

// FormatPayment returns the public ID of a payment.
func FormatPayment(t core.TxnID) string { return formatID(prefixPayment, uint64(t)) }

// FormatSandbox returns the public ID of a sandbox.
func FormatSandbox(t core.TenantID) string { return formatID(prefixSandbox, uint64(t)) }

// ParseAccount parses a public account ID.
func ParseAccount(s string) (core.AccountID, bool) {
	v, ok := parseID(prefixAccount, s)
	return core.AccountID(v), ok
}

// ParsePayment parses a public payment ID.
func ParsePayment(s string) (core.TxnID, bool) {
	v, ok := parseID(prefixPayment, s)
	return core.TxnID(v), ok
}

// bankName returns the bank of an account as named in the API: bank1,
// bank2, or bank3.
func bankName(a core.AccountID) string { return a.Bank().String() }
