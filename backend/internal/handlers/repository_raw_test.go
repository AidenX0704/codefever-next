package handlers

import "testing"

func TestRawContentType(t *testing.T) {
	cases := []struct {
		name string
		path string
		data []byte
		want string
	}{
		{"png", "assets/logo.png", []byte("\x89PNG\r\n\x1a\n"), "image/png"},
		{"svg", "docs/arch.SVG", []byte("<svg></svg>"), "image/svg+xml"},
		{"webp", "img/shot.webp", []byte("RIFFxxxxWEBP"), "image/webp"},
		{"mp4", "demo.mp4", []byte{0, 0, 0, 0}, "video/mp4"},
		{"html downgraded", "evil.html", []byte("<html><script>alert(1)</script></html>"), "text/plain; charset=utf-8"},
		{"js downgraded", "app.js", []byte("alert(1)"), "text/plain; charset=utf-8"},
		{"sniffed html downgraded", "README", []byte("<!DOCTYPE html><html><body>hi</body></html>"), "text/plain; charset=utf-8"},
		{"plain text", "LICENSE", []byte("MIT License\n"), "text/plain; charset=utf-8"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := rawContentType(tc.path, tc.data); got != tc.want {
				t.Errorf("rawContentType(%q) = %q, want %q", tc.path, got, tc.want)
			}
		})
	}
}
