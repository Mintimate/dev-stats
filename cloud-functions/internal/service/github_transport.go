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

type githubTransport struct {
	direct, api, avatar http.RoundTripper
}

// NewGitHubTransport keeps the API and avatar tunnels in separate connection
// pools. Their sockets carry raw bytes. net/http performs TLS and verifies the
// original server name, and each redirect is routed independently.
func NewGitHubTransport(apiSocket, avatarSocket string) http.RoundTripper {
	direct := http.DefaultTransport.(*http.Transport).Clone()
	direct.Proxy = nil
	tunnel := func(socket string) http.RoundTripper {
		if socket == "" {
			return nil
		}
		tr := direct.Clone()
		dialer := &net.Dialer{Timeout: 10 * time.Second}
		tr.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dialer.DialContext(ctx, "unix", socket)
		}
		return tr
	}
	return githubTransport{direct: direct, api: tunnel(apiSocket), avatar: tunnel(avatarSocket)}
}

func (t githubTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if strings.EqualFold(req.URL.Hostname(), "avatars.githubusercontent.com") && req.Header.Get("Authorization") != "" {
		req = req.Clone(req.Context())
		req.Header.Del("Authorization")
	}
	var tunnel http.RoundTripper
	switch strings.ToLower(req.URL.Host) {
	case "api.github.com", "api.github.com:443":
		tunnel = t.api
	case "avatars.githubusercontent.com", "avatars.githubusercontent.com:443":
		tunnel = t.avatar
	}
	if req.URL.Scheme != "https" || tunnel == nil {
		return t.direct.RoundTrip(req)
	}
	resp, err := tunnel.RoundTrip(req)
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
