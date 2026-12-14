-- The read model is repaired from the actors' storage when an actor
-- recovers (docs/adr/0021-repair-read-model-on-recovery.md).
--
-- A bank posting touches one customer account once per transaction and
-- step, so (account, transaction, step) identifies an entry: a posting
-- replayed from the journal that the projector already applied is skipped.
CREATE UNIQUE INDEX api_entries_posting ON api_entries (account_id, txn_id, step);

-- The journal sequence number of each bank up to which the read model
-- reflects the journal.
CREATE TABLE api_journal_marks (
    bank smallint PRIMARY KEY,
    seq  bigint NOT NULL
);
