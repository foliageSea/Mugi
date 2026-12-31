package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"mugi/internal/adb"
	"mugi/internal/scrcpy"
)

type agentDaemonStub struct {
	stubBackend
	clipboard  string
	nightMode  string
	ringer     string
	volume     int
	lastAction string
}

func (b *agentDaemonStub) AgentControlState(context.Context, string) (*adb.AgentControlState, error) {
	st := &adb.AgentControlState{
		SDK:        35,
		Unlocked:   true,
		RingerMode: "normal",
		NightMode:  "no",
		Volumes: map[string]adb.AgentVolumeStream{
			"music": {Level: 8, Min: 0, Max: 15},
			"ring":  {Level: 5, Min: 0, Max: 7},
		},
	}
	return st, nil
}
func (b *agentDaemonStub) AgentControlAction(ctx context.Context, serial, action, value string) (*adb.AgentControlState, error) {
	b.lastAction = action + ":" + value
	return b.AgentControlState(ctx, serial)
}
func (b *agentDaemonStub) AgentSetStreamVolume(_ context.Context, _, _ string, value int) (*adb.AgentVolumeStream, error) {
	b.volume = value
	return &adb.AgentVolumeStream{Level: value, Min: 0, Max: 7}, nil
}
func (b *agentDaemonStub) AgentSetRingerMode(_ context.Context, _, mode string) (string, error) {
	b.ringer = mode
	return mode, nil
}
func (b *agentDaemonStub) AgentSetNightMode(_ context.Context, _, mode string) (string, error) {
	b.nightMode = mode
	return mode, nil
}
func (b *agentDaemonStub) AgentGetClipboard(context.Context, string) (string, error) {
	return b.clipboard, nil
}
func (b *agentDaemonStub) AgentSetClipboard(_ context.Context, _, text string) error {
	b.clipboard = text
	return nil
}
func (b *agentDaemonStub) SubscribeAgentEvents(context.Context, string) (<-chan adb.AgentEvent, func(), error) {
	ch := make(chan adb.AgentEvent, 1)
	ch <- adb.AgentEvent{Event: "clipboard", TS: 42, Data: json.RawMessage(`{"text":"hello"}`)}
	return ch, func() { close(ch) }, nil
}

func TestAgentDaemonHTTPAndWebSocket(t *testing.T) {
	gin.SetMode(gin.TestMode)
	stub := &agentDaemonStub{clipboard: "initial"}
	router := New(stub, scrcpy.NewManager()).Router(http.FS(fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("ok")}}))

	// Control state
	res := httptest.NewRecorder()
	router.ServeHTTP(res, localRequest("GET", "/api/devices/test/agent/control-state", nil))
	if res.Code != 200 || !strings.Contains(res.Body.String(), `"ringerMode":"normal"`) {
		t.Fatalf("control-state = %d %s", res.Code, res.Body.String())
	}

	// Fast control action
	req := localRequest("POST", "/api/devices/test/agent/control", strings.NewReader(`{"action":"home"}`))
	req.Header.Set("Content-Type", "application/json")
	res = httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != 200 || stub.lastAction != "home:" || !strings.Contains(res.Body.String(), `"ok":true`) {
		t.Fatalf("control-action = %d last=%q %s", res.Code, stub.lastAction, res.Body.String())
	}

	// Reject invalid control action
	req = localRequest("POST", "/api/devices/test/agent/control", strings.NewReader(`{"action":"shell","value":"id"}`))
	req.Header.Set("Content-Type", "application/json")
	res = httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != 400 {
		t.Fatalf("expected 400 for invalid control action, got %d", res.Code)
	}

	// Set volume
	req = localRequest("POST", "/api/devices/test/agent/volume", strings.NewReader(`{"stream":"ring","value":4}`))
	req.Header.Set("Content-Type", "application/json")
	res = httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != 200 || stub.volume != 4 {
		t.Fatalf("volume = %d %s", res.Code, res.Body.String())
	}

	// Set ringer mode
	req = localRequest("POST", "/api/devices/test/agent/volume", strings.NewReader(`{"ringerMode":"vibrate"}`))
	req.Header.Set("Content-Type", "application/json")
	res = httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != 200 || stub.ringer != "vibrate" {
		t.Fatalf("ringer = %d %s", res.Code, res.Body.String())
	}

	// Set night mode
	req = localRequest("POST", "/api/devices/test/agent/night-mode", strings.NewReader(`{"mode":"yes"}`))
	req.Header.Set("Content-Type", "application/json")
	res = httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != 200 || stub.nightMode != "yes" {
		t.Fatalf("night-mode = %d %s", res.Code, res.Body.String())
	}

	// Clipboard put/get
	req = localRequest("PUT", "/api/devices/test/agent/clipboard", strings.NewReader(`{"text":"from pc"}`))
	req.Header.Set("Content-Type", "application/json")
	res = httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != 200 || stub.clipboard != "from pc" {
		t.Fatalf("clipboard put = %d %s", res.Code, res.Body.String())
	}
	res = httptest.NewRecorder()
	router.ServeHTTP(res, localRequest("GET", "/api/devices/test/agent/clipboard", nil))
	if res.Code != 200 || !strings.Contains(res.Body.String(), `"text":"from pc"`) {
		t.Fatalf("clipboard get = %d %s", res.Code, res.Body.String())
	}

	// WebSocket events
	ts := httptest.NewServer(router)
	defer ts.Close()
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws/devices/test/agent/events"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("ws dial failed: %v", err)
	}
	defer conn.Close()

	var first, second map[string]any
	if err := conn.ReadJSON(&first); err != nil || first["type"] != "ready" {
		t.Fatalf("expected ready frame, got %v (%v)", first, err)
	}
	if err := conn.ReadJSON(&second); err != nil || second["type"] != "event" || second["event"] != "clipboard" {
		t.Fatalf("expected clipboard event, got %v (%v)", second, err)
	}
}
