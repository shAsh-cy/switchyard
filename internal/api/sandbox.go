package api

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// accountNumberBits is the width of an account number inside an AccountID.
const accountNumberBits = 56

type accountSummaryJSON struct {
	ID        string `json:"id"`
	Bank      string `json:"bank"`
	Label     string `json:"label"`
	Available int64  `json:"available"`
}

type sandboxCreatedJSON struct {
	SandboxID string               `json:"sandbox_id"`
	APIKey    string               `json:"api_key"`
	ExpiresAt string               `json:"expires_at"`
	Accounts  []accountSummaryJSON `json:"accounts"`
}

// createSandbox handles POST /v1/sandboxes.
func (s *Server) createSandbox(w http.ResponseWriter, r *http.Request) error {
	ip := s.clientAddr(r)
	if ok, after := s.create.allow(ip); !ok {
		return retryLater(http.StatusTooManyRequests, CodeRateLimited, "too many sandboxes created from this address", after)
	}
	now := s.deps.Now()
	sb := Sandbox{CreatedAt: now, ExpiresAt: now.Add(s.cfg.SandboxTTL), Origin: s.secrets.origin(ip)}
	if err := s.checkOriginCap(r.Context(), sb.Origin, now); err != nil {
		return err
	}
	id, err := s.randomUint64()
	if err != nil {
		return err
	}
	sb.ID = core.TenantID(max(id, 1))
	token, key, err := s.secrets.newKey(s.deps.Random, sb.ID)
	if err != nil {
		return err
	}
	accts, err := s.newAccounts(sb.ID)
	if err != nil {
		return err
	}
	// Record the sandbox and its accounts before any bank opens one, so
	// that every account a bank opens belongs to a recorded sandbox: it
	// counts against the address's cap and expires with it, and the expiry
	// cleanup removes it from the read model. If an opening fails below,
	// the record stays until it expires; its key was never returned, so
	// nobody can use it.
	ctx, cancel := s.storeCtx(r.Context())
	err = s.deps.Sandboxes.CreateSandbox(ctx, sb, key, accts)
	cancel()
	if err != nil {
		return fmt.Errorf("api: create sandbox: %w", err)
	}
	// From here the work no longer depends on the client: a client that
	// goes away does not cut the openings short (each is still bounded by
	// SubmitTimeout and StoreTimeout).
	detached := context.WithoutCancel(r.Context())
	if err := s.openAccounts(detached, accts); err != nil {
		return err
	}
	// Every opening posting was observed before its bank's reply was
	// sent; wait until the read model has applied them.
	if err := s.syncReadModel(detached); err != nil {
		return err
	}
	// The API key is returned exactly once, by design (ADR 0010).
	body, err := json.Marshal(sandboxCreated(sb, token, accts)) //nolint:gosec // G117: see above
	if err != nil {
		return fmt.Errorf("api: encode sandbox: %w", err)
	}
	writeJSON(w, http.StatusCreated, body)
	return nil
}

func sandboxCreated(sb Sandbox, token string, accts []Account) sandboxCreatedJSON {
	out := sandboxCreatedJSON{SandboxID: FormatSandbox(sb.ID), APIKey: token, ExpiresAt: formatTime(sb.ExpiresAt),
		Accounts: make([]accountSummaryJSON, 0, len(accts))}
	for _, a := range accts {
		out.Accounts = append(out.Accounts, accountSummaryJSON{ID: FormatAccount(a.ID), Bank: bankName(a.ID),
			Label: a.Label, Available: int64(a.Opening)})
	}
	return out
}

func (s *Server) checkOriginCap(ctx context.Context, origin string, now time.Time) error {
	ctx, cancel := s.storeCtx(ctx)
	defer cancel()
	n, err := s.deps.Sandboxes.CountActiveSandboxes(ctx, origin, now)
	if err != nil {
		return fmt.Errorf("api: count sandboxes: %w", err)
	}
	if n >= s.cfg.SandboxesPerOrigin {
		return problem(http.StatusTooManyRequests, CodeSandboxLimit,
			fmt.Sprintf("at most %d live sandboxes per address", s.cfg.SandboxesPerOrigin))
	}
	return nil
}

func (s *Server) randomUint64() (uint64, error) {
	var b [8]byte
	if _, err := io.ReadFull(s.deps.Random, b[:]); err != nil {
		return 0, fmt.Errorf("api: random: %w", err)
	}
	return binary.BigEndian.Uint64(b[:]), nil
}

// newAccounts draws a random customer account number for each seed
// account. Numbers are 56 bits wide, so collisions are negligible; the
// repository rejects one if it happens.
func (s *Server) newAccounts(tenant core.TenantID) ([]Account, error) {
	accts := make([]Account, 0, len(s.cfg.Seed))
	for _, seed := range s.cfg.Seed {
		n, err := s.randomUint64()
		if err != nil {
			return nil, err
		}
		n &= 1<<accountNumberBits - 1
		n = max(n, core.FirstCustomerAccount)
		accts = append(accts, Account{ID: core.NewAccountID(core.BankNode(seed.Bank), n), Sandbox: tenant,
			Label: seed.Label, Opening: seed.Opening})
	}
	return accts, nil
}

// openAccounts sends OpenAccount for every account and waits for every
// bank's reply. The request ID is the account ID, so a retry is the same
// request and the bank posts the opening balance once.
func (s *Server) openAccounts(ctx context.Context, accts []Account) error {
	ctx, cancel := context.WithTimeout(ctx, s.cfg.SubmitTimeout)
	defer cancel()
	waits := make([]<-chan core.Message, len(accts))
	for i, a := range accts {
		ch, stop := s.deps.Correlator.WatchReply(core.MsgID(a.ID))
		defer stop()
		waits[i] = ch
		m := core.Message{ID: core.MsgID(a.ID), Kind: core.MsgOpenAccount, To: a.ID.Bank(), Payer: a.ID,
			Amount: a.Opening, Tenant: a.Sandbox}
		if err := s.admit(&m); err != nil {
			return err
		}
	}
	for _, ch := range waits {
		select {
		case reply := <-ch:
			if reply.Result != core.ResultOpened {
				return fmt.Errorf("api: open account: bank answered %s", reply.Result)
			}
		case <-ctx.Done():
			return retryLater(http.StatusServiceUnavailable, CodeUnavailable, "the banks did not answer in time", time.Second)
		}
	}
	return nil
}

// admit submits a client request and maps overload to 429.
func (s *Server) admit(m *core.Message) error {
	err := s.deps.Protocol.Admit(m)
	if errors.Is(err, runtime.ErrOverloaded) {
		return retryLater(http.StatusTooManyRequests, CodeOverloaded, "the payment network is busy", time.Second)
	}
	if err != nil {
		return fmt.Errorf("api: admit %s: %w", m.Kind, err)
	}
	return nil
}

// formatTime formats t to the microsecond, the precision the PostgreSQL
// repository stores, so that a time the API answers with from memory reads
// the same when it is later read back from the database.
func formatTime(t time.Time) string {
	return t.UTC().Truncate(time.Microsecond).Format(time.RFC3339Nano)
}
