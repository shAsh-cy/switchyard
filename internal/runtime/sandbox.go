package runtime

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Roles supplies the actor constructors of a deployment.
type Roles struct {
	PSP    core.Factory
	Switch core.Factory
	Bank   core.Factory
}

// StoreFor returns the Storage of one node. The server backs it with
// memstore or PostgreSQL.
type StoreFor func(node core.NodeID) (core.Storage, error)

// SandboxLimits bounds the in-memory state of the sandbox helpers.
type SandboxLimits struct {
	// Trails is the number of payment audit trails kept in memory.
	Trails int
	// Scenarios is the number of pending scenario payments.
	Scenarios int
}

// Sandbox is the deployment the sandbox server runs: a PSP, a switch, and
// Config.Banks banks, with the client endpoint, the scenario interceptor,
// and the audit tracker wired in.
type Sandbox struct {
	*Runtime
	Client    *Client
	Scenarios *Scenarios
	Tracker   *Tracker
}

// NewSandbox builds the deployment. deps.Sink, if set, receives every
// observation before the tracker; deps.Interceptors run after the scenario
// and client interceptors. deps.Client is replaced by the sandbox's Client.
func NewSandbox(cfg Config, deps Deps, roles Roles, stores StoreFor, limits SandboxLimits) (*Sandbox, error) {
	if roles.PSP == nil || roles.Switch == nil || roles.Bank == nil || stores == nil {
		return nil, fmt.Errorf("%w: sandbox needs every role and a store source", ErrConfig)
	}
	sb := &Sandbox{Client: NewClient(), Scenarios: NewScenarios(limits.Scenarios), Tracker: NewTracker(limits.Trails)}
	// The tracker runs last, so a waiter it wakes sees what deps.Sink (the
	// API's read model) recorded for the same event. A Forwarder passes
	// each observation on once it has finished with it.
	switch s := deps.Sink.(type) {
	case nil:
		deps.Sink = sb.Tracker
	case Forwarder:
		s.Forward(sb.Tracker)
	default:
		deps.Sink = Sinks{s, sb.Tracker}
	}
	// Scenarios runs before Client, so a scenario is bound to its TxnID
	// before any waiter learns that TxnID.
	deps.Interceptors = append([]Interceptor{sb.Scenarios, sb.Client}, deps.Interceptors...)
	deps.Client = sb.Client
	specs, err := sandboxSpecs(cfg.Banks, roles, stores)
	if err != nil {
		return nil, err
	}
	rt, err := New(cfg, deps, specs)
	if err != nil {
		return nil, err
	}
	sb.Runtime = rt
	return sb, nil
}

func sandboxSpecs(banks int, roles Roles, stores StoreFor) ([]NodeSpec, error) {
	if banks < 1 || int(core.FirstBank)+banks > core.MaxNodes {
		return nil, fmt.Errorf("%w: %d banks", ErrConfig, banks)
	}
	specs := []NodeSpec{{ID: core.NodePSP, Factory: roles.PSP}, {ID: core.NodeSwitch, Factory: roles.Switch}}
	for i := range banks {
		specs = append(specs, NodeSpec{ID: core.BankNode(i), Factory: roles.Bank})
	}
	for i := range specs {
		s, err := stores(specs[i].ID)
		if err != nil {
			return nil, fmt.Errorf("runtime: storage for %s: %w", specs[i].ID, err)
		}
		specs[i].Store = s
	}
	return specs, nil
}
