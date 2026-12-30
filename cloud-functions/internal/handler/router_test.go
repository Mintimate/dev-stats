package handler

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestHealthProbe(t *testing.T) {
	w := httptest.NewRecorder()
	Handler(w, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != `{"status":"ok"}` {
		t.Fatalf("unexpected health response: %d %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
		t.Fatal("health probes must not be cached")
	}
}

func TestHandlerMissingUsername(t *testing.T) {
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api", nil)

	Handler(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d", recorder.Code)
	}
	if contentType := recorder.Header().Get("Content-Type"); !strings.HasPrefix(contentType, "image/svg+xml") {
		t.Fatalf("expected SVG response, got %q", contentType)
	}
	if !strings.Contains(recorder.Body.String(), "Missing username") {
		t.Fatal("missing-username error card was not rendered")
	}
}

func TestWakatimeRouteRejectsUnapprovedUpstream(t *testing.T) {
	t.Setenv("WAKATIME_API_DOMAINS", "")
	w := httptest.NewRecorder()
	Handler(w, httptest.NewRequest(http.MethodGet, "/api/wakatime?username=example&api_domain=unapproved.example", nil))
	if !strings.Contains(w.Body.String(), "WakaTime API domain is not allowed") {
		t.Fatal("the request should fail before contacting an unapproved domain")
	}
}

func TestAvatarResponseUsesDetectedRasterType(t *testing.T) {
	const fallback = "https://cnb.cool/users/example/avatar/s"
	for _, tc := range []struct {
		name string
		body string
		want int
	}{
		{"raster", "\x89PNG\r\n\x1a\n", http.StatusOK},
		{"html", "<html>Unexpected upstream page</html>", http.StatusFound},
		{"svg", `<svg xmlns="http://www.w3.org/2000/svg"/>`, http.StatusFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resp := &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(tc.body)), Header: http.Header{"Content-Type": {"text/html"}}}
			w := httptest.NewRecorder()
			serveAvatarResponse(w, httptest.NewRequest(http.MethodGet, "/api/avatar", nil), resp, fallback)
			if w.Code != tc.want {
				t.Fatalf("status %d, want %d", w.Code, tc.want)
			}
			if tc.want == http.StatusFound {
				if w.Header().Get("Location") != fallback || strings.Contains(w.Body.String(), tc.body) {
					t.Fatal("unexpected upstream data was served instead of using the avatar fallback")
				}
				if w.Header().Get("Cache-Control") != "no-store" {
					t.Fatal("avatar fallback must not be cached")
				}
			} else if w.Header().Get("Content-Type") != "image/png" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
				t.Fatalf("unexpected avatar headers: %v", w.Header())
			} else if !strings.Contains(w.Header().Get("Cache-Control"), "s-maxage=604800") {
				t.Fatal("successful avatars should still be cacheable")
			}
		})
	}
}

type avatarTransportFunc func(*http.Request) (*http.Response, error)

func (f avatarTransportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestGitHubAvatarMetadataFallback(t *testing.T) {
	const fallback = "https://github.com/sxzz.png"
	const proxied = "https://avatars.githubusercontent.com/sxzz"
	t.Setenv("GITHUB_TOKEN", "test")
	original := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = original })
	for _, tc := range []struct {
		name, socket, imageURL string
		failImage              bool
	}{
		{"direct", "", fallback, false},
		{"tunnel", "avatar.sock", proxied, false},
		{"browser fallback", "avatar.sock", proxied, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("GITHUB_AVATAR_SOCKET", tc.socket)
			var calls int
			http.DefaultTransport = avatarTransportFunc(func(req *http.Request) (*http.Response, error) {
				calls++
				if calls == 1 && req.URL.String() == "https://api.github.com/users/sxzz" {
					return &http.Response{StatusCode: http.StatusNotFound, Body: http.NoBody}, nil
				}
				if calls != 2 || req.URL.String() != tc.imageURL || req.Header.Get("Authorization") != "" {
					t.Fatalf("unexpected avatar request to %s or credentials forwarded", req.URL)
				}
				if tc.failImage {
					return &http.Response{StatusCode: http.StatusBadGateway, Body: http.NoBody}, nil
				}
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("\x89PNG\r\n\x1a\n"))}, nil
			})
			w := httptest.NewRecorder()
			Handler(w, httptest.NewRequest(http.MethodGet, "/api/avatar?platform=github&username=sxzz", nil))
			if calls != 2 {
				t.Fatalf("got %d upstream calls, want 2", calls)
			}
			if tc.failImage {
				if w.Code != http.StatusFound || w.Header().Get("Location") != fallback || w.Header().Get("Cache-Control") != "no-store" {
					t.Fatalf("unexpected browser redirect: %d %v", w.Code, w.Header())
				}
			} else if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "image/png" {
				t.Fatalf("unexpected avatar response: %d %v", w.Code, w.Header())
			}
		})
	}
}

func TestTDPOIDCReturnPathStaysLocal(t *testing.T) {
	for _, raw := range []string{"https://example.test/return", "//example.test/return", `/\example.test/return`, "/%5Cexample.test/return"} {
		w := httptest.NewRecorder()
		redirectTDPOIDCResult(w, httptest.NewRequest(http.MethodGet, "/api/auth/tdp/callback", nil), raw, "success")
		if got := w.Header().Get("Location"); got != "/?tdp_oidc=success#agent" {
			t.Fatalf("return target %q produced %q", raw, got)
		}
	}
	if got := sanitizeLocalReturnTo("/u/github/example?q=value#agent"); got != "/u/github/example?q=value#agent" {
		t.Fatalf("valid local target was changed: %q", got)
	}
}

func TestTDPOIDCCallbackOnlyConsumesMatchingState(t *testing.T) {
	const secret = "test-cookie-secret-for-local-requests"
	t.Setenv("TDP_OIDC_ISSUER", "https://issuer.example")
	t.Setenv("TDP_OIDC_CLIENT_ID", "test-client")
	t.Setenv("TDP_OIDC_CLIENT_SECRET", "test-secret")
	t.Setenv("TDP_OIDC_COOKIE_SECRET", secret)
	t.Setenv("TDP_OIDC_REDIRECT_URI", "https://app.example/api/auth/tdp/callback")
	signed, err := encodeSignedValue(secret, tdpOIDCFlow{State: "expected-state", ReturnTo: "/#agent", ExpiresAt: time.Now().Add(time.Minute).Unix()})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ state, result string }{{"different-state", "error"}, {"expected-state", "cancelled"}} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodGet, "/api/auth/tdp/callback?error=access_denied&state="+tc.state, nil)
		r.AddCookie(&http.Cookie{Name: tdpOIDCFlowCookie, Value: signed})
		Handler(w, r)
		if !strings.Contains(w.Header().Get("Location"), "tdp_oidc="+tc.result) {
			t.Fatalf("unexpected callback location: %q", w.Header().Get("Location"))
		}
		if consumed := w.Header().Get("Set-Cookie") != ""; consumed != (tc.state == "expected-state") {
			t.Fatalf("unexpected cookie consumption for state %q: %t", tc.state, consumed)
		}
	}
}

func TestHandlerUnknownRoute(t *testing.T) {
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/unknown", nil)

	Handler(recorder, request)

	if recorder.Code != http.StatusNotFound {
		t.Fatalf("expected status 404, got %d", recorder.Code)
	}
}

func TestStarHistoryRouteRejectsInvalidRequests(t *testing.T) {
	for _, test := range []struct {
		name  string
		query string
		want  string
	}{
		{"missing repository", "username=Mintimate", "Missing username or repo"},
		{"unsupported platform", "platform=cnb&username=Mintimate&repo=oh-my-rime", "Use platform=github"},
		{"path in repository", "username=Mintimate&repo=other%2Frepo", "Invalid repository"},
		{"parent directory", "username=Mintimate&repo=..", "Invalid repository"},
	} {
		t.Run(test.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			Handler(recorder, httptest.NewRequest(http.MethodGet, "/api/star-history?"+test.query, nil))

			if recorder.Code != http.StatusOK || !strings.HasPrefix(recorder.Header().Get("Content-Type"), "image/svg+xml") {
				t.Fatalf("expected an SVG error card, got status %d and content type %q", recorder.Code, recorder.Header().Get("Content-Type"))
			}
			if !strings.Contains(recorder.Body.String(), test.want) {
				t.Fatalf("missing error message %q", test.want)
			}
			if !strings.Contains(recorder.Header().Get("Cache-Control"), "no-store") {
				t.Fatalf("error SVG should be non-cacheable, got %q", recorder.Header().Get("Cache-Control"))
			}
		})
	}
}

func TestStarHistoryRouteRejectsUnsupportedMethod(t *testing.T) {
	recorder := httptest.NewRecorder()
	Handler(recorder, httptest.NewRequest(http.MethodPost, "/api/star-history?username=Mintimate&repo=oh-my-rime", nil))

	if recorder.Code != http.StatusMethodNotAllowed || recorder.Header().Get("Allow") != "GET, HEAD" {
		t.Fatalf("expected 405 with GET and HEAD allowed, got %d and %q", recorder.Code, recorder.Header().Get("Allow"))
	}
}
