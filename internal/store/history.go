package store

import (
	"context"
	"encoding/json"
	"time"

	"github.com/wiloon/tomeshelf/internal/store/dbq"
)

// LocationHistoryEntry records an accepted move and its durable write order.
type LocationHistoryEntry struct {
	Locator    ReadingPosition
	Source     string
	AcceptedAt time.Time
	WriteOrder int64
}

// AppendLocationHistory records a move for a book in the shared catalog.
func (s *Store) AppendLocationHistory(ctx context.Context, username, bookID, tabID string, sequence int64, locator ReadingPosition, source string) error {
	return s.inTx(ctx, func(q *dbq.Queries) error {
		if err := requireAvailableBook(ctx, q, username, bookID); err != nil {
			return err
		}
		encoded, err := json.Marshal(locator)
		if err != nil {
			return err
		}
		return q.InsertLocationHistory(ctx, dbq.InsertLocationHistoryParams{
			Username: username, BookID: bookID, Locator: string(encoded),
			Source: source, AcceptedAt: s.Now().UnixMilli(),
		})
	})
}

// ListLocationHistory returns the user's entries in newest-first write order.
// An available book with no entries has an empty list.
func (s *Store) ListLocationHistory(ctx context.Context, username, bookID string) ([]LocationHistoryEntry, error) {
	entries := []LocationHistoryEntry{}
	err := s.inTx(ctx, func(q *dbq.Queries) error {
		if err := requireAvailableBook(ctx, q, username, bookID); err != nil {
			return err
		}
		rows, err := q.ListLocationHistory(ctx, dbq.ListLocationHistoryParams{
			Username: username, BookID: bookID, MaxEntries: -1,
		})
		if err != nil {
			return err
		}
		for _, row := range rows {
			entry := LocationHistoryEntry{
				Source: row.Source, AcceptedAt: time.UnixMilli(row.AcceptedAt).UTC(), WriteOrder: row.WriteOrder,
			}
			if err := json.Unmarshal([]byte(row.Locator), &entry.Locator); err != nil {
				return err
			}
			entries = append(entries, entry)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return entries, nil
}
