package adb

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"mugi/internal/hostexec"
)

const (
	maxAgentJSONBytes      = 16 << 20
	maxAgentThumbnailBytes = 512 << 10
	maxBatchIconPackages   = 64
)

// AgentApp is structured package metadata returned by dev.mugi.agent.Main apps-list.
type AgentApp struct {
	Package          string `json:"package"`
	Name             string `json:"name"`
	System           bool   `json:"system"`
	Disabled         bool   `json:"disabled"`
	Launchable       bool   `json:"launchable"`
	VersionName      string `json:"versionName,omitempty"`
	VersionCode      int64  `json:"versionCode,omitempty"`
	TargetSdk        int    `json:"targetSdk,omitempty"`
	MinSdk           int    `json:"minSdk,omitempty"`
	FirstInstallTime int64  `json:"firstInstallTime,omitempty"`
	LastUpdateTime   int64  `json:"lastUpdateTime,omitempty"`
	ApkSize          int64  `json:"apkSize,omitempty"`
	SplitCount       int    `json:"splitCount,omitempty"`
	CodePath         string `json:"codePath,omitempty"`
	IconURL          string `json:"iconUrl,omitempty"`
}

type AgentApkEntry struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
}

type AgentPermission struct {
	Name    string `json:"name"`
	Granted bool   `json:"granted"`
}

type AgentComponent struct {
	Name      string `json:"name"`
	Exported  bool   `json:"exported"`
	Enabled   bool   `json:"enabled"`
	Authority string `json:"authority,omitempty"`
}

type AgentAppDetails struct {
	Package          string            `json:"package"`
	Name             string            `json:"name"`
	System           bool              `json:"system"`
	Disabled         bool              `json:"disabled"`
	Launchable       bool              `json:"launchable"`
	VersionName      string            `json:"versionName"`
	VersionCode      int64             `json:"versionCode"`
	TargetSdk        int               `json:"targetSdk"`
	MinSdk           int               `json:"minSdk,omitempty"`
	UID              int               `json:"uid"`
	Installer        string            `json:"installer"`
	DataDir          string            `json:"dataDir"`
	FirstInstallTime int64             `json:"firstInstallTime"`
	LastUpdateTime   int64             `json:"lastUpdateTime"`
	ApkSize          int64             `json:"apkSize"`
	ApkPaths         []AgentApkEntry   `json:"apkPaths"`
	Permissions      []AgentPermission `json:"permissions"`
	Activities       []AgentComponent  `json:"activities"`
	Services         []AgentComponent  `json:"services"`
	Receivers        []AgentComponent  `json:"receivers"`
	Providers        []AgentComponent  `json:"providers"`
}

type AgentFileSearchEntry struct {
	Path  string `json:"path"`
	Name  string `json:"name"`
	Size  int64  `json:"size"`
	IsDir bool   `json:"isDir"`
	Mtime int64  `json:"mtime"`
	Mime  string `json:"mime,omitempty"`
}

type AgentFileSearchResult struct {
	Path      string                 `json:"path"`
	Query     string                 `json:"query"`
	Truncated bool                   `json:"truncated"`
	Results   []AgentFileSearchEntry `json:"results"`
}

type AgentThumbnail struct {
	Data        []byte
	ContentType string
}

type AgentMediaScanResult struct {
	OK   bool   `json:"ok"`
	Path string `json:"path"`
	URI  string `json:"uri,omitempty"`
}

// AgentCommand builds the shell invocation for dev.mugi.agent.Main.
func AgentCommand(dexPath, subcommand string, args ...string) string {
	var b strings.Builder
	b.WriteString("CLASSPATH=")
	b.WriteString(dexPath)
	b.WriteString(" app_process /system/bin dev.mugi.agent.Main ")
	b.WriteString(shellQuote(subcommand))
	for _, arg := range args {
		b.WriteByte(' ')
		b.WriteString(shellQuote(arg))
	}
	return b.String()
}

func (c *Client) runAgentCommand(ctx context.Context, serial string, timeout time.Duration, limit int, subcommand string, args ...string) ([]byte, error) {
	if err := c.ensureAppIconDex(ctx, serial); err != nil {
		return nil, err
	}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := hostexec.CommandContext(runCtx, c.Bin, "-s", serial, "shell", "-T", AgentCommand(appIconRemote, subcommand, args...))
	out := limitedAppIconBuffer{limit: limit}
	var stderr bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return nil, fmt.Errorf("agent %s: %s", subcommand, msg)
		}
		return nil, fmt.Errorf("agent %s: %w", subcommand, err)
	}
	if out.overflow {
		return nil, fmt.Errorf("agent %s output too large", subcommand)
	}
	return out.data.Bytes(), nil
}

func (c *Client) AgentApps(ctx context.Context, serial string) ([]AgentApp, error) {
	out, err := c.runAgentCommand(ctx, serial, 30*time.Second, maxAgentJSONBytes, "apps-list")
	if err != nil {
		return nil, err
	}
	var payload struct {
		Apps []AgentApp `json:"apps"`
	}
	if err := json.Unmarshal(out, &payload); err != nil {
		return nil, fmt.Errorf("decode agent apps: %w", err)
	}
	return payload.Apps, nil
}

func (c *Client) AgentAppIconsBatch(ctx context.Context, serial string, pkgs []string) (map[string][]byte, error) {
	clean := make([]string, 0, len(pkgs))
	seen := make(map[string]struct{}, len(pkgs))
	for _, pkg := range pkgs {
		if len(clean) >= maxBatchIconPackages {
			break
		}
		if len(pkg) > 255 || !appIconPackage.MatchString(pkg) {
			continue
		}
		if _, dup := seen[pkg]; dup {
			continue
		}
		seen[pkg] = struct{}{}
		clean = append(clean, pkg)
	}
	if len(clean) == 0 {
		return map[string][]byte{}, nil
	}
	out, err := c.runAgentCommand(ctx, serial, 30*time.Second, maxAgentJSONBytes, "app-icons-batch", clean...)
	if err != nil {
		return nil, err
	}
	var payload struct {
		Icons map[string]string `json:"icons"`
	}
	if err := json.Unmarshal(out, &payload); err != nil {
		return nil, fmt.Errorf("decode batch icons: %w", err)
	}
	icons := make(map[string][]byte, len(payload.Icons))
	for pkg, encoded := range payload.Icons {
		if _, ok := seen[pkg]; !ok {
			continue
		}
		raw, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil || len(raw) == 0 || len(raw) > maxAppIconBytes || !validAppIconPNG(raw) {
			continue
		}
		icons[pkg] = raw
	}
	return icons, nil
}

func (c *Client) AgentAppDetails(ctx context.Context, serial, pkg string) (*AgentAppDetails, error) {
	if len(pkg) > 255 || !appIconPackage.MatchString(pkg) {
		return nil, errors.New("invalid package name")
	}
	out, err := c.runAgentCommand(ctx, serial, 20*time.Second, maxAgentJSONBytes, "app-details", pkg)
	if err != nil {
		return nil, err
	}
	var details AgentAppDetails
	if err := json.Unmarshal(out, &details); err != nil {
		return nil, fmt.Errorf("decode app details: %w", err)
	}
	return &details, nil
}

func (c *Client) AgentListFiles(ctx context.Context, serial, remotePath string) ([]FileInfo, error) {
	out, err := c.runAgentCommand(ctx, serial, 20*time.Second, maxAgentJSONBytes, "files-list", remotePath)
	if err != nil {
		return nil, err
	}
	var payload struct {
		Files []FileInfo `json:"files"`
	}
	if err := json.Unmarshal(out, &payload); err != nil {
		return nil, fmt.Errorf("decode files list: %w", err)
	}
	if payload.Files == nil {
		return []FileInfo{}, nil
	}
	return payload.Files, nil
}

func (c *Client) AgentSearchFiles(ctx context.Context, serial, remotePath, query string, limit int) (*AgentFileSearchResult, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return nil, errors.New("search query is required")
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	out, err := c.runAgentCommand(ctx, serial, 30*time.Second, maxAgentJSONBytes, "files-search", remotePath, query, strconv.Itoa(limit))
	if err != nil {
		return nil, err
	}
	var result AgentFileSearchResult
	if err := json.Unmarshal(out, &result); err != nil {
		return nil, fmt.Errorf("decode files search: %w", err)
	}
	if result.Results == nil {
		result.Results = []AgentFileSearchEntry{}
	}
	return &result, nil
}

func (c *Client) AgentThumbnail(ctx context.Context, serial, remotePath string, size int) (*AgentThumbnail, error) {
	if size <= 0 {
		size = 160
	}
	if size < 32 {
		size = 32
	}
	if size > 320 {
		size = 320
	}
	out, err := c.runAgentCommand(ctx, serial, 15*time.Second, maxAgentThumbnailBytes, "thumbnail", remotePath, strconv.Itoa(size))
	if err != nil {
		return nil, err
	}
	ct, ok := detectThumbnailContentType(out)
	if !ok {
		return nil, errors.New("invalid thumbnail image data")
	}
	return &AgentThumbnail{Data: out, ContentType: ct}, nil
}

func detectThumbnailContentType(data []byte) (string, bool) {
	if len(data) < 16 {
		return "", false
	}
	if bytes.HasPrefix(data, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}) {
		return "image/png", true
	}
	if bytes.HasPrefix(data, []byte{0xff, 0xd8, 0xff}) {
		return "image/jpeg", true
	}
	if len(data) >= 12 && bytes.Equal(data[:4], []byte("RIFF")) && bytes.Equal(data[8:12], []byte("WEBP")) {
		return "image/webp", true
	}
	detected := http.DetectContentType(data)
	if detected == "image/png" || detected == "image/jpeg" || detected == "image/webp" {
		return detected, true
	}
	return "", false
}

func (c *Client) AgentMediaScan(ctx context.Context, serial, remotePath string) (*AgentMediaScanResult, error) {
	out, err := c.runAgentCommand(ctx, serial, 10*time.Second, 64<<10, "media-scan", remotePath)
	if err != nil {
		return nil, err
	}
	var result AgentMediaScanResult
	if err := json.Unmarshal(out, &result); err != nil {
		return nil, fmt.Errorf("decode media scan: %w", err)
	}
	return &result, nil
}
