package adb

import (
	"context"
	"encoding/json"
	"fmt"
	"time"
)

type AgentUiNode struct {
	Index       int           `json:"index"`
	ID          string        `json:"id"`
	ClassName   string        `json:"className"`
	PackageName string        `json:"packageName"`
	Text        string        `json:"text"`
	ContentDesc string        `json:"contentDesc"`
	Bounds      [4]int        `json:"bounds"`
	Clickable   bool          `json:"clickable"`
	Enabled     bool          `json:"enabled"`
	Checked     bool          `json:"checked"`
	Focused     bool          `json:"focused"`
	Scrollable  bool          `json:"scrollable"`
	Visible     bool          `json:"visible"`
	Children    []AgentUiNode `json:"children"`
}

type AgentUiHierarchy struct {
	Width       int          `json:"width"`
	Height      int          `json:"height"`
	PackageName string       `json:"packageName"`
	NodeCount   int          `json:"nodeCount"`
	Truncated   bool         `json:"truncated"`
	Root        *AgentUiNode `json:"root"`
}

type AgentProcessEntry struct {
	PID         int    `json:"pid"`
	UID         int    `json:"uid"`
	ProcessName string `json:"processName"`
	PackageName string `json:"packageName"`
	AppName     string `json:"appName"`
	Importance  string `json:"importance"`
	PssKb       int    `json:"pssKb"`
	RssKb       int    `json:"rssKb"`
	Threads     int    `json:"threads"`
}

type AgentProcessSnapshot struct {
	TotalMemoryKb     int64               `json:"totalMemoryKb"`
	AvailableMemoryKb int64               `json:"availableMemoryKb"`
	LowMemory         bool                `json:"lowMemory"`
	Processes         []AgentProcessEntry `json:"processes"`
}

type AgentDisplayInfo struct {
	ID         int    `json:"id"`
	Name       string `json:"name"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	DensityDpi int    `json:"densityDpi"`
	State      int    `json:"state"`
}

func (c *Client) AgentUiHierarchy(ctx context.Context, serial string) (*AgentUiHierarchy, error) {
	raw, err := c.AgentCall(ctx, serial, "ui-hierarchy", nil)
	if err != nil {
		out, fallbackErr := c.runAgentCommand(ctx, serial, 20*time.Second, maxAgentJSONBytes, "ui-hierarchy")
		if fallbackErr != nil {
			return nil, err
		}
		raw = out
	}
	var tree AgentUiHierarchy
	if err := json.Unmarshal(raw, &tree); err != nil {
		return nil, fmt.Errorf("decode ui hierarchy: %w", err)
	}
	return &tree, nil
}

func (c *Client) AgentProcesses(ctx context.Context, serial string) (*AgentProcessSnapshot, error) {
	raw, err := c.AgentCall(ctx, serial, "processes", nil)
	if err != nil {
		out, fallbackErr := c.runAgentCommand(ctx, serial, 15*time.Second, maxAgentJSONBytes, "processes")
		if fallbackErr != nil {
			return nil, err
		}
		raw = out
	}
	var snap AgentProcessSnapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		return nil, fmt.Errorf("decode processes: %w", err)
	}
	if snap.Processes == nil {
		snap.Processes = []AgentProcessEntry{}
	}
	return &snap, nil
}

func (c *Client) AgentDisplays(ctx context.Context, serial string) ([]AgentDisplayInfo, error) {
	raw, err := c.AgentCall(ctx, serial, "displays", nil)
	if err != nil {
		out, fallbackErr := c.runAgentCommand(ctx, serial, 10*time.Second, 256<<10, "displays")
		if fallbackErr != nil {
			return nil, err
		}
		raw = out
	}
	var payload struct {
		Displays []AgentDisplayInfo `json:"displays"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, fmt.Errorf("decode displays: %w", err)
	}
	if payload.Displays == nil {
		return []AgentDisplayInfo{}, nil
	}
	return payload.Displays, nil
}
