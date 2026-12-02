package pgstore

import (
	"errors"
	"testing"
	"testing/fstest"
)

func TestEmbeddedMigrationsValid(t *testing.T) {
	ms, err := loadMigrations(migrationFiles)
	if err != nil {
		t.Fatal(err)
	}
	if len(ms) == 0 || ms[0].version != 1 {
		t.Fatalf("migrations = %+v", ms)
	}
}

func TestLoadMigrationsRejectsBadSets(t *testing.T) {
	body := &fstest.MapFile{Data: []byte("SELECT 1")}
	cases := map[string]fstest.MapFS{
		"gap":       {"migrations/0001_a.sql": body, "migrations/0003_c.sql": body},
		"no prefix": {"migrations/init.sql": body},
		"not a number": {
			"migrations/0001_a.sql": body, "migrations/two_b.sql": body,
		},
		"starts at 2": {"migrations/0002_b.sql": body},
	}
	for name, fsys := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := loadMigrations(fsys); !errors.Is(err, ErrMigration) {
				t.Fatalf("err = %v, want ErrMigration", err)
			}
		})
	}
}

func TestLoadMigrationsSortsByVersion(t *testing.T) {
	fsys := fstest.MapFS{
		"migrations/0002_b.sql": {Data: []byte("B")},
		"migrations/0001_a.sql": {Data: []byte("A")},
	}
	ms, err := loadMigrations(fsys)
	if err != nil {
		t.Fatal(err)
	}
	if len(ms) != 2 || ms[0].sql != "A" || ms[1].sql != "B" {
		t.Fatalf("migrations = %+v", ms)
	}
}
