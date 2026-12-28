package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/wiloon/tomeshelf/internal/store/dbq"
)

var ErrExcerptConflict = errors.New("idempotency key already used")
var ErrUnknownExcerpt = errors.New("reading excerpt not found")

// ExcerptEndpoint locates a UTF-16 offset in a one-based document block.
type ExcerptEndpoint struct {
	Block  int64 `json:"block"`
	Offset int64 `json:"offset"`
}

// ExcerptRange includes its start and excludes its end.
type ExcerptRange struct {
	Start ExcerptEndpoint `json:"start"`
	End   ExcerptEndpoint `json:"end"`
}

type ExcerptContent struct {
	Href  string       `json:"href"`
	Text  string       `json:"text"`
	Range ExcerptRange `json:"range"`
}

type ReadingExcerpt struct {
	ID int64 `json:"id"`
	ExcerptContent
	CreatedAt time.Time `json:"createdAt"`
}

type SaveReadingExcerptResult struct {
	ReadingExcerpt
	Created bool `json:"created"`
}

// CreateReadingExcerpt binds each accepted key to the user's excerpt for the
// document and range. Validation runs only when creating an excerpt and must
// not call back into the store while the transaction is open.
func (s *Store) CreateReadingExcerpt(ctx context.Context, username, bookID, key string, content ExcerptContent, validateDocument func() error) (SaveReadingExcerptResult, error) {
	span, err := json.Marshal(content.Range)
	if err != nil {
		return SaveReadingExcerptResult{}, err
	}
	var result SaveReadingExcerptResult
	err = s.inAvailableBookTx(ctx, username, bookID, func(q *dbq.Queries) error {
		row, created, err := s.saveReadingExcerpt(ctx, q, dbq.InsertReadingExcerptParams{
			Username: username, BookID: bookID, IdempotencyKey: key, Href: content.Href,
			Text: content.Text, TextRange: string(span),
		}, validateDocument)
		if err != nil {
			return err
		}
		result.Created = created
		result.ReadingExcerpt, err = readingExcerpt(row)
		return err
	})
	if err != nil {
		return SaveReadingExcerptResult{}, err
	}
	return result, nil
}

func (s *Store) saveReadingExcerpt(ctx context.Context, q *dbq.Queries, p dbq.InsertReadingExcerptParams, validateDocument func() error) (dbq.ReadingExcerpt, bool, error) {
	replay, err := q.GetReadingExcerptByKey(ctx, dbq.GetReadingExcerptByKeyParams{
		Username: p.Username, IdempotencyKey: p.IdempotencyKey,
	})
	if err == nil {
		if replay.ReadingExcerpt.BookID != p.BookID || replay.RequestHref != p.Href ||
			replay.RequestText != p.Text || replay.RequestRange != p.TextRange {
			return dbq.ReadingExcerpt{}, false, ErrExcerptConflict
		}
		return replay.ReadingExcerpt, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return dbq.ReadingExcerpt{}, false, err
	}

	// The immediate transaction serializes range matching, creation and key binding.
	row, err := q.GetReadingExcerptByRange(ctx, dbq.GetReadingExcerptByRangeParams{
		Username: p.Username, BookID: p.BookID, Href: p.Href, TextRange: p.TextRange,
	})
	if err == nil {
		err = q.InsertReadingExcerptAlias(ctx, dbq.InsertReadingExcerptAliasParams{
			UserID: row.UserID, ExcerptID: row.ID, IdempotencyKey: p.IdempotencyKey,
			Href: p.Href, Text: p.Text, TextRange: p.TextRange,
		})
		return row, false, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return dbq.ReadingExcerpt{}, false, err
	}
	if err := validateDocument(); err != nil {
		return dbq.ReadingExcerpt{}, false, err
	}
	p.CreatedAt = s.Now().UnixMilli()
	row, err = q.InsertReadingExcerpt(ctx, p)
	return row, err == nil, err
}

func (s *Store) ListReadingExcerpts(ctx context.Context, username, bookID string) ([]ReadingExcerpt, error) {
	var excerpts []ReadingExcerpt
	err := s.inAvailableBookTx(ctx, username, bookID, func(q *dbq.Queries) error {
		rows, err := q.ListReadingExcerpts(ctx, dbq.ListReadingExcerptsParams{Username: username, BookID: bookID})
		if err != nil {
			return err
		}
		excerpts = make([]ReadingExcerpt, 0, len(rows))
		for _, row := range rows {
			excerpt, err := readingExcerpt(row)
			if err != nil {
				return err
			}
			excerpts = append(excerpts, excerpt)
		}
		return nil
	})
	return excerpts, err
}

func readingExcerpt(row dbq.ReadingExcerpt) (ReadingExcerpt, error) {
	result := ReadingExcerpt{
		ID: row.ID, ExcerptContent: ExcerptContent{Href: row.Href, Text: row.Text},
		CreatedAt: time.UnixMilli(row.CreatedAt).UTC(),
	}
	err := json.Unmarshal([]byte(row.TextRange), &result.Range)
	return result, err
}

func (s *Store) DeleteReadingExcerpt(ctx context.Context, username, bookID string, excerptID int64) error {
	return s.inAvailableBookTx(ctx, username, bookID, func(q *dbq.Queries) error {
		count, err := q.DeleteReadingExcerpt(ctx, dbq.DeleteReadingExcerptParams{
			Username: username, BookID: bookID, ID: excerptID,
		})
		if err == nil && count == 0 {
			return ErrUnknownExcerpt
		}
		return err
	})
}
