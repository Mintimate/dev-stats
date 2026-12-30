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
			return resp, nil
		})
	}
	client := &http.Client{Transport: githubAPITransport{direct: reply("direct"), api: reply("socket")}}
	for url, want := range map[string]string{
		"https://api.github.com/graphql":         "socket",
		"https://API.GITHUB.COM:443/redirect":    "socket,direct",
		"http://api.github.com:443/":             "direct",
		"https://api.github.com:8443/":           "direct",
		"https://api.github.com.example.org/":    "direct",
		"https://avatars.githubusercontent.com/": "direct",
		"https://api.cnb.cool/":                  "direct",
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

func TestGitHubSocketErrorsStayPrivate(t *testing.T) {
	socket := t.TempDir() + "/missing.sock"
	transport := NewGitHubAPITransport(socket).(githubAPITransport)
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
