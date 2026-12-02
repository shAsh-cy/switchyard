package core

// Read-only views used by full-scan auditors (internal/invariant) and by the
// UI inspector. Each visits in ascending key order so that results are
// deterministic. They are declared here, rather than at the consumer, because
// the actor implementations and the auditors are built in parallel against
// this contract.

// BankView exposes a bank's ledger and per-transaction state.
type BankView interface {
	// Balances visits every account of the bank, system accounts included.
	Balances(visit func(a AccountID, balance Paise))
	// Txns visits every transaction the bank has seen.
	Txns(visit func(t TxnID, d DebitState, c CreditState, amount Paise))
}

// SwitchView exposes the switch's per-transaction state.
type SwitchView interface {
	Txns(visit func(t TxnID, s SwitchState))
}

// PSPView exposes the PSP's idempotency records.
type PSPView interface {
	Requests(visit func(k IdemKey, fp Fingerprint, t TxnID, s PSPState))
}
