package api

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
)

// Page sizes of GET /v1/accounts/{id} (api/openapi.yaml).
const (
	defaultPageSize = 20
	maxPageSize     = 100
	cursorBytes     = 8
)

type entryJSON struct {
	Seq          uint64 `json:"seq"`
	PaymentID    string `json:"payment_id"`
	Step         string `json:"step"`
	Amount       int64  `json:"amount"`
	BalanceAfter int64  `json:"balance_after"`
	At           string `json:"at"`
}

// accountBalanceJSON is an account with its balances: an element of GET
// /v1/accounts, and the start of GET /v1/accounts/{id}.
type accountBalanceJSON struct {
	ID        string `json:"id"`
	Bank      string `json:"bank"`
	Label     string `json:"label"`
	Available int64  `json:"available"`
	Held      int64  `json:"held"`
}

func balanceJSON(a Account, b Balance) accountBalanceJSON {
	return accountBalanceJSON{ID: FormatAccount(a.ID), Bank: bankName(a.ID), Label: a.Label,
		Available: int64(b.Available), Held: int64(b.Held)}
}

type accountJSON struct {
	accountBalanceJSON
	Entries    []entryJSON `json:"entries"`
	NextCursor string      `json:"next_cursor,omitempty"`
}

type accountListJSON struct {
	Accounts []accountBalanceJSON `json:"accounts"`
}

// The cursor is the opaque encoding of the sequence number below which the
// next page starts.
func encodeCursor(seq uint64) string {
	return base64.RawURLEncoding.EncodeToString(binary.BigEndian.AppendUint64(nil, seq))
}

func decodeCursor(s string) (uint64, bool) {
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || len(b) != cursorBytes {
		return 0, false
	}
	seq := binary.BigEndian.Uint64(b)
	return seq, seq > 0
}

func parsePage(r *http.Request) (before uint64, limit int, err error) {
	q := r.URL.Query()
	limit = defaultPageSize
	if v := q.Get("limit"); v != "" {
		n, convErr := strconv.Atoi(v)
		if convErr != nil || n < 1 || n > maxPageSize {
			return 0, 0, problem(http.StatusBadRequest, CodeValidationFailed, "limit must be 1 to 100")
		}
		limit = n
	}
	if v := q.Get("cursor"); v != "" {
		var ok bool
		if before, ok = decodeCursor(v); !ok {
			return 0, 0, problem(http.StatusBadRequest, CodeValidationFailed, "cursor is not valid")
		}
	}
	return before, limit, nil
}

// getAccount handles GET /v1/accounts/{id}.
func (s *Server) getAccount(w http.ResponseWriter, r *http.Request) error {
	c, err := s.authenticate(r)
	if err != nil {
		return err
	}
	id, ok := ParseAccount(r.PathValue("id"))
	if !ok {
		return problem(http.StatusBadRequest, CodeValidationFailed, "account id must be acc_ followed by 16 lowercase hex digits")
	}
	before, limit, err := parsePage(r)
	if err != nil {
		return err
	}
	a, err := s.account(r.Context(), id)
	if errors.Is(err, ErrNotFound) || (err == nil && a.Sandbox != c.sandbox.ID) {
		return problem(http.StatusNotFound, CodeNotFound, "no such account")
	}
	if err != nil {
		return fmt.Errorf("api: account: %w", err)
	}
	s.catchUp(r.Context())
	ctx, cancel := s.storeCtx(r.Context())
	defer cancel()
	bal, entries, err := s.deps.Accounts.Ledger(ctx, id, before, limit+1)
	if err != nil {
		return fmt.Errorf("api: ledger: %w", err)
	}
	out := accountJSON{accountBalanceJSON: balanceJSON(a, bal), Entries: make([]entryJSON, 0, min(len(entries), limit))}
	if len(entries) > limit {
		entries = entries[:limit]
		out.NextCursor = encodeCursor(entries[limit-1].Seq)
	}
	for _, e := range entries {
		out.Entries = append(out.Entries, entryJSON{Seq: e.Seq, PaymentID: FormatPayment(e.Txn), Step: string(e.Step),
			Amount: int64(e.Amount), BalanceAfter: int64(e.BalanceAfter), At: formatTime(e.At)})
	}
	body, err := json.Marshal(out)
	if err != nil {
		return fmt.Errorf("api: encode account: %w", err)
	}
	writeJSON(w, http.StatusOK, body)
	return nil
}

// listAccounts handles GET /v1/accounts: every account of the caller's
// sandbox with its balances, in the order POST /v1/sandboxes listed them,
// read with one repository call.
func (s *Server) listAccounts(w http.ResponseWriter, r *http.Request) error {
	c, err := s.authenticate(r)
	if err != nil {
		return err
	}
	s.catchUp(r.Context())
	ctx, cancel := s.storeCtx(r.Context())
	defer cancel()
	accts, err := s.deps.Accounts.SandboxAccounts(ctx, c.sandbox.ID)
	if err != nil {
		return fmt.Errorf("api: sandbox accounts: %w", err)
	}
	out := accountListJSON{Accounts: make([]accountBalanceJSON, 0, len(accts))}
	for i := range accts {
		s.accounts.put(accts[i].ID, accts[i].Account)
		out.Accounts = append(out.Accounts, balanceJSON(accts[i].Account, accts[i].Balance))
	}
	body, err := json.Marshal(out)
	if err != nil {
		return fmt.Errorf("api: encode accounts: %w", err)
	}
	writeJSON(w, http.StatusOK, body)
	return nil
}
