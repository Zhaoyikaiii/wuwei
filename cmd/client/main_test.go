package main

import "testing"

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
