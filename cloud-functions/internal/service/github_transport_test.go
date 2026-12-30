package service

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/iotest"
)

func TestGitHubTransportRoutesEachHop(t *testing.T) {
	var hops []string
	reply := func(route string) http.RoundTripper {
		return roundTripFunc(func(r *http.Request) (*http.Response, error) {
			hops = append(hops, route)
			resp := &http.Response{StatusCode: http.StatusOK, Body: http.NoBody}
			if r.URL.Path == "/redirect" {
				resp.StatusCode = http.StatusFound
				resp.Header = http.Header{"Location": {"https://github.com/example"}}
			}
			if r.URL.Path == "/photo" {
				resp.StatusCode = http.StatusFound
				resp.Header = http.Header{"Location": {"https://avatars.githubusercontent.com/u/123?v=4"}}
			}
			return resp, nil
		})
	}
	client := &http.Client{Transport: githubTransport{direct: reply("direct"), api: reply("api"), avatar: reply("avatar")}}
	for url, want := range map[string]string{
		"https://api.github.com/graphql":                     "api",
		"https://API.GITHUB.COM:443/redirect":                "api,direct",
		"https://api.github.com/photo":                       "api,avatar",
		"http://api.github.com:443/":                         "direct",
		"https://api.github.com:8443/":                       "direct",
		"https://api.github.com.example.org/":                "direct",
		"https://avatars.githubusercontent.com/":             "avatar",
		"https://AVATARS.GITHUBUSERCONTENT.COM:443/redirect": "avatar,direct",
		"https://avatars.githubusercontent.com:8443/":        "direct",
		"http://avatars.githubusercontent.com/":              "direct",
		"https://avatars.githubusercontent.com.example.org/": "direct",
		"https://api.cnb.cool/":                              "direct",
	} {
		hops = nil
		resp, err := client.Get(url)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if got := strings.Join(hops, ","); got != want {
			t.Errorf("%s routed via %s, want %s", url, got, want)
		}
	}
}

func TestGitHubAvatarTransportIsOptionalAndAnonymous(t *testing.T) {
	for _, socket := range []string{"", "avatar.sock"} {
		tr := NewGitHubTransport("api.sock", socket).(githubTransport)
		if (tr.avatar != nil) != (socket != "") || tr.api == nil || tr.avatar == tr.api {
			t.Fatal("expected independent API and avatar transports")
		}
		handle := roundTripFunc(func(r *http.Request) (*http.Response, error) {
			if r.Header.Get("Authorization") != "" {
				t.Fatal("unexpected credentials on GitHub avatar request")
			}
			return &http.Response{Body: http.NoBody}, nil
		})
		if socket == "" {
			tr.direct = handle
		} else {
			tr.avatar = handle
		}
		req, _ := http.NewRequest(http.MethodGet, "https://avatars.githubusercontent.com/u/123?v=4", nil)
		req.Header.Set("Authorization", "Bearer test")
		resp, err := tr.RoundTrip(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if req.Header.Get("Authorization") != "Bearer test" {
			t.Fatal("original request was modified")
		}
	}
}

func TestGitHubSocketErrorsStayPrivate(t *testing.T) {
	socket := t.TempDir() + "/missing.sock"
	transport := NewGitHubTransport(socket, "").(githubTransport)
	req, _ := http.NewRequest(http.MethodGet, "https://api.github.com/", nil)
	if _, err := transport.RoundTrip(req); err == nil || strings.Contains(err.Error(), "missing.sock") {
		t.Fatalf("unexpected connection error: %v", err)
	}
	transport.api = roundTripFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{Body: io.NopCloser(iotest.ErrReader(errors.New(socket)))}, nil
	})
	resp, err := transport.RoundTrip(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if _, err := io.ReadAll(resp.Body); err == nil || strings.Contains(err.Error(), "missing.sock") {
		t.Fatalf("unexpected read error: %v", err)
	}
}
