//go:build pg

package main

import (
	"bytes"
	"context"
	"errors"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// appRolePassword is the test role's password on the throwaway database.
const appRolePassword = "switchyard-app-test"

// TestServerAsApplicationRole migrates as the owner, grants the privileges
// of deploy/app-role.sql to a role that owns nothing, and runs the server
// and the audit as that role. The role must not be able to change or
// unprotect the journal.
func TestServerAsApplicationRole(t *testing.T) {
	ctx := context.Background()
	owner := os.Getenv("SWITCHYARD_TEST_DATABASE_URL")
	if owner == "" {
		t.Fatal("SWITCHYARD_TEST_DATABASE_URL is not set; run under scripts/with-postgres.sh")
	}
	role := roleURL(t, owner)
	cfg := config{DatabaseURL: role, MigrateURL: owner, Pepper: bytes.Repeat([]byte{1}, 32), LinkKey: bytes.Repeat([]byte{2}, 32)}
	if err := migrateSchema(ctx, cfg); err != nil {
		t.Fatal(err)
	}
	grants, err := os.ReadFile("../../deploy/app-role.sql")
	if err != nil {
		t.Fatal(err)
	}
	execAs(t, owner, `DO $$ BEGIN
		IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'switchyard_app') THEN
			CREATE ROLE switchyard_app LOGIN PASSWORD '`+appRolePassword+`';
		END IF;
	END $$;`+string(grants))

	withApp(t, cfg, func(a *app) { payOnce(t, a) })
	var out bytes.Buffer
	getenv := func(k string) string { return map[string]string{envDatabaseURL: role}[k] }
	if err := audit(ctx, getenv, &out); err != nil || strings.Count(out.String(), ": ok") != sandboxBanks {
		t.Fatalf("audit as the application role = %v, %q", err, out.String())
	}
	for _, sql := range []string{
		`UPDATE storage_journal SET record = record`,
		`DELETE FROM storage_journal`,
		`ALTER TABLE storage_journal DISABLE TRIGGER storage_journal_no_update_delete`,
		`DROP TABLE api_sandboxes`,
	} {
		var pgErr *pgconn.PgError
		if err := tryAs(role, sql); !errors.As(err, &pgErr) || pgErr.Code != "42501" {
			t.Errorf("%q as the application role = %v, want insufficient_privilege", sql, err)
		}
	}
}

// roleURL is owner with the application role's credentials.
func roleURL(t *testing.T, owner string) string {
	t.Helper()
	u, err := url.Parse(owner)
	if err != nil {
		t.Fatal(err)
	}
	u.User = url.UserPassword("switchyard_app", appRolePassword)
	return u.String()
}

func execAs(t *testing.T, connURL, sql string) {
	t.Helper()
	if err := tryAs(connURL, sql); err != nil {
		t.Fatal(err)
	}
}

// tryAs runs sql, which may hold several statements, on a new connection.
func tryAs(connURL, sql string) error {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, connURL)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close(ctx) }()
	_, err = conn.PgConn().Exec(ctx, sql).ReadAll()
	return err
}
