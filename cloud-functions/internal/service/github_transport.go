package service

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

type githubAPITransport struct {
	direct, api http.RoundTripper
}

// NewGitHubAPITransport routes only the GitHub API through an existing tunnel.
// The socket carries raw bytes. net/http still performs TLS and verifies the
// original server name, and each redirect is routed independently.
func NewGitHubAPITransport(socket string) http.RoundTripper {
	direct := http.DefaultTransport.(*http.Transport).Clone()
	direct.Proxy = nil
	api := direct.Clone()
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	api.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
		return dialer.DialContext(ctx, "unix", socket)
	}
	return githubAPITransport{direct: direct, api: api}
}

func (t githubAPITransport) RoundTrip(req *http.Request) (*http.Response, error) {
	host := strings.ToLower(req.URL.Host)
	if req.URL.Scheme != "https" || (host != "api.github.com" && host != "api.github.com:443") {
		return t.direct.RoundTrip(req)
	}
	resp, err := t.api.RoundTrip(req)
	// Both dial errors and mid-response read errors can expose the socket
	// path in public SVG error cards.
	if err != nil {
		if req.Context().Err() != nil {
			return nil, req.Context().Err()
		}
		return nil, errors.New("GitHub API connection failed")
	}
	resp.Body = githubAPIBody{resp.Body}
	return resp, nil
}

type githubAPIBody struct{ io.ReadCloser }

func (b githubAPIBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if err != nil && err != io.EOF {
		return n, errors.New("GitHub API response interrupted")
	}
	return n, err
}
