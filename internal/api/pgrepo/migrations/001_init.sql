-- API read model and sandbox records. Identifiers that are uint64 in Go are
-- stored as bigint with the same 64 bits (two's complement).

CREATE TABLE api_sandboxes (
    id         bigint PRIMARY KEY,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    origin     text NOT NULL
);
CREATE INDEX api_sandboxes_origin ON api_sandboxes (origin, expires_at);
CREATE INDEX api_sandboxes_expiry ON api_sandboxes (expires_at);

CREATE TABLE api_keys (
    id         text PRIMARY KEY,
    sandbox_id bigint NOT NULL REFERENCES api_sandboxes (id) ON DELETE CASCADE,
    mac        bytea NOT NULL
);
CREATE INDEX api_keys_sandbox ON api_keys (sandbox_id);

CREATE TABLE api_accounts (
    id         bigint PRIMARY KEY,
    sandbox_id bigint NOT NULL REFERENCES api_sandboxes (id) ON DELETE CASCADE,
    label      text NOT NULL,
    opening    bigint NOT NULL
);
CREATE INDEX api_accounts_sandbox ON api_accounts (sandbox_id);

-- Balances and entries are keyed by account only, without a foreign key:
-- the projector may record a posting before the account row exists.
CREATE TABLE api_balances (
    account_id bigint PRIMARY KEY,
    available  bigint NOT NULL,
    held       bigint NOT NULL,
    last_seq   bigint NOT NULL
);

CREATE TABLE api_entries (
    account_id    bigint NOT NULL,
    seq           bigint NOT NULL,
    txn_id        bigint NOT NULL,
    step          text NOT NULL,
    amount        bigint NOT NULL,
    balance_after bigint NOT NULL,
    at            timestamptz NOT NULL,
    PRIMARY KEY (account_id, seq)
);

CREATE TABLE api_payments (
    id         bigint PRIMARY KEY,
    sandbox_id bigint NOT NULL REFERENCES api_sandboxes (id) ON DELETE CASCADE,
    payer      bigint NOT NULL,
    payee      bigint NOT NULL,
    amount     bigint NOT NULL,
    scenario   smallint NOT NULL,
    created_at timestamptz NOT NULL
);
CREATE INDEX api_payments_sandbox ON api_payments (sandbox_id);

CREATE TABLE api_transitions (
    id     bigserial PRIMARY KEY,
    txn_id bigint NOT NULL,
    state  smallint NOT NULL,
    at     timestamptz NOT NULL,
    cause  text NOT NULL
);
CREATE INDEX api_transitions_txn ON api_transitions (txn_id, id);

CREATE TABLE api_outcomes (
    txn_id bigint PRIMARY KEY,
    status smallint NOT NULL
);

CREATE TABLE api_idempotency (
    key_id          text NOT NULL REFERENCES api_keys (id) ON DELETE CASCADE,
    key             text NOT NULL,
    hash            bigint NOT NULL UNIQUE,
    fingerprint     bytea NOT NULL,
    locked_until    timestamptz NOT NULL,
    response_status integer,
    response_body   bytea,
    PRIMARY KEY (key_id, key)
);

-- Epochs for transaction IDs (runtime.EpochSource). A sequence never
-- returns a value twice, even across crashes.
CREATE SEQUENCE api_runtime_epoch MINVALUE 1 MAXVALUE 16777215 NO CYCLE;
