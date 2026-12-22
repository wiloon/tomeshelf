package server_test

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const defaultSettings = `{"fontSize":18,"lineHeight":1.6,"width":38,"theme":"light","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`

func (e env) putSettings(t *testing.T, c *http.Cookie, body string) *http.Response {
	t.Helper()
	req := jsonRequest(http.MethodPut, "/api/settings", body)
	if c != nil {
		req.AddCookie(c)
	}
	return e.do(t, req)
}

// requireSettings checks that GET /api/settings answers want for the cookie's
// user.
func requireSettings(t *testing.T, e env, c *http.Cookie, want string, optedIn ...bool) {
	t.Helper()
	path := "/api/settings"
	if len(optedIn) > 0 && optedIn[0] {
		path += "?themePreference=1"
	}
	res := e.get(t, path, c)
	requireStatus(t, res, http.StatusOK)
	var got, expected map[string]any
	if err := json.Unmarshal([]byte(body(t, res)), &got); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(want), &expected); err != nil {
		t.Fatal(err)
	}
	gotJSON, _ := json.Marshal(got)
	wantJSON, _ := json.Marshal(expected)
	if string(gotJSON) != string(wantJSON) {
		t.Errorf("GET /api/settings = %s, want %s", gotJSON, wantJSON)
	}
}

func TestSettingsNeedASession(t *testing.T) {
	e := newEnv(t, buildFS())
	e.setup(t)
	forged := &http.Cookie{Name: "tomeshelf_session", Value: "forged"}
	for _, c := range []*http.Cookie{nil, forged} {
		req := httptest.NewRequest(http.MethodGet, "/api/settings", nil)
		if c != nil {
			req.AddCookie(c)
		}
		requireJSONError(t, e.do(t, req), http.StatusUnauthorized)
		requireJSONError(t, e.putSettings(t, c, defaultSettings), http.StatusUnauthorized)
	}
	if n := e.count(t, "reading_settings"); n != 0 {
		t.Errorf("reading_settings has %d rows after refused saves, want 0", n)
	}
}

func TestANewUserGetsTheDefaultSettings(t *testing.T) {
	e := newEnv(t, buildFS())
	requireSettings(t, e, e.setup(t), defaultSettings)
}

func TestSavedSettingsAreReadBackAndReplaced(t *testing.T) {
	e := newEnv(t, buildFS())
	c := e.setup(t)
	for _, s := range []string{
		`{"fontSize":24,"lineHeight":1.9,"width":30,"theme":"dark","layout":"scroll","wheelTurnsPages":false,"font":"literata","repeatedLines":0,"spread":"single"}`,
		`{"fontSize":14,"lineHeight":1.2,"width":48,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"charter","repeatedLines":3,"spread":"two"}`,
		`{"fontSize":28,"lineHeight":2,"width":28,"theme":"light","layout":"scroll","wheelTurnsPages":true,"font":"source-serif-4","repeatedLines":2,"spread":"auto"}`,
	} {
		requireStatus(t, e.putSettings(t, c, s), http.StatusNoContent)
		requireSettings(t, e, c, s)
	}
	requireStatus(t, e.putSettings(t, c, strings.Replace(defaultSettings, `,"spread":"auto"`, "", 1)), http.StatusNoContent)
	requireSettings(t, e, c, defaultSettings)
	if n := e.count(t, "reading_settings"); n != 1 {
		t.Errorf("reading_settings has %d rows for one user, want 1", n)
	}
}

// A row stored before layout existed (empty layout) is read as pages.
func TestARowWithoutALayoutAnswersPages(t *testing.T) {
	e := newEnv(t, buildFS())
	c := e.setup(t)
	db, err := sql.Open("sqlite", e.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var userID int64
	if err := db.QueryRow(`SELECT id FROM users WHERE username = ?`, adminName).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO reading_settings (user_id, font_size, line_height, width, theme, layout, font)
		 VALUES (?, 20, 1.8, 40, 'sepia', '', 'default')`,
		userID,
	); err != nil {
		t.Fatal(err)
	}
	requireSettings(t, e, c, `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`)
}

// A row stored before font existed (empty font) is read as default.
func TestARowWithoutAFontAnswersDefault(t *testing.T) {
	e := newEnv(t, buildFS())
	c := e.setup(t)
	db, err := sql.Open("sqlite", e.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var userID int64
	if err := db.QueryRow(`SELECT id FROM users WHERE username = ?`, adminName).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO reading_settings (user_id, font_size, line_height, width, theme, layout, font)
		 VALUES (?, 20, 1.8, 40, 'sepia', 'scroll', '')`,
		userID,
	); err != nil {
		t.Fatal(err)
	}
	requireSettings(t, e, c, `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"scroll","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`)
}

// A row saved without the repeated-lines column gets the migration default
// of 1 (ADR-0010).
func TestARowWithoutRepeatedLinesAnswersOne(t *testing.T) {
	e := newEnv(t, buildFS())
	c := e.setup(t)
	db, err := sql.Open("sqlite", e.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var userID int64
	if err := db.QueryRow(`SELECT id FROM users WHERE username = ?`, adminName).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO reading_settings (user_id, font_size, line_height, width, theme, layout, font, wheel_turns_pages)
		 VALUES (?, 20, 1.8, 40, 'sepia', 'pages', 'default', FALSE)`,
		userID,
	); err != nil {
		t.Fatal(err)
	}
	requireSettings(t, e, c, `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":false,"font":"default","repeatedLines":1,"spread":"auto"}`)
}

// A row saved without the wheel column gets the migration default of on.
func TestARowWithoutWheelTurnsPagesAnswersOn(t *testing.T) {
	e := newEnv(t, buildFS())
	c := e.setup(t)
	db, err := sql.Open("sqlite", e.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var userID int64
	if err := db.QueryRow(`SELECT id FROM users WHERE username = ?`, adminName).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO reading_settings (user_id, font_size, line_height, width, theme, layout, font)
		 VALUES (?, 20, 1.8, 40, 'sepia', 'scroll', 'default')`,
		userID,
	); err != nil {
		t.Fatal(err)
	}
	requireSettings(t, e, c, `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"scroll","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`)
}

func TestInvalidSettingsAreRefusedAndStoreNothing(t *testing.T) {
	e := newEnv(t, buildFS())
	c := e.setup(t)
	saved := `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"scroll","wheelTurnsPages":true,"font":"literata","repeatedLines":1,"spread":"auto"}`
	requireStatus(t, e.putSettings(t, c, saved), http.StatusNoContent)

	for name, body := range map[string]string{
		"invalid spread":            strings.Replace(saved, `"spread":"auto"`, `"spread":"wide"`, 1),
		"null spread":               strings.Replace(saved, `"spread":"auto"`, `"spread":null`, 1),
		"not JSON":                  `font size 20`,
		"trailing bracket":          saved + `]`,
		"trailing brace":            saved + `}`,
		"not an object":             `[20, 1.8, 40, "sepia"]`,
		"missing wheel setting":     `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","font":"default","repeatedLines":1,"spread":"auto"}`,
		"non-boolean wheel setting": `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","font":"default","wheelTurnsPages":"false","repeatedLines":1,"spread":"auto"}`,
		"null wheel setting":        `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","font":"default","wheelTurnsPages":null,"repeatedLines":1,"spread":"auto"}`,
		"missing font size":         `{"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"missing line height":       `{"fontSize":20,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"missing width":             `{"fontSize":20,"lineHeight":1.8,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"missing theme":             `{"fontSize":20,"lineHeight":1.8,"width":40,"layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"missing layout":            `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"missing font":              `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"repeatedLines":1,"spread":"auto"}`,
		"null font size":            `{"fontSize":null,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"font size too small":       `{"fontSize":13,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"font size too large":       `{"fontSize":29,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"font size off step":        `{"fontSize":18.5,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"font size as text":         `{"fontSize":"18","lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"line height too small":     `{"fontSize":20,"lineHeight":1.1,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"line height too large":     `{"fontSize":20,"lineHeight":2.1,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"line height off step":      `{"fontSize":20,"lineHeight":1.65,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"width too small":           `{"fontSize":20,"lineHeight":1.8,"width":26,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"width too large":           `{"fontSize":20,"lineHeight":1.8,"width":50,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"width off step":            `{"fontSize":20,"lineHeight":1.8,"width":39,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"unknown theme":             `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"blue","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"theme in capitals":         `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"Dark","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"unknown layout":            `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"columns","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"layout in capitals":        `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"Pages","wheelTurnsPages":true,"font":"default","repeatedLines":1,"spread":"auto"}`,
		"unknown font":              `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"comic-sans","repeatedLines":1,"spread":"auto"}`,
		"font in capitals":          `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"Default","repeatedLines":1,"spread":"auto"}`,
		"missing repeated lines":    `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default"}`,
		"repeated lines below 0":    `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":-1}`,
		"repeated lines above 3":    `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":4}`,
		"repeated lines fraction":   `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":1.5}`,
		"repeated lines as text":    `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":"1"}`,
		"null repeated lines":       `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","repeatedLines":null}`,
		"unknown field":             `{"fontSize":20,"lineHeight":1.8,"width":40,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"default","serif":true}`,
	} {
		t.Run(name, func(t *testing.T) {
			requireJSONError(t, e.putSettings(t, c, body), http.StatusBadRequest)
			requireSettings(t, e, c, saved)
		})
	}
}

func TestOneUsersSettingsNeverShowForAnother(t *testing.T) {
	e := newEnv(t, buildFS())
	admin := e.setup(t)
	requireStatus(t, e.accountRequest(t, http.MethodPost, credentials("other", "pw"), admin), http.StatusCreated)
	other := sessionCookie(t, signIn(t, e, "other", "pw"))
	adminSettings := `{"fontSize":26,"lineHeight":1.4,"width":32,"theme":"dark","layout":"scroll","wheelTurnsPages":false,"font":"charter","repeatedLines":1,"spread":"auto"}`
	requireStatus(t, e.putSettings(t, admin, adminSettings), http.StatusNoContent)
	requireSettings(t, e, other, defaultSettings)

	otherSettings := `{"fontSize":15,"lineHeight":2,"width":46,"theme":"sepia","layout":"pages","wheelTurnsPages":true,"font":"literata","repeatedLines":1,"spread":"auto"}`
	requireStatus(t, e.putSettings(t, other, otherSettings), http.StatusNoContent)
	requireSettings(t, e, admin, adminSettings)
	requireSettings(t, e, other, otherSettings)
	logout := httptest.NewRequest(http.MethodDelete, "/api/session", nil)
	logout.AddCookie(other)
	requireStatus(t, e.do(t, logout), http.StatusNoContent)
	requireJSONError(t, e.get(t, "/api/settings", other), http.StatusUnauthorized)
	requireSettings(t, e, admin, adminSettings)

}

func withPreference(settings, preference string) string {
	return strings.TrimSuffix(settings, "}") + `,"themePreference":` + preference + "}"
}

func TestThemePreferenceRoundTrip(t *testing.T) {
	e := newEnv(t, buildFS())
	admin := e.setup(t)
	requireStatus(t, e.accountRequest(t, http.MethodPost, credentials("other", "pw"), admin), http.StatusCreated)
	other := sessionCookie(t, signIn(t, e, "other", "pw"))
	requireSettings(t, e, admin, withPreference(defaultSettings, `"explicit"`), true)
	saved := `{"fontSize":26,"lineHeight":1.4,"width":32,"theme":"dark","layout":"scroll","wheelTurnsPages":false,"font":"charter","repeatedLines":3,"spread":"two"}`
	for _, preference := range []string{`"system"`, `"system"`, `"explicit"`, `"system"`, ""} {
		input, expected := saved, preference
		if preference == "" {
			expected = `"explicit"`
		} else {
			input = withPreference(saved, preference)
		}
		requireStatus(t, e.putSettings(t, admin, input), http.StatusNoContent)
		requireSettings(t, e, admin, withPreference(saved, expected), true)
		requireSettings(t, e, admin, saved)
		requireSettings(t, e, other, withPreference(defaultSettings, `"explicit"`), true)
	}
}

func TestInvalidThemePreferencesLeaveSettingsIntact(t *testing.T) {
	e := newEnv(t, buildFS())
	c := e.setup(t)
	saved := withPreference(defaultSettings, `"system"`)
	requireStatus(t, e.putSettings(t, c, saved), http.StatusNoContent)
	for _, value := range []string{`null`, `""`, `"System"`, `"dark"`, `1`, `true`, `{}`, `[]`} {
		t.Run(value, func(t *testing.T) {
			changed := strings.Replace(defaultSettings, `"theme":"light"`, `"theme":"dark"`, 1)
			requireJSONError(t, e.putSettings(t, c, withPreference(changed, value)), http.StatusBadRequest)
			requireSettings(t, e, c, saved, true)
		})
	}
	for _, theme := range []string{`"system"`, `"blue"`, `null`} {
		bad := strings.Replace(saved, `"theme":"light"`, `"theme":`+theme, 1)
		requireJSONError(t, e.putSettings(t, c, bad), http.StatusBadRequest)
		requireSettings(t, e, c, saved, true)
	}
}
