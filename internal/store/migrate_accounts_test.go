package store_test

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"io/fs"
	"testing"
	"testing/fstest"
	"time"

	"github.com/pressly/goose/v3"

	"github.com/wiloon/tomeshelf/internal/store"
	"github.com/wiloon/tomeshelf/internal/store/dbq"
)

func TestAccountRoleMigration(t *testing.T) {
	testAccountMigration(t, 11, "00012")
}

func TestAccountEnabledPreservesData(t *testing.T) {
	testAccountMigration(t, 12, "00013")
}

func testAccountMigration(t *testing.T, version int64, firstNew string) {
	t.Helper()
	ctx := context.Background()
	for _, populated := range []bool{true, false} {
		name := "empty"
		if populated {
			name = "populated"
		}
		t.Run(name, func(t *testing.T) {
			path, db := openAtVersion(t, version)
			token := sha256.Sum256([]byte("legacy-session"))
			if populated {
				mustExec(t, db, "INSERT INTO users (id,username,password_hash) VALUES (4,'ada','hash-a'),(9,'bob','hash-b')")
				mustExec(t, db, "INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,4,?)", token[:], time.Now().Add(time.Hour).Unix())
				mustExec(t, db, "INSERT INTO reading_settings (user_id,font_size,line_height,width,theme) VALUES (4,26,1.4,32,'dark')")
				mustExec(t, db, "INSERT INTO books (user_id,id,title,authors,imported_at) VALUES (4,?,'Book','[]',1000)", shaOwn)
				mustExec(t, db, "INSERT INTO reading_positions (user_id,book_id,href,progression,total_progression) VALUES (4,?,'a.xhtml',0.5,0.25)", shaOwn)
			}
			st, err := store.Open(ctx, path)
			if err != nil {
				t.Fatal(err)
			}
			if err := st.Close(); err != nil {
				t.Fatal(err)
			}
			legacyMigrationStartup(t, db, firstNew)
			if !populated {
				// The generated legacy query supplies no role.
				id, err := dbq.New(db).InsertFirstUser(ctx, dbq.InsertFirstUserParams{Username: "ada", PasswordHash: "hash-a"})
				if err != nil || id != 1 {
					t.Fatalf("legacy setup: %d, %v", id, err)
				}
			}
			st, err = store.Open(ctx, path)
			if err != nil {
				t.Fatal(err)
			}
			defer st.Close()
			accounts, err := st.ListAccounts(ctx)
			wantID := int64(1)
			wantCount := 1
			if populated {
				wantID = 4
				wantCount = 2
			}
			if err != nil || len(accounts) != wantCount || accounts[0] != (store.Account{ID: wantID, Username: "ada", Role: "administrator", Enabled: true}) {
				t.Fatalf("accounts = %v, %v", accounts, err)
			}
			id, hash, err := st.PasswordHash(ctx, "ada")
			if err != nil || id != wantID || hash != "hash-a" {
				t.Fatalf("legacy credentials: %d %q %v", id, hash, err)
			}
			if populated {
				if accounts[1] != (store.Account{ID: 9, Username: "bob", Role: "member", Enabled: true}) {
					t.Fatalf("second account: %v", accounts[1])
				}
				if id, hash, err := st.PasswordHash(ctx, "bob"); err != nil || id != 9 || hash != "hash-b" {
					t.Fatalf("second credentials: %d %q %v", id, hash, err)
				}
				if user, err := st.SessionUser(ctx, "legacy-session"); err != nil || user != "ada" {
					t.Fatalf("legacy session: %q %v", user, err)
				}
				if settings, found, err := st.ReadingSettings(ctx, "ada"); err != nil || !found || settings.FontSize != 26 {
					t.Fatalf("legacy settings: %v %v %v", settings, found, err)
				}
				if books, err := st.Books(ctx, "ada"); err != nil || len(books) != 1 || books[0].ID != shaOwn {
					t.Fatalf("legacy books: %v %v", books, err)
				}
				if pos, err := st.ReadingPosition(ctx, "ada", shaOwn); err != nil || pos.Href != "a.xhtml" {
					t.Fatalf("legacy position: %v %v", pos, err)
				}
			}
		})
	}
}

func legacyMigrationStartup(t *testing.T, db *sql.DB, firstNew string) {
	t.Helper()
	ctx := context.Background()
	legacy := fstest.MapFS{}
	entries, err := fs.ReadDir(store.Migrations(), ".")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if entry.Name() >= firstNew {
			continue
		}
		data, err := fs.ReadFile(store.Migrations(), entry.Name())
		if err != nil {
			t.Fatal(err)
		}
		legacy[entry.Name()] = &fstest.MapFile{Data: data}
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, db, legacy)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("legacy migration startup: %v", err)
	}
}

func TestEnabledMigration(t *testing.T) {
	ctx := context.Background()
	path, db := openAtVersion(t, 12)
	st, err := store.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	legacyMigrationStartup(t, db, "00013")
	id, err := dbq.New(db).InsertFirstUser(ctx, dbq.InsertFirstUserParams{Username: "ada", PasswordHash: "hash"})
	if err != nil {
		t.Fatal(err)
	}
	member, err := st.CreateMember(ctx, "bob", "hash")
	if err != nil {
		t.Fatal(err)
	}
	const insert = "INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?, ?, ?)"
	token := sha256.Sum256([]byte("legacy"))
	mustExec(t, db, insert, token[:], id, time.Now().Add(time.Hour).Unix())
	if user, err := st.SessionUser(ctx, "legacy"); user != "ada" || err != nil {
		t.Fatalf("legacy session: %q %v", user, err)
	}
	if err := st.SetAccountEnabled(ctx, member.ID, false); err != nil {
		t.Fatal(err)
	}
	token = sha256.Sum256([]byte("disabled"))
	if _, err := db.Exec(insert, token[:], member.ID, time.Now().Add(time.Hour).Unix()); err == nil {
		t.Fatal("legacy insert accepted disabled account")
	}
}

func TestConcurrentAdministratorDisables(t *testing.T) {
	ctx := context.Background()
	path, db := openAtVersion(t, 12)
	mustExec(t, db, "INSERT INTO users (id,username,password_hash,role) VALUES (1,'ada','hash','administrator'),(2,'bob','hash','administrator')")
	st, err := store.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	results := make(chan error, 2)
	for _, id := range []int64{1, 2} {
		go func() { results <- st.SetAccountEnabled(ctx, id, false) }()
	}
	var succeeded, rejected int
	for i := 0; i < 2; i++ {
		err := <-results
		switch {
		case err == nil:
			succeeded++
		case errors.Is(err, store.ErrLastAdministrator):
			rejected++
		default:
			t.Fatal(err)
		}
	}
	if succeeded != 1 || rejected != 1 {
		t.Fatalf("disables: %d succeeded, %d rejected", succeeded, rejected)
	}
	accounts, err := st.ListAccounts(ctx)
	if err != nil || len(accounts) != 2 || accounts[0].Enabled == accounts[1].Enabled {
		t.Fatalf("accounts = %v, %v", accounts, err)
	}
}
