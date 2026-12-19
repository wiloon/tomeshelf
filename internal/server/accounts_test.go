package server_test

import (
	"net/http"
	"testing"
	"time"
)

const accountsPath = "/api/admin/accounts"

func (e env) accountRequest(t *testing.T, method, payload string, cookie *http.Cookie) *http.Response {
	t.Helper()
	req := jsonRequest(method, accountsPath, payload)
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
	if got := body(t, res); got != "[{\"id\":1,\"username\":\"admin\",\"role\":\"administrator\"}]\n" {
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
	if got := body(t, res); got != "{\"id\":2,\"username\":\"aardvark\",\"role\":\"member\"}\n" {
		t.Fatalf("created account: %s", got)
	}
	if n := e.count(t, "sessions"); n != 1 {
		t.Fatalf("sessions = %d, want 1", n)
	}
	requireJSONError(t, e.accountRequest(t, http.MethodPost, credentials("aardvark", "pw"), admin), http.StatusConflict)
	res = e.get(t, accountsPath, admin)
	requireStatus(t, res, http.StatusOK)
	if got := body(t, res); got != "[{\"id\":1,\"username\":\"admin\",\"role\":\"administrator\"},{\"id\":2,\"username\":\"aardvark\",\"role\":\"member\"}]\n" {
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
