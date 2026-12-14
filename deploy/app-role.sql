-- Privileges of the application role switchyard_app, which the server uses
-- through SWITCHYARD_DATABASE_URL when SWITCHYARD_MIGRATE_DATABASE_URL
-- connects as the schema owner. See docs/DEPLOY.md, "Database roles".
--
-- Run as the schema owner after the server has applied its migrations
-- once, and again after an upgrade whose migrations add tables or
-- sequences. Create the role first, with a password of your own:
--
--   CREATE ROLE switchyard_app LOGIN PASSWORD '...';
--
-- The role owns nothing, so it cannot drop the journal's append-only
-- trigger, and it has no UPDATE or DELETE on storage_journal.
-- cmd/switchyard-server/roles_pg_test.go runs the server with exactly these
-- privileges.

GRANT USAGE ON SCHEMA public TO switchyard_app;

-- Actor storage (internal/pgstore). UPDATE on storage_node is needed for
-- the fencing generation and its FOR SHARE check.
GRANT SELECT, INSERT, UPDATE, DELETE ON storage_kv TO switchyard_app;
GRANT SELECT, INSERT ON storage_journal TO switchyard_app;
GRANT SELECT, INSERT, UPDATE ON storage_node TO switchyard_app;

-- API read model and repositories (internal/api/pgrepo).
GRANT SELECT, INSERT, UPDATE, DELETE ON
    api_sandboxes, api_keys, api_accounts, api_balances, api_entries,
    api_payments, api_transitions, api_outcomes, api_journal_marks
    TO switchyard_app;
GRANT USAGE, SELECT ON SEQUENCE api_transitions_id_seq, api_runtime_epoch TO switchyard_app;
