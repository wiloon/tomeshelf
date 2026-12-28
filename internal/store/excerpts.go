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

// CreateReadingExcerpt saves the excerpt after validating its document, or
// returns the original for an identical retry. Validation runs only for a new
// excerpt and must not call back into the store while the transaction is open.
func (s *Store) CreateReadingExcerpt(ctx context.Context, username, bookID, key string, content ExcerptContent, validateDocument func() error) (ReadingExcerpt, error) {
	span, err := json.Marshal(content.Range)
	if err != nil {
		return ReadingExcerpt{}, err
	}
	var excerpt ReadingExcerpt
	err = s.inTx(ctx, func(q *dbq.Queries) error {
		if err := requireAvailableBook(ctx, q, username, bookID); err != nil {
			return err
		}
		row, err := q.InsertReadingExcerpt(ctx, dbq.InsertReadingExcerptParams{
			Username: username, BookID: bookID, IdempotencyKey: key, Href: content.Href,
			Text: content.Text, TextRange: string(span), CreatedAt: s.Now().UnixMilli(),
		})
		if errors.Is(err, sql.ErrNoRows) {
			row, err = q.GetReadingExcerptByKey(ctx, dbq.GetReadingExcerptByKeyParams{
				Username: username, IdempotencyKey: key,
			})
			if err == nil && (row.BookID != bookID || row.Href != content.Href ||
				row.Text != content.Text || row.TextRange != string(span)) {
				return ErrExcerptConflict
			}
		} else if err == nil {
			err = validateDocument()
		}
		if err != nil {
			return err
		}
		excerpt, err = readingExcerpt(row)
		return err
	})
	return excerpt, err
}

func (s *Store) ListReadingExcerpts(ctx context.Context, username, bookID string) ([]ReadingExcerpt, error) {
	var excerpts []ReadingExcerpt
	err := s.inTx(ctx, func(q *dbq.Queries) error {
		if err := requireAvailableBook(ctx, q, username, bookID); err != nil {
			return err
		}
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
	return s.inTx(ctx, func(q *dbq.Queries) error {
		if err := requireAvailableBook(ctx, q, username, bookID); err != nil {
			return err
		}
		count, err := q.DeleteReadingExcerpt(ctx, dbq.DeleteReadingExcerptParams{
			Username: username, BookID: bookID, ID: excerptID,
		})
		if err == nil && count == 0 {
			return ErrUnknownExcerpt
		}
		return err
	})
}
