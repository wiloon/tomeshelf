package library

import (
	"context"

	"github.com/wiloon/tomeshelf/internal/store"
)

func (l *Library) CreateBookmark(ctx context.Context, username, bookID, requestID string, locator store.ReadingPosition) (store.Bookmark, error) {
	total, err := l.TotalProgression(ctx, bookID, locator.Href, locator.Progression)
	if err != nil {
		return store.Bookmark{}, err
	}
	locator.TotalProgression = total
	return l.store.CreateBookmark(ctx, username, bookID, requestID, locator)
}

func (l *Library) ListBookmarks(ctx context.Context, username, bookID string) ([]store.Bookmark, error) {
	return l.store.ListBookmarks(ctx, username, bookID)
}

func (l *Library) DeleteBookmark(ctx context.Context, username, bookID string, id int64) error {
	return l.store.DeleteBookmark(ctx, username, bookID, id)
}
