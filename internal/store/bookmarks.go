package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/wiloon/tomeshelf/internal/store/dbq"
)

var ErrBookmarkConflict = errors.New("requestId already used for a different Locator")

type Bookmark struct {
	ID      int64
	Locator ReadingPosition
}

func (s *Store) CreateBookmark(ctx context.Context, username, bookID, requestID string, locator ReadingPosition) (Bookmark, error) {
	// A typed Locator has a stable JSON representation. Canonicalize signed
	// zero so numerically equal progressions also serialize identically.
	locator.Progression += 0
	locator.TotalProgression += 0
	encoded, err := json.Marshal(locator)
	if err != nil {
		return Bookmark{}, err
	}
	result := Bookmark{Locator: locator}
	err = s.inAvailableBookTx(ctx, username, bookID, func(q *dbq.Queries) error {
		id, err := q.InsertBookmark(ctx, dbq.InsertBookmarkParams{
			Username: username, BookID: bookID, RequestID: requestID, Locator: string(encoded),
		})
		if errors.Is(err, sql.ErrNoRows) {
			return ErrBookmarkConflict
		}
		result.ID = id
		return err
	})
	return result, err
}

func (s *Store) ListBookmarks(ctx context.Context, username, bookID string) ([]Bookmark, error) {
	var bookmarks []Bookmark
	err := s.inAvailableBookTx(ctx, username, bookID, func(q *dbq.Queries) error {
		rows, err := q.ListBookmarks(ctx, dbq.ListBookmarksParams{Username: username, BookID: bookID})
		if err != nil {
			return err
		}
		bookmarks = make([]Bookmark, 0, len(rows))
		for _, row := range rows {
			b := Bookmark{ID: row.ID}
			if err := json.Unmarshal([]byte(row.Locator), &b.Locator); err != nil {
				return err
			}
			bookmarks = append(bookmarks, b)
		}
		return nil
	})
	return bookmarks, err
}

func (s *Store) DeleteBookmark(ctx context.Context, username, bookID string, id int64) error {
	return s.inAvailableBookTx(ctx, username, bookID, func(q *dbq.Queries) error {
		return q.DeleteBookmark(ctx, dbq.DeleteBookmarkParams{Username: username, BookID: bookID, ID: id})
	})
}
