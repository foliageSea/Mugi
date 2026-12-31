package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gin-gonic/gin"
	"mugi/internal/adb"
	"mugi/internal/scrcpy"
)

type agentInspectorStub struct {
	stubBackend
}

func (b *agentInspectorStub) AgentUiHierarchy(context.Context, string) (*adb.AgentUiHierarchy, error) {
	return &adb.AgentUiHierarchy{
		Width:       1080,
		Height:      2400,
		PackageName: "com.android.settings",
		NodeCount:   2,
		Root: &adb.AgentUiNode{
			ClassName: "android.widget.FrameLayout",
			Bounds:    [4]int{0, 0, 1080, 2400},
			Children: []adb.AgentUiNode{
				{ID: "com.android.settings:id/title", ClassName: "android.widget.TextView", Text: "设置", Bounds: [4]int{40, 100, 400, 200}},
			},
		},
	}, nil
}
func (b *agentInspectorStub) AgentProcesses(context.Context, string) (*adb.AgentProcessSnapshot, error) {
	return &adb.AgentProcessSnapshot{
		TotalMemoryKb:     8388608,
		AvailableMemoryKb: 4194304,
		Processes: []adb.AgentProcessEntry{
			{PID: 1234, ProcessName: "com.example.app", PackageName: "com.example.app", AppName: "示例应用", Importance: "foreground", PssKb: 102400, RssKb: 150000, Threads: 28},
		},
	}, nil
}
func (b *agentInspectorStub) AgentDisplays(context.Context, string) ([]adb.AgentDisplayInfo, error) {
	return []adb.AgentDisplayInfo{{ID: 0, Name: "Built-in Screen", Width: 1080, Height: 2400, DensityDpi: 420, State: 2}}, nil
}

func TestAgentP2Endpoints(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := New(&agentInspectorStub{}, scrcpy.NewManager()).Router(
		http.FS(fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("ok")}}),
	)

	res := httptest.NewRecorder()
	router.ServeHTTP(res, localRequest("GET", "/api/devices/test/agent/ui-hierarchy", nil))
	if res.Code != 200 || !strings.Contains(res.Body.String(), "com.android.settings:id/title") {
		t.Fatalf("ui-hierarchy = %d %s", res.Code, res.Body.String())
	}

	res = httptest.NewRecorder()
	router.ServeHTTP(res, localRequest("GET", "/api/devices/test/agent/processes", nil))
	if res.Code != 200 || !strings.Contains(res.Body.String(), "示例应用") {
		t.Fatalf("processes = %d %s", res.Code, res.Body.String())
	}

	res = httptest.NewRecorder()
	router.ServeHTTP(res, localRequest("GET", "/api/devices/test/agent/displays", nil))
	if res.Code != 200 || !strings.Contains(res.Body.String(), "Built-in Screen") {
		t.Fatalf("displays = %d %s", res.Code, res.Body.String())
	}

	req := localRequest("GET", "/api/devices/test/agent/ui-hierarchy", nil)
	req.RemoteAddr = "8.8.8.8:80"
	res = httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != 403 {
		t.Fatalf("expected 403 for external request, got %d", res.Code)
	}
}
