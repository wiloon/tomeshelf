// Package document identifies EPUB reading-order documents.
package document

import (
	"path"

	"github.com/readium/go-toolkit/pkg/util/url"
)

// HrefPath identifies a relative document href by its cleaned path.
func HrefPath(href string) (string, error) {
	relative, err := url.RelativeURLFromString(href)
	if err != nil {
		return "", err
	}
	return CleanPath(relative.Path()), nil
}

func CleanPath(p string) string {
	return path.Clean("/" + p)
}
