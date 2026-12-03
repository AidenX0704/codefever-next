package gitsvc

import "testing"

func TestNormalizeGitFilePath(t *testing.T) {
	okCases := []struct {
		in   string
		want string
	}{
		{"README.md", "README.md"},
		{"/docs/img/logo.png", "docs/img/logo.png"},
		{"./docs/./a.svg", "docs/a.svg"},
		{"a//b/c.png", "a/b/c.png"},
	}
	for _, tc := range okCases {
		got, err := normalizeGitFilePath(tc.in)
		if err != nil {
			t.Errorf("normalizeGitFilePath(%q) unexpected error: %v", tc.in, err)
			continue
		}
		if got != tc.want {
			t.Errorf("normalizeGitFilePath(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	badCases := []string{
		"",
		"/",
		".",
		"../secret",
		"docs/../../etc/passwd",
		`docs\a.png`,
		"a\x00b",
	}
	for _, in := range badCases {
		if got, err := normalizeGitFilePath(in); err == nil {
			t.Errorf("normalizeGitFilePath(%q) = %q, want error", in, got)
		}
	}
}
