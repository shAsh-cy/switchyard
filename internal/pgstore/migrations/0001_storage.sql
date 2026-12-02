-- Storage for core.Storage: one key-value table and one append-only journal,
-- both partitioned by (namespace, node) so that independent deployments can
-- share a database.

-- id holds the uint64 key ID with its top bit flipped, so that the signed
-- bigint order equals the unsigned order core.Key uses. The primary key is
-- the Load order.
CREATE TABLE storage_kv (
    namespace bigint   NOT NULL,
    node      smallint NOT NULL CHECK (node BETWEEN 0 AND 255),
    space     smallint NOT NULL CHECK (space BETWEEN 0 AND 255),
    id        bigint   NOT NULL,
    value     bytea    NOT NULL,
    PRIMARY KEY (namespace, node, space, id)
);

-- seq counts from 1 per (namespace, node) with no gaps. The primary key is
-- the Journal order and serves the max(seq) lookup of each append.
CREATE TABLE storage_journal (
    namespace bigint   NOT NULL,
    node      smallint NOT NULL CHECK (node BETWEEN 0 AND 255),
    seq       bigint   NOT NULL CHECK (seq >= 1),
    record    bytea    NOT NULL,
    PRIMARY KEY (namespace, node, seq)
);

CREATE FUNCTION storage_journal_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'storage_journal is append-only: % rejected', TG_OP
        USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER storage_journal_no_update_delete
    BEFORE UPDATE OR DELETE ON storage_journal
    FOR EACH ROW EXECUTE FUNCTION storage_journal_reject_change();

CREATE TRIGGER storage_journal_no_truncate
    BEFORE TRUNCATE ON storage_journal
    FOR EACH STATEMENT EXECUTE FUNCTION storage_journal_reject_change();

REVOKE UPDATE, DELETE, TRUNCATE ON storage_journal FROM PUBLIC;
