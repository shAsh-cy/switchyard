package main

import (
	"testing"
	"time"
)

func TestConfigRetention(t *testing.T) {
	for v, want := range map[string]time.Duration{"": 0, "0": 0, "168h": 168 * time.Hour, " 1h ": time.Hour} {
		cfg, err := loadConfig(env(map[string]string{envRetention: v}), generateSecrets)
		if err != nil || cfg.Retention != want {
			t.Errorf("%s=%q: retention %v, err %v, want %v", envRetention, v, cfg.Retention, err, want)
		}
	}
	for _, v := range []string{"-1h", "x", "59m", "10"} {
		if _, err := loadConfig(env(map[string]string{envRetention: v}), generateSecrets); err == nil {
			t.Errorf("%s=%q accepted", envRetention, v)
		}
	}
}
