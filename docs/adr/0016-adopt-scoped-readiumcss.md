---
status: accepted
---

# Adopt scoped ReadiumCSS as the typography base

Tomeshelf renders sanitized book text directly in the main document so browser extensions, including ENX, can read it (ADR-0001, ADR-0004, ADR-0006). The [investigation in #14](../investigations/readiumcss.md) demonstrated that adapted ReadiumCSS defaults can style this content in both reading layouts while preserving the tested ENX interactions. ReadiumCSS provides maintained EPUB typography and user settings that Tomeshelf would otherwise have to maintain itself.

Adopt ReadiumCSS incrementally as the preferred implementation of supported reader typography and settings, using scoped styles confined to the content container. Retain Tomeshelf-specific semantic styling and behavior wherever upstream rules cannot preserve existing reading behavior or the DOM contract. Use pinned, locally bundled releases with reproducible adaptation, and verify compatibility before expanding their use. Book text remains in the main DOM without an iframe or shadow DOM. Both instance types preserve their existing book-content boundaries (ADR-0011).

The Navigator continues to drop book-supplied stylesheets and inline styles. If a future decision restores them, they must be filtered and scoped to the content container in a layer below Tomeshelf's styles, with the main-DOM and security guarantees intact. Existing user settings, common HTML elements and Standard Ebooks semantic markup (including poetry, letters and epigraphs) remain supported.

Tomeshelf retains its article-based pagination and reading-position behavior under ADR-0010 and ADR-0005 during the typography migration. Evaluate ReadiumCSS pagination separately once the typography integration is stable. Any later decision to change pagination must preserve the DOM contract, ENX behavior, page navigation and position restoration and supersede the relevant pagination decision if it changes.

This supersedes [ADR-0003](0003-drop-the-books-css-in-v1.md)'s choice of a wholly Tomeshelf-maintained typography base and retains its publisher-CSS isolation policy. The trade-off is ongoing maintenance of the scoped integration in exchange for upstream EPUB styling improvements and broader reusable reading settings. Each increment must be independently releasable and preserve existing user-facing behavior and extension interoperability.
