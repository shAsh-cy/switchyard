-- The position of each account in its sandbox's list, so GET /v1/accounts
-- answers in the order POST /v1/sandboxes returned them. Accounts recorded
-- before this migration share position 0 and are listed by ID.
ALTER TABLE api_accounts ADD COLUMN position smallint NOT NULL DEFAULT 0;
