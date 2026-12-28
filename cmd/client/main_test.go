package main

import "testing"

func TestAuthChallenge(t *testing.T) {
	for _, tc := range []struct {
		goos string
		code int
		want bool
	}{
		{"windows", 17, true},
		{"windows", 18, true},
		{"windows", 1, false},  // certificate mismatch
		{"windows", 7, false},  // timeout
		{"windows", 16, false}, // unexpected failure
		{"darwin", 17, false},
		{"linux", 18, false},
	} {
		if got := isAuthChallenge(tc.goos, tc.code); got != tc.want {
			t.Errorf("isAuthChallenge(%q, %d) = %v, want %v", tc.goos, tc.code, got, tc.want)
		}
	}
}

func TestOrigin(t *testing.T) {
	for _, raw := range []string{"https://notes.test", "https://notes.test/", "https://[::1]:4317"} {
		got, err := origin(raw)
		if err != nil || (got != raw && got != raw+"/") {
			t.Errorf("origin(%q) = %q, %v", raw, got, err)
		}
	}
	for _, raw := range []string{"", "file:///notes", "http://notes.test", "https://", "https://a:b@notes.test", "https://x/p", "https://x?key", "https://x#id", "https://x\\@y"} {
		if _, err := origin(raw); err == nil {
			t.Errorf("accepted invalid server %q", raw)
		}
	}
}
