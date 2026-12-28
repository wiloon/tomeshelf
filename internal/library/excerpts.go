package library

import (
	"context"

	"github.com/wiloon/tomeshelf/internal/store"
)

func (l *Library) CreateReadingExcerpt(ctx context.Context, username, bookID, key string, content store.ExcerptContent) (store.ReadingExcerpt, error) {
	unlock := l.locks.lock(bookID)
	defer unlock()
	if _, _, err := l.readingOrderDocument(ctx, bookID, content.Href); err != nil {
		return store.ReadingExcerpt{}, err
	}
	return l.store.CreateReadingExcerpt(ctx, username, bookID, key, content)
}

func (l *Library) ListReadingExcerpts(ctx context.Context, username, bookID string) ([]store.ReadingExcerpt, error) {
	return l.store.ListReadingExcerpts(ctx, username, bookID)
}

func (l *Library) DeleteReadingExcerpt(ctx context.Context, username, bookID string, excerptID int64) error {
	return l.store.DeleteReadingExcerpt(ctx, username, bookID, excerptID)
}
