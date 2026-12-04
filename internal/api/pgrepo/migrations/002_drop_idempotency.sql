-- The API keeps no idempotency records: the PSP's record is the only
-- idempotency layer (docs/adr/0019-psp-record-is-the-idempotency-layer.md).
DROP TABLE IF EXISTS api_idempotency;
