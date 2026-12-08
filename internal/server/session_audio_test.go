package server

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gin-gonic/gin"
	"mugi/internal/scrcpy"
)

type audioSessionBackend struct {
	stubBackend
	start func(scrcpy.SessionOptions) (*scrcpy.Session, error)
}

func (b audioSessionBackend) StartSession(_ string, opts scrcpy.SessionOptions) (*scrcpy.Session, error) {
	return b.start(opts)
}

func TestStartSessionAudioResponse(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, tc := range []struct {
		name string
		err  error
		code string
	}{
		{"classified failure", fmt.Errorf("%w: server logs: cannot open encoder", scrcpy.ErrAudioEncoder), "scrcpy_audio_encoder"},
		{"ordinary EOF", fmt.Errorf("audio codec id: %w", io.EOF), ""},
		{"fallback success", nil, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			backend := audioSessionBackend{start: func(opts scrcpy.SessionOptions) (*scrcpy.Session, error) {
				if !opts.Audio || !opts.DisableAACFallback {
					t.Fatalf("request options not forwarded: %+v", opts)
				}
				if tc.err != nil {
					return nil, tc.err
				}
				opts.Audio = false
				return &scrcpy.Session{ID: "test-session", Opts: opts, Warning: "audio disabled by fallback"}, nil
			}}
			manager := scrcpy.NewManager()
			router := New(backend, manager).Router(http.FS(fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("ok")}}))
			record := httptest.NewRecorder()
			router.ServeHTTP(record, localRequest(http.MethodPost, "/api/devices/test/sessions", strings.NewReader("{\"audio\":true,\"disableAacFallback\":true}")))
			if tc.err == nil {
				var sess scrcpy.Session
				if err := json.Unmarshal(record.Body.Bytes(), &sess); err != nil {
					t.Fatal(err)
				}
				if record.Code != http.StatusOK || sess.Opts.Audio || sess.Warning != "audio disabled by fallback" || manager.Get(sess.ID) == nil {
					t.Fatalf("status %d, body %s", record.Code, record.Body)
				}
				return
			}
			var body map[string]string
			if err := json.Unmarshal(record.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			_, hasCode := body["code"]
			if record.Code != http.StatusBadGateway || body["error"] != tc.err.Error() || body["code"] != tc.code || hasCode != (tc.code != "") || len(manager.List()) != 0 {
				t.Fatalf("status %d, body %s", record.Code, record.Body)
			}
		})
	}
}
