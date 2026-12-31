package adb

import (
	"context"
	"encoding/json"
	"os/exec"
	"testing"
	"time"
)

func TestAgentDaemonRPCAndEvents(t *testing.T) {
	// Spawn a lightweight shell script simulating the NDJSON daemon protocol.
	script := `
printf '{"type":"ready","version":1,"sdk":35,"capabilities":["control","clipboard","events"]}\n'
printf '{"type":"event","event":"state","ts":1234,"data":{"sdk":35,"unlocked":true}}\n'
while IFS= read -r line; do
  case "$line" in
    *'"method":"ping"'*)
      printf '{"type":"response","id":"1","ok":true,"data":{"pong":true}}\n'
      ;;
    *'"method":"shutdown"'*)
      printf '{"type":"response","id":"0","ok":true,"data":{"ok":true}}\n'
      exit 0
      ;;
  esac
done
`
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	cmd := exec.Command("sh", "-c", script)
	exited := make(chan struct{})
	daemon, err := startAgentDaemon(ctx, cmd, func() { close(exited) })
	if err != nil {
		t.Fatalf("startAgentDaemon failed: %v", err)
	}
	defer daemon.Close()

	raw, err := daemon.Call(ctx, "ping", nil)
	if err != nil {
		t.Fatalf("Call(ping) failed: %v", err)
	}
	var pong struct {
		Pong bool `json:"pong"`
	}
	if err := json.Unmarshal(raw, &pong); err != nil || !pong.Pong {
		t.Fatalf("unexpected ping response: %s (%v)", raw, err)
	}

	daemon.Close()
	select {
	case <-exited:
	case <-time.After(2 * time.Second):
		t.Fatal("daemon did not exit cleanly")
	}
}
