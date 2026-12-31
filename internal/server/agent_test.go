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
	"mugi/internal/adb"
	"mugi/internal/scrcpy"
)

type agentStub struct {
	stubBackend
	scannedPath string
}

func (b *agentStub) AgentApps(context.Context, string) ([]adb.AgentApp, error) {
	return []adb.AgentApp{{Package: "com.example.app", Name: "示例应用", VersionName: "1.0", VersionCode: 10, ApkSize: 2048}}, nil
}
func (b *agentStub) AgentAppIconsBatch(context.Context, string, []string) (map[string][]byte, error) {
	return map[string][]byte{"com.example.app": []byte("\x89PNG\r\n\x1a\n\x00")}, nil
}
func (b *agentStub) AgentAppDetails(_ context.Context, _, pkg string) (*adb.AgentAppDetails, error) {
	return &adb.AgentAppDetails{Package: pkg, Name: "示例应用", VersionName: "1.0", VersionCode: 10}, nil
}
func (b *agentStub) AgentSearchFiles(_ context.Context, _, remotePath, query string, _ int) (*adb.AgentFileSearchResult, error) {
	return &adb.AgentFileSearchResult{
		Path:  remotePath,
		Query: query,
		Results: []adb.AgentFileSearchEntry{
			{Path: remotePath + "/notes.txt", Name: "notes.txt", Size: 42},
		},
	}, nil
}
func (b *agentStub) AgentThumbnail(context.Context, string, string, int) (*adb.AgentThumbnail, error) {
	return &adb.AgentThumbnail{Data: []byte{0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}, ContentType: "image/jpeg"}, nil
}
func (b *agentStub) AgentMediaScan(_ context.Context, _, remotePath string) (*adb.AgentMediaScanResult, error) {
	b.scannedPath = remotePath
	return &adb.AgentMediaScanResult{OK: true, Path: remotePath, URI: "content://media/external/images/media/1"}, nil
}

func agentRouter(b *agentStub) http.Handler {
	gin.SetMode(gin.TestMode)
	return New(b, scrcpy.NewManager()).Router(http.FS(fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("ok")}}))
}

func TestAgentEndpointsAndValidation(t *testing.T) {
	b := &agentStub{}
	router := agentRouter(b)

	// Apps
	res := httptest.NewRecorder()
	router.ServeHTTP(res, localRequest("GET", "/api/devices/test/agent/apps", nil))
	if res.Code != 200 || !strings.Contains(res.Body.String(), "示例应用") {
		t.Fatalf("agent apps = %d %s", res.Code, res.Body.String())
	}

	// Batch icons
	res = httptest.NewRecorder()
	req := localRequest("POST", "/api/devices/test/agent/apps/icons", strings.NewReader(`{"packages":["com.example.app"]}`))
	req.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(res, req)
	if res.Code != 200 || !strings.Contains(res.Body.String(), "com.example.app") {
		t.Fatalf("batch icons = %d %s", res.Code, res.Body.String())
	}

	// Invalid package details
	res = httptest.NewRecorder()
	router.ServeHTTP(res, localRequest("GET", "/api/devices/test/agent/apps/bad;pkg/details", nil))
	if res.Code != 400 {
		t.Fatalf("expected 400 for invalid package, got %d", res.Code)
	}

	// Search
	res = httptest.NewRecorder()
	router.ServeHTTP(res, localRequest("GET", "/api/devices/test/files/search?path=/sdcard/Download&q=notes", nil))
	if res.Code != 200 {
		t.Fatalf("search = %d %s", res.Code, res.Body.String())
	}
	var searchBody adb.AgentFileSearchResult
	if err := json.Unmarshal(res.Body.Bytes(), &searchBody); err != nil || len(searchBody.Results) != 1 {
		t.Fatalf("unexpected search response: %v %s", err, res.Body.String())
	}

	// Thumbnail path traversal rejected
	res = httptest.NewRecorder()
	router.ServeHTTP(res, localRequest("GET", "/api/devices/test/files/thumbnail?path=/etc/passwd", nil))
	if res.Code != 400 {
		t.Fatalf("expected 400 for out-of-root thumbnail, got %d", res.Code)
	}

	// Valid thumbnail
	res = httptest.NewRecorder()
	router.ServeHTTP(res, localRequest("GET", "/api/devices/test/files/thumbnail?path=/sdcard/Pictures/a.jpg&size=128", nil))
	if res.Code != 200 || res.Header().Get("Content-Type") != "image/jpeg" {
		t.Fatalf("thumbnail = %d ct=%s", res.Code, res.Header().Get("Content-Type"))
	}

	// Media scan
	res = httptest.NewRecorder()
	req = localRequest("POST", "/api/devices/test/files/media-scan", strings.NewReader(`{"path":"/sdcard/Pictures/a.jpg"}`))
	req.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(res, req)
	if res.Code != 200 || b.scannedPath != "/sdcard/Pictures/a.jpg" {
		t.Fatalf("media-scan = %d scanned=%q", res.Code, b.scannedPath)
	}

	// External request blocked
	req = localRequest("GET", "/api/devices/test/agent/apps", nil)
	req.RemoteAddr = "8.8.8.8:80"
	res = httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != 403 {
		t.Fatalf("expected 403 for external request, got %d", res.Code)
	}
}
