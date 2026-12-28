package library

import (
	"context"
	"errors"

	"github.com/wiloon/tomeshelf/internal/store"
)

// ErrBadHistorySource means the source does not describe a supported move.
var ErrBadHistorySource = errors.New("source must be page-turn, scroll, click, jump-departure or jump-arrival")

// AppendLocationHistory validates the move and records its Locator.
func (l *Library) AppendLocationHistory(ctx context.Context, username, bookID, tabID string, sequence int64, locator store.ReadingPosition, source string) error {
	switch source {
	case "page-turn", "scroll", "click", "jump-departure", "jump-arrival":
	default:
		return ErrBadHistorySource
	}
	total, err := l.TotalProgression(ctx, bookID, locator.Href, locator.Progression)
	if err != nil {
		return err
	}
	locator.TotalProgression = total
	return l.store.AppendLocationHistory(ctx, username, bookID, tabID, sequence, locator, source)
}

// ListLocationHistory returns the user's newest moves for an available book.
func (l *Library) ListLocationHistory(ctx context.Context, username, bookID string) ([]store.LocationHistoryEntry, error) {
	return l.store.ListLocationHistory(ctx, username, bookID)
}

// LocationHistoryRetention returns the user's effective limit for an available book.
func (l *Library) LocationHistoryRetention(ctx context.Context, username, bookID string) (int64, error) {
	return l.store.LocationHistoryRetention(ctx, username, bookID)
}

// SetLocationHistoryRetention updates the user's limit for an available book.
func (l *Library) SetLocationHistoryRetention(ctx context.Context, username, bookID string, limit int64) error {
	return l.store.SetLocationHistoryRetention(ctx, username, bookID, limit)
}
