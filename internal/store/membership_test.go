package store_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/wiloon/tomeshelf/internal/store"
)

func TestMembershipRequiresAvailableBookAndPreservesCatalog(t *testing.T) {
	ctx := context.Background()
	st, _ := openStore(t)
	if _, err := st.CreateAdmin(ctx, "ada", "hash"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateMember(ctx, "bob", "hash"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.AddBook(ctx, "ada", store.Book{ID: shaShared, Title: "Shared"}); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(context.Context, string, string) error{st.AddMembership, st.RemoveMembership} {
		for _, request := range []struct{ user, id string }{{"missing", shaShared}, {"ada", shaOwn}} {
			if err := change(ctx, request.user, request.id); !errors.Is(err, store.ErrUnknownBook) {
				t.Fatalf("membership for %v = %v, want unknown book", request, err)
			}
		}
	}
	for range 2 {
		if err := st.RemoveMembership(ctx, "ada", shaShared); err != nil {
			t.Fatal(err)
		}
	}
	st.Now = func() time.Time { return time.Unix(100, 0) }
	if err := st.AddMembership(ctx, "bob", shaShared); err != nil {
		t.Fatal(err)
	}
	st.Now = func() time.Time { return time.Unix(200, 0) }
	if err := st.AddMembership(ctx, "bob", shaShared); err != nil {
		t.Fatal(err)
	}
	book, err := st.Book(ctx, "bob", shaShared)
	if err != nil || book.ImportedAt != 100 || book.Title != "Shared" {
		t.Fatalf("membership = %+v, %v", book, err)
	}
	if _, err := st.Book(ctx, "ada", shaShared); !errors.Is(err, store.ErrUnknownBook) {
		t.Fatalf("removed membership = %v", err)
	}
}
