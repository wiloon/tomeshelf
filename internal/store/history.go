package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/wiloon/tomeshelf/internal/store/dbq"
)

const defaultLocationHistoryLimit = 100

// ErrBadHistoryRetention reports a limit outside the supported range.
var ErrBadHistoryRetention = errors.New("limit must be an integer from 1 to 1000")

// LocationHistoryEntry records an accepted move and its durable write order.
type LocationHistoryEntry struct {
	Locator    ReadingPosition
	Source     string
	AcceptedAt time.Time
	WriteOrder int64
}

// AppendLocationHistory accepts a move for a book in the shared catalog.
// A stale sequence is ignored. An adjacent equivalent Locator advances only
// the writer tab's sequence.
func (s *Store) AppendLocationHistory(ctx context.Context, username, bookID, tabID string, sequence int64, locator ReadingPosition, source string) error {
	return s.inTx(ctx, func(q *dbq.Queries) error {
		if err := requireAvailableBook(ctx, q, username, bookID); err != nil {
			return err
		}
		advanced, err := q.AdvanceLocationHistorySequence(ctx, dbq.AdvanceLocationHistorySequenceParams{
			Username: username, BookID: bookID, TabID: tabID, Sequence: sequence,
		})
		if err != nil || advanced == 0 {
			return err
		}
		latest, err := readLocationHistory(ctx, q, username, bookID, 1)
		if err != nil {
			return err
		}
		if len(latest) > 0 && sameLocation(latest[0].Locator, locator) {
			return nil
		}
		encoded, err := json.Marshal(locator)
		if err != nil {
			return err
		}
		if err := q.InsertLocationHistory(ctx, dbq.InsertLocationHistoryParams{
			Username: username, BookID: bookID, Locator: string(encoded),
			Source: source, AcceptedAt: s.Now().UnixMilli(),
		}); err != nil {
			return err
		}
		limit, err := readLocationHistoryRetention(ctx, q, username, bookID)
		if err != nil {
			return err
		}
		return pruneLocationHistory(ctx, q, username, bookID, limit)
	})
}

// LocationHistoryRetention returns the effective limit for an available book.
func (s *Store) LocationHistoryRetention(ctx context.Context, username, bookID string) (int64, error) {
	var limit int64
	err := s.inTx(ctx, func(q *dbq.Queries) error {
		if err := requireAvailableBook(ctx, q, username, bookID); err != nil {
			return err
		}
		var err error
		limit, err = readLocationHistoryRetention(ctx, q, username, bookID)
		return err
	})
	return limit, err
}

// SetLocationHistoryRetention saves the limit and prunes a decrease atomically.
func (s *Store) SetLocationHistoryRetention(ctx context.Context, username, bookID string, limit int64) error {
	if limit < 1 || limit > 1000 {
		return ErrBadHistoryRetention
	}
	return s.inTx(ctx, func(q *dbq.Queries) error {
		if err := requireAvailableBook(ctx, q, username, bookID); err != nil {
			return err
		}
		previous, err := readLocationHistoryRetention(ctx, q, username, bookID)
		if err != nil {
			return err
		}
		if err := q.PutLocationHistoryRetention(ctx, dbq.PutLocationHistoryRetentionParams{
			Username: username, BookID: bookID, RetainCount: limit,
		}); err != nil {
			return err
		}
		if limit < previous {
			return pruneLocationHistory(ctx, q, username, bookID, limit)
		}
		return nil
	})
}

func readLocationHistoryRetention(ctx context.Context, q *dbq.Queries, username, bookID string) (int64, error) {
	limit, err := q.GetLocationHistoryRetention(ctx, dbq.GetLocationHistoryRetentionParams{
		Username: username, BookID: bookID,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return defaultLocationHistoryLimit, nil
	}
	return limit, err
}

func pruneLocationHistory(ctx context.Context, q *dbq.Queries, username, bookID string, limit int64) error {
	return q.PruneLocationHistory(ctx, dbq.PruneLocationHistoryParams{
		Username: username, BookID: bookID, RetainCount: limit,
	})
}

// ListLocationHistory returns the user's entries in newest-first write order.
// An available book with no entries has an empty list.
func (s *Store) ListLocationHistory(ctx context.Context, username, bookID string) ([]LocationHistoryEntry, error) {
	var entries []LocationHistoryEntry
	err := s.inTx(ctx, func(q *dbq.Queries) error {
		if err := requireAvailableBook(ctx, q, username, bookID); err != nil {
			return err
		}
		var err error
		entries, err = readLocationHistory(ctx, q, username, bookID, -1)
		return err
	})
	if err != nil {
		return nil, err
	}
	return entries, nil
}

func readLocationHistory(ctx context.Context, q *dbq.Queries, username, bookID string, limit int64) ([]LocationHistoryEntry, error) {
	rows, err := q.ListLocationHistory(ctx, dbq.ListLocationHistoryParams{
		Username: username, BookID: bookID, MaxEntries: limit,
	})
	if err != nil {
		return nil, err
	}
	entries := make([]LocationHistoryEntry, 0, len(rows))
	for _, row := range rows {
		entry := LocationHistoryEntry{
			Source: row.Source, AcceptedAt: time.UnixMilli(row.AcceptedAt).UTC(), WriteOrder: row.WriteOrder,
		}
		if err := json.Unmarshal([]byte(row.Locator), &entry.Locator); err != nil {
			return nil, err
		}
		entries = append(entries, entry)
	}
	return entries, nil
}

// sameLocation mirrors the reader's comparison in web/src/location-state.ts.
func sameLocation(a, b ReadingPosition) bool {
	if a.Href != b.Href {
		return false
	}
	anchor := sameCharacter(anchorCharacter(a), anchorCharacter(b))
	progressionOnly := !nonempty(a.CSSSelector) && !nonempty(b.CSSSelector) &&
		!nonempty(a.TextHighlight) && !nonempty(b.TextHighlight) && a.Progression == b.Progression
	if !anchor && !progressionOnly {
		return false
	}
	if a.Clicked == nil || b.Clicked == nil {
		return a.Clicked == nil && b.Clicked == nil
	}
	return sameCharacter(*a.Clicked, *b.Clicked)
}

func anchorCharacter(p ReadingPosition) ClickedCharacter {
	return ClickedCharacter{
		CSSSelector: p.CSSSelector, CharacterOffset: p.CharacterOffset,
		TextBefore: p.TextBefore, TextHighlight: p.TextHighlight, TextAfter: p.TextAfter,
	}
}

func sameCharacter(a, b ClickedCharacter) bool {
	if nonempty(a.CSSSelector) && nonempty(b.CSSSelector) && a.CharacterOffset != nil && b.CharacterOffset != nil {
		return *a.CSSSelector == *b.CSSSelector && *a.CharacterOffset == *b.CharacterOffset
	}
	return nonempty(a.TextHighlight) && sameOptionalText(a.TextHighlight, b.TextHighlight) &&
		sameOptionalText(a.TextBefore, b.TextBefore) && sameOptionalText(a.TextAfter, b.TextAfter)
}

func nonempty(value *string) bool {
	return value != nil && *value != ""
}

func sameOptionalText(a, b *string) bool {
	return a == b || a != nil && b != nil && *a == *b
}
