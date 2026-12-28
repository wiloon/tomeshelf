package store

import (
	"database/sql/driver"

	"modernc.org/sqlite"

	"github.com/wiloon/tomeshelf/internal/document"
)

func init() {
	// Use the same EPUB document identity in SQL queries and migrations as in
	// reading-order validation. The database schema itself needs no Go function.
	sqlite.MustRegisterDeterministicScalarFunction("excerpt_document_path", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		path, err := document.HrefPath(args[0].(string))
		if err != nil {
			return nil, nil
		}
		return path, nil
	})
}
