package server_test

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

const accountsPath = "/api/admin/accounts"

func (e env) accountRequest(t *testing.T, method, payload string, cookie *http.Cookie) *http.Response {
	t.Helper()
	return e.accountRequestAt(t, method, accountsPath, payload, cookie)
}

func (e env) accountRequestAt(t *testing.T, method, path, payload string, cookie *http.Cookie) *http.Response {
	t.Helper()
	req := jsonRequest(method, path, payload)
	if cookie != nil {
		req.AddCookie(cookie)
	}
	return e.do(t, req)
}

func TestAdministratorAccounts(t *testing.T) {
	e := newEnv(t, buildFS())
	now := time.Now()
	e.store.Now = func() time.Time { return now }
	admin := e.setup(t)
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		for _, cookie := range []*http.Cookie{nil, {Name: admin.Name, Value: "unknown"}} {
			requireJSONError(t, e.accountRequest(t, method, credentials("aardvark", "pw"), cookie), http.StatusUnauthorized)
		}
	}
	res := e.get(t, accountsPath, admin)
	requireStatus(t, res, http.StatusOK)
	if got := body(t, res); got != "[{\"id\":1,\"username\":\"admin\",\"role\":\"administrator\",\"enabled\":true}]\n" {
		t.Fatalf("initial accounts: %s", got)
	}
	req := jsonRequest(http.MethodPost, accountsPath, credentials("aardvark", "pw"))
	req.AddCookie(admin)
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	requireStatus(t, e.do(t, req), http.StatusForbidden)
	for _, payload := range []string{"{", credentials("", "pw"), credentials("aardvark", "")} {
		requireJSONError(t, e.accountRequest(t, http.MethodPost, payload, admin), http.StatusBadRequest)
	}
	res = e.accountRequest(t, http.MethodPost, `{"username":"aardvark","password":"pw","role":"administrator"}`, admin)
	requireStatus(t, res, http.StatusCreated)
	requireNoCookie(t, res)
	if got := body(t, res); got != "{\"id\":2,\"username\":\"aardvark\",\"role\":\"member\",\"enabled\":true}\n" {
		t.Fatalf("created account: %s", got)
	}
	if n := e.count(t, "sessions"); n != 1 {
		t.Fatalf("sessions = %d, want 1", n)
	}
	requireJSONError(t, e.accountRequest(t, http.MethodPost, credentials("aardvark", "pw"), admin), http.StatusConflict)
	res = e.get(t, accountsPath, admin)
	requireStatus(t, res, http.StatusOK)
	if got := body(t, res); got != "[{\"id\":1,\"username\":\"admin\",\"role\":\"administrator\",\"enabled\":true},{\"id\":2,\"username\":\"aardvark\",\"role\":\"member\",\"enabled\":true}]\n" {
		t.Fatalf("accounts: %s", got)
	}
	member := sessionCookie(t, signIn(t, e, "aardvark", "pw"))
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		requireJSONError(t, e.accountRequest(t, method, credentials("third", "pw"), member), http.StatusForbidden)
	}
	requireJSONError(t, e.do(t, jsonRequest(http.MethodPost, "/api/setup", credentials("third", "pw"))), http.StatusConflict)
	now = now.Add(31 * 24 * time.Hour)
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		requireJSONError(t, e.accountRequest(t, method, credentials("third", "pw"), admin), http.StatusUnauthorized)
	}
}

func TestMeAccountRole(t *testing.T) {
	e := newEnv(t, buildFS())
	admin := e.setup(t)
	requireStatus(t, e.accountRequest(t, http.MethodPost, credentials("member", "pw"), admin), http.StatusCreated)
	member := sessionCookie(t, signIn(t, e, "member", "pw"))
	for _, tc := range []struct {
		cookie *http.Cookie
		want   string
	}{
		{admin, `{"username":"admin","role":"administrator","privateHistory":true,"privateExcerpts":true,"privateBookmarks":true}`},
		{member, `{"username":"member","role":"member","privateHistory":true,"privateExcerpts":true,"privateBookmarks":true}`},
	} {
		res := e.get(t, "/api/me", tc.cookie)
		requireStatus(t, res, http.StatusOK)
		if got := strings.TrimSpace(body(t, res)); got != tc.want {
			t.Errorf("/api/me = %s, want %s", got, tc.want)
		}
	}
}

func (e env) resetAccountRequest(t *testing.T, id, payload string, cookie *http.Cookie) *http.Response {
	t.Helper()
	return e.accountRequestAt(t, http.MethodPut, accountsPath+"/"+id+"/password", payload, cookie)
}

func TestAdministratorPasswordResetRejectsInvalidRequests(t *testing.T) {
	e := newEnv(t, buildFS())
	now := time.Now()
	e.store.Now = func() time.Time { return now }
	expired := e.setup(t)
	now = now.Add(31 * 24 * time.Hour)
	admin := sessionCookie(t, signIn(t, e, adminName, adminPassword))
	requireStatus(t, e.accountRequest(t, http.MethodPost, credentials("target", "old"), admin), http.StatusCreated)
	target := sessionCookie(t, signIn(t, e, "target", "old"))
	const replacement = `{"password":"replacement"}`
	for _, tc := range []struct {
		name, id, payload string
		cookie            *http.Cookie
		status            int
	}{
		{"missing session", "2", replacement, nil, http.StatusUnauthorized},
		{"forged session", "2", replacement, &http.Cookie{Name: admin.Name, Value: "forged"}, http.StatusUnauthorized},
		{"expired session", "2", replacement, expired, http.StatusUnauthorized},
		{"member", "2", replacement, target, http.StatusForbidden},
		{"invalid id", "abc", replacement, admin, http.StatusBadRequest},
		{"zero id", "0", replacement, admin, http.StatusBadRequest},
		{"negative id", "-1", replacement, admin, http.StatusBadRequest},
		{"overflow id", "9223372036854775808", replacement, admin, http.StatusBadRequest},
		{"unknown account", "999", replacement, admin, http.StatusNotFound},
		{"self reset", "1", replacement, admin, http.StatusConflict},
		{"malformed JSON", "2", "{", admin, http.StatusBadRequest},
		{"missing password", "2", `{}`, admin, http.StatusBadRequest},
		{"empty password", "2", `{"password":""}`, admin, http.StatusBadRequest},
		{"incompatible password", "2", `{"password":123}`, admin, http.StatusBadRequest},
		{"null password", "2", `{"password":null}`, admin, http.StatusBadRequest},
		{"oversized body", "2", `{"password":"` + strings.Repeat("a", 64<<10) + `"}`, admin, http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			res := e.resetAccountRequest(t, tc.id, tc.payload, tc.cookie)
			requireJSONError(t, res, tc.status)
			requireNoCookie(t, res)
		})
	}
	req := jsonRequest(http.MethodPut, accountsPath+"/2/password", replacement)
	req.AddCookie(admin)
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	requireStatus(t, e.do(t, req), http.StatusForbidden)
	for _, c := range []*http.Cookie{admin, target} {
		requireStatus(t, e.get(t, "/api/me", c), http.StatusOK)
	}
	requireStatus(t, signIn(t, e, "target", "old"), http.StatusNoContent)
	requireJSONError(t, signIn(t, e, "target", "replacement"), http.StatusUnauthorized)
	requireStatus(t, signIn(t, e, adminName, adminPassword), http.StatusNoContent)
}

func TestAdministratorPasswordResetPreservesPersonalData(t *testing.T) {
	e := newEnv(t, buildFS())
	admin := e.setup(t)
	requireStatus(t, e.accountRequest(t, http.MethodPost, credentials("target", "old"), admin), http.StatusCreated)
	target := sessionCookie(t, signIn(t, e, "target", "old"))
	second := sessionCookie(t, signIn(t, e, "target", "old"))
	other := e.otherUser(t, "other")
	book := fixture(t, "chapters.epub")
	settings := []string{
		strings.Replace(defaultSettings, `"theme":"light"`, `"theme":"dark"`, 1),
		strings.Replace(defaultSettings, `"fontSize":18`, `"fontSize":24`, 1),
	}
	users := []*http.Cookie{target, other}
	positions := make([]string, len(users))
	var id string
	for i, c := range users {
		requireStatus(t, e.putSettings(t, c, settings[i]), http.StatusNoContent)
		id = e.importedID(t, c, book)
		href := readingOrderHref(t, e, id, c, i)
		requireStatus(t, e.putPosition(t, id, c, saveBody("tab", 1, href, 0.3+float64(i)*0.4, "")), http.StatusNoContent)
		res := e.getPosition(t, id, c)
		requireStatus(t, res, http.StatusOK)
		positions[i] = body(t, res)
	}
	for _, action := range []string{"disable", "enable"} {
		requireStatus(t, e.accountRequestAt(t, http.MethodPost, accountsPath+"/2/"+action, "", admin), http.StatusNoContent)
	}
	res := e.resetAccountRequest(t, "2", `{"password":"replacement"}`, admin)
	requireStatus(t, res, http.StatusNoContent)
	requireNoCookie(t, res)
	for _, c := range []*http.Cookie{target, second} {
		requireJSONError(t, e.get(t, "/api/me", c), http.StatusUnauthorized)
	}
	requireJSONError(t, signIn(t, e, "target", "old"), http.StatusUnauthorized)
	users[0] = sessionCookie(t, signIn(t, e, "target", "replacement"))
	if me(t, e, admin) != adminName || me(t, e, other) != "other" || me(t, e, users[0]) != "target" {
		t.Fatal("unexpected signed-in user")
	}
	for i, c := range users {
		requireSettings(t, e, c, settings[i])
		res := e.getPosition(t, id, c)
		requireStatus(t, res, http.StatusOK)
		if got := body(t, res); got != positions[i] {
			t.Fatalf("reading position = %s, want %s", got, positions[i])
		}
	}
}

func TestAccountLifecycle(t *testing.T) {
	e := newEnv(t, buildFS())
	admin := e.setup(t)
	requireStatus(t, e.accountRequest(t, http.MethodPost, credentials("target", "old"), admin), http.StatusCreated)
	target := sessionCookie(t, signIn(t, e, "target", "old"))
	for _, action := range []string{"disable", "enable"} {
		path := accountsPath + "/2/" + action
		requireJSONError(t, e.accountRequestAt(t, http.MethodPost, path, "", nil), http.StatusUnauthorized)
		requireJSONError(t, e.accountRequestAt(t, http.MethodPost, path, "", target), http.StatusForbidden)
		requireJSONError(t, e.accountRequestAt(t, http.MethodPost, accountsPath+"/0/"+action, "", admin), http.StatusBadRequest)
		requireJSONError(t, e.accountRequestAt(t, http.MethodPost, accountsPath+"/999/"+action, "", admin), http.StatusNotFound)
		req := jsonRequest(http.MethodPost, path, "")
		req.AddCookie(admin)
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		requireStatus(t, e.do(t, req), http.StatusForbidden)
	}
	requireJSONError(t, e.accountRequestAt(t, http.MethodPost, accountsPath+"/1/disable", "", admin), http.StatusConflict)
	for _, action := range []string{"disable", "enable"} {
		for i := 0; i < 2; i++ {
			requireStatus(t, e.accountRequestAt(t, http.MethodPost, accountsPath+"/2/"+action, "", admin), http.StatusNoContent)
		}
		requireJSONError(t, e.get(t, "/api/me", target), http.StatusUnauthorized)
		if action == "disable" {
			requireStatus(t, e.resetAccountRequest(t, "2", `{"password":"replacement"}`, admin), http.StatusNoContent)
			res := signIn(t, e, "target", "replacement")
			requireWrongCredentials(t, res)
		}
	}
	requireStatus(t, signIn(t, e, "target", "replacement"), http.StatusNoContent)
	requireStatus(t, e.get(t, "/api/me", admin), http.StatusOK)
}

func requireWrongCredentials(t *testing.T, res *http.Response) {
	t.Helper()
	requireStatus(t, res, http.StatusUnauthorized)
	requireNoCookie(t, res)
	if got := body(t, res); got != "{\"error\":\"wrong username or password\"}\n" {
		t.Fatalf("sign-in error: %s", got)
	}
}
