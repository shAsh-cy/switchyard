-- Fencing: one row per (namespace, node) holding the generation of the
-- node's current writer. Store.Fence increments it before the actor
-- recovers, and every update locks the row and checks the generation in the
-- same transaction as its writes. A transaction of an earlier generation
-- that is still running on the server, for example one whose client gave
-- up on a lost connection, therefore either commits before the increment
-- (which waits for its lock) or fails after it.
CREATE TABLE storage_node (
    namespace  bigint   NOT NULL,
    node       smallint NOT NULL CHECK (node BETWEEN 0 AND 255),
    generation bigint   NOT NULL CHECK (generation >= 1),
    PRIMARY KEY (namespace, node)
);

-- storage_check_generation takes a share lock on the node's row if it still
-- holds generation gen, and raises SQLSTATE SYF01 otherwise. FOR SHARE
-- conflicts with the UPDATE of Store.Fence, so the increment waits for every
-- transaction that passed this check.
CREATE FUNCTION storage_check_generation(ns bigint, n smallint, gen bigint) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM storage_node
    WHERE namespace = ns AND node = n AND generation = gen
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'storage node %/% is fenced: generation % is not current', ns, n, gen
            USING ERRCODE = 'SYF01';
    END IF;
END;
$$;
