package adb

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"mugi/internal/hostexec"
)

// AgentEvent is one pushed event frame emitted by dev.mugi.agent.Main daemon.
type AgentEvent struct {
	Event string          `json:"event"`
	TS    int64           `json:"ts"`
	Data  json.RawMessage `json:"data"`
}

type AgentVolumeStream struct {
	Level int `json:"level"`
	Min   int `json:"min"`
	Max   int `json:"max"`
}

type AgentBluetoothDevice struct {
	Name    string `json:"name"`
	Address string `json:"address"`
	Battery *int   `json:"battery,omitempty"`
}

type AgentDisplayBrightness struct {
	Level float64 `json:"level"`
	Min   float64 `json:"min"`
	Max   float64 `json:"max"`
}

type AgentControlState struct {
	SDK         int  `json:"sdk"`
	Unlocked    bool `json:"unlocked"`
	Interactive bool `json:"interactive"`
	Airplane    bool `json:"airplane"`
	RingerMode  string `json:"ringerMode"`
	NightMode   string `json:"nightMode"`
	Battery     struct {
		Percent     *int     `json:"percent"`
		Charging    bool     `json:"charging"`
		Status      string   `json:"status"`
		Power       string   `json:"power"`
		Temperature *float64 `json:"temperature,omitempty"`
		VoltageMv   *int     `json:"voltageMv,omitempty"`
		CurrentMa   *int     `json:"currentMa,omitempty"`
	} `json:"battery"`
	Wifi struct {
		Enabled   *bool  `json:"enabled"`
		Connected *bool  `json:"connected"`
		SSID      string `json:"ssid,omitempty"`
		RSSI      *int   `json:"rssi,omitempty"`
	} `json:"wifi"`
	Bluetooth struct {
		Enabled          *bool                  `json:"enabled"`
		ConnectedDevices []AgentBluetoothDevice `json:"connectedDevices"`
	} `json:"bluetooth"`
	Brightness struct {
		Level   *int                    `json:"level"`
		Auto    *bool                   `json:"auto"`
		Display *AgentDisplayBrightness `json:"display,omitempty"`
	} `json:"brightness"`
	Volumes map[string]AgentVolumeStream `json:"volumes"`
}

type agentRPCResult struct {
	data json.RawMessage
	err  error
}

type agentWireFrame struct {
	Type         string          `json:"type"`
	ID           string          `json:"id"`
	OK           bool            `json:"ok"`
	Error        string          `json:"error"`
	Data         json.RawMessage `json:"data"`
	Event        string          `json:"event"`
	TS           int64           `json:"ts"`
	Version      int             `json:"version"`
	SDK          int             `json:"sdk"`
	Capabilities []string        `json:"capabilities"`
}

// AgentDaemon manages one warm dev.mugi.agent.Main daemon process over stdio NDJSON.
type AgentDaemon struct {
	cmd       *exec.Cmd
	stdin     io.WriteCloser
	writeMu   sync.Mutex
	mu        sync.Mutex
	pending   map[string]chan agentRPCResult
	subs      map[int]chan AgentEvent
	nextSubID int
	reqSeq    atomic.Uint64
	ready     chan error
	done      chan struct{}
	closed    bool
	closeOnce sync.Once
	onExit    func()
}

func startAgentDaemon(ctx context.Context, cmd *exec.Cmd, onExit func()) (*AgentDaemon, error) {
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, err
	}
	var stderr limitedAppIconBuffer
	stderr.limit = 16 << 10
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	d := &AgentDaemon{
		cmd:     cmd,
		stdin:   stdin,
		pending: make(map[string]chan agentRPCResult),
		subs:    make(map[int]chan AgentEvent),
		ready:   make(chan error, 1),
		done:    make(chan struct{}),
		onExit:  onExit,
	}
	go d.readLoop(stdout, &stderr)

	readyTimer := time.NewTimer(10 * time.Second)
	defer readyTimer.Stop()
	select {
	case err := <-d.ready:
		if err != nil {
			d.Close()
			return nil, err
		}
		return d, nil
	case <-ctx.Done():
		d.Close()
		return nil, ctx.Err()
	case <-readyTimer.C:
		d.Close()
		return nil, errors.New("agent daemon ready timeout")
	}
}

func (d *AgentDaemon) readLoop(stdout io.Reader, stderr *limitedAppIconBuffer) {
	readySent := false
	signalReady := func(err error) {
		if readySent {
			return
		}
		readySent = true
		d.ready <- err
	}

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64<<10), 4<<20)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var frame agentWireFrame
		if err := json.Unmarshal([]byte(line), &frame); err != nil {
			continue
		}
		switch frame.Type {
		case "ready":
			signalReady(nil)
		case "response":
			d.mu.Lock()
			ch := d.pending[frame.ID]
			delete(d.pending, frame.ID)
			d.mu.Unlock()
			if ch != nil {
				if frame.OK {
					ch <- agentRPCResult{data: frame.Data}
				} else {
					ch <- agentRPCResult{err: errors.New(frame.Error)}
				}
			}
		case "event":
			evt := AgentEvent{Event: frame.Event, TS: frame.TS, Data: frame.Data}
			d.mu.Lock()
			for _, sub := range d.subs {
				select {
				case sub <- evt:
				default:
					// Drop oldest backpressure frame rather than stalling the reader.
				}
			}
			d.mu.Unlock()
		}
	}

	_ = d.cmd.Wait()
	msg := strings.TrimSpace(stderr.data.String())
	if msg == "" {
		msg = "agent daemon exited"
	}
	signalReady(errors.New(msg))

	d.mu.Lock()
	d.closed = true
	for id, ch := range d.pending {
		ch <- agentRPCResult{err: errors.New(msg)}
		delete(d.pending, id)
	}
	for id, sub := range d.subs {
		close(sub)
		delete(d.subs, id)
	}
	d.mu.Unlock()
	close(d.done)
	if d.onExit != nil {
		d.onExit()
	}
}

func (d *AgentDaemon) Call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	id := strconv.FormatUint(d.reqSeq.Add(1), 10)
	ch := make(chan agentRPCResult, 1)
	d.mu.Lock()
	if d.closed {
		d.mu.Unlock()
		return nil, errors.New("agent daemon closed")
	}
	d.pending[id] = ch
	d.mu.Unlock()

	payload, err := json.Marshal(struct {
		ID     string `json:"id"`
		Method string `json:"method"`
		Params any    `json:"params,omitempty"`
	}{ID: id, Method: method, Params: params})
	if err != nil {
		d.mu.Lock()
		delete(d.pending, id)
		d.mu.Unlock()
		return nil, err
	}
	payload = append(payload, '\n')

	d.writeMu.Lock()
	_, writeErr := d.stdin.Write(payload)
	d.writeMu.Unlock()
	if writeErr != nil {
		d.mu.Lock()
		delete(d.pending, id)
		d.mu.Unlock()
		return nil, writeErr
	}

	select {
	case res := <-ch:
		return res.data, res.err
	case <-ctx.Done():
		d.mu.Lock()
		delete(d.pending, id)
		d.mu.Unlock()
		return nil, ctx.Err()
	case <-d.done:
		return nil, errors.New("agent daemon closed")
	}
}

func (d *AgentDaemon) Subscribe() (<-chan AgentEvent, func(), error) {
	ch := make(chan AgentEvent, 32)
	d.mu.Lock()
	if d.closed {
		d.mu.Unlock()
		return nil, nil, errors.New("agent daemon closed")
	}
	id := d.nextSubID
	d.nextSubID++
	d.subs[id] = ch
	d.mu.Unlock()

	cancel := func() {
		d.mu.Lock()
		if sub, ok := d.subs[id]; ok {
			delete(d.subs, id)
			close(sub)
		}
		d.mu.Unlock()
	}
	return ch, cancel, nil
}

func (d *AgentDaemon) Close() {
	d.closeOnce.Do(func() {
		d.writeMu.Lock()
		_, _ = d.stdin.Write([]byte(`{"id":"0","method":"shutdown"}` + "\n"))
		_ = d.stdin.Close()
		d.writeMu.Unlock()
		if d.cmd.Process != nil {
			select {
			case <-d.done:
			case <-time.After(300 * time.Millisecond):
				_ = d.cmd.Process.Kill()
			}
		}
	})
}

func (c *Client) getOrStartAgentDaemon(ctx context.Context, serial string) (*AgentDaemon, error) {
	c.daemonsMu.Lock()
	if c.daemons != nil {
		if existing := c.daemons[serial]; existing != nil {
			select {
			case <-existing.done:
				delete(c.daemons, serial)
			default:
				c.daemonsMu.Unlock()
				return existing, nil
			}
		}
	}
	c.daemonsMu.Unlock()

	if err := c.ensureAppIconDex(ctx, serial); err != nil {
		return nil, err
	}
	cmd := hostexec.Command(c.Bin, "-s", serial, "shell", "-T", AgentCommand(appIconRemote, "daemon"))
	var created *AgentDaemon
	var err error
	created, err = startAgentDaemon(ctx, cmd, func() {
		c.daemonsMu.Lock()
		if c.daemons != nil && c.daemons[serial] == created {
			delete(c.daemons, serial)
		}
		c.daemonsMu.Unlock()
	})
	if err != nil {
		return nil, err
	}

	c.daemonsMu.Lock()
	if c.daemons == nil {
		c.daemons = make(map[string]*AgentDaemon)
	}
	if existing := c.daemons[serial]; existing != nil {
		select {
		case <-existing.done:
		default:
			c.daemonsMu.Unlock()
			created.Close()
			return existing, nil
		}
	}
	c.daemons[serial] = created
	c.daemonsMu.Unlock()
	return created, nil
}

// CloseAgent stops any running agent daemon for a single device serial.
func (c *Client) CloseAgent(serial string) {
	c.daemonsMu.Lock()
	d := c.daemons[serial]
	delete(c.daemons, serial)
	c.daemonsMu.Unlock()
	if d != nil {
		d.Close()
	}
}

// CloseAllAgents stops all running agent daemons (e.g. before adb kill-server).
func (c *Client) CloseAllAgents() {
	c.daemonsMu.Lock()
	all := c.daemons
	c.daemons = nil
	c.daemonsMu.Unlock()
	for _, d := range all {
		d.Close()
	}
}

// AgentCall sends an RPC request to the warm device daemon.
func (c *Client) AgentCall(ctx context.Context, serial, method string, params any) (json.RawMessage, error) {
	d, err := c.getOrStartAgentDaemon(ctx, serial)
	if err != nil {
		return nil, err
	}
	return d.Call(ctx, method, params)
}

// SubscribeAgentEvents subscribes to real-time pushed events from the device daemon.
func (c *Client) SubscribeAgentEvents(ctx context.Context, serial string) (<-chan AgentEvent, func(), error) {
	d, err := c.getOrStartAgentDaemon(ctx, serial)
	if err != nil {
		return nil, nil, err
	}
	return d.Subscribe()
}

func (c *Client) AgentControlState(ctx context.Context, serial string) (*AgentControlState, error) {
	raw, err := c.AgentCall(ctx, serial, "control-state", nil)
	if err != nil {
		out, fallbackErr := c.runAgentCommand(ctx, serial, 10*time.Second, 256<<10, "control-state")
		if fallbackErr != nil {
			return nil, err
		}
		raw = out
	}
	var state AgentControlState
	if err := json.Unmarshal(raw, &state); err != nil {
		return nil, fmt.Errorf("decode control state: %w", err)
	}
	return &state, nil
}

func validAgentControlAction(action string) bool {
	switch action {
	case "home", "back", "recents", "wake", "sleep", "power",
		"volume-up", "volume-down", "mute", "media-volume",
		"brightness", "display-brightness", "auto-brightness",
		"wifi", "bluetooth", "airplane",
		"rotation", "auto-rotation", "stay-awake",
		"settings", "wifi-settings", "bluetooth-settings":
		return true
	default:
		return false
	}
}

func (c *Client) AgentControlAction(ctx context.Context, serial, action, value string) (*AgentControlState, error) {
	if !validAgentControlAction(action) {
		return nil, errors.New("不支持的设备控制操作")
	}
	if _, err := OperationCommand(action, value); err != nil {
		return nil, err
	}
	raw, err := c.AgentCall(ctx, serial, "control-action", map[string]any{
		"action": action,
		"value":  value,
	})
	if err != nil {
		args := []string{action}
		if value != "" {
			args = append(args, value)
		}
		out, fallbackErr := c.runAgentCommand(ctx, serial, 10*time.Second, 256<<10, "control-action", args...)
		if fallbackErr != nil {
			return nil, err
		}
		raw = out
	}
	var payload struct {
		OK    bool              `json:"ok"`
		State AgentControlState `json:"state"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, fmt.Errorf("decode control action: %w", err)
	}
	return &payload.State, nil
}

func (c *Client) AgentSetStreamVolume(ctx context.Context, serial, stream string, value int) (*AgentVolumeStream, error) {
	switch stream {
	case "music", "media", "ring", "notification", "alarm", "voiceCall", "call":
	default:
		return nil, errors.New("不支持的音量通道")
	}
	if value < 0 || value > 255 {
		return nil, errors.New("音量值无效")
	}
	raw, err := c.AgentCall(ctx, serial, "set-stream-volume", map[string]any{
		"stream": stream,
		"value":  value,
	})
	if err != nil {
		out, fallbackErr := c.runAgentCommand(ctx, serial, 10*time.Second, 64<<10, "set-stream-volume", stream, strconv.Itoa(value))
		if fallbackErr != nil {
			return nil, err
		}
		raw = out
	}
	var res AgentVolumeStream
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, fmt.Errorf("decode stream volume: %w", err)
	}
	return &res, nil
}

func (c *Client) AgentSetRingerMode(ctx context.Context, serial, mode string) (string, error) {
	switch mode {
	case "normal", "vibrate", "silent":
	default:
		return "", errors.New("不支持的响铃模式")
	}
	raw, err := c.AgentCall(ctx, serial, "set-ringer-mode", map[string]any{"mode": mode})
	if err != nil {
		out, fallbackErr := c.runAgentCommand(ctx, serial, 10*time.Second, 64<<10, "set-ringer-mode", mode)
		if fallbackErr != nil {
			return "", err
		}
		raw = out
	}
	var res struct {
		RingerMode string `json:"ringerMode"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return "", err
	}
	return res.RingerMode, nil
}

func (c *Client) AgentSetNightMode(ctx context.Context, serial, mode string) (string, error) {
	switch mode {
	case "auto", "yes", "no":
	default:
		return "", errors.New("不支持的深色模式选项")
	}
	raw, err := c.AgentCall(ctx, serial, "set-night-mode", map[string]any{"mode": mode})
	if err != nil {
		out, fallbackErr := c.runAgentCommand(ctx, serial, 10*time.Second, 64<<10, "set-night-mode", mode)
		if fallbackErr != nil {
			return "", err
		}
		raw = out
	}
	var res struct {
		NightMode string `json:"nightMode"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return "", err
	}
	return res.NightMode, nil
}

func (c *Client) AgentGetClipboard(ctx context.Context, serial string) (string, error) {
	raw, err := c.AgentCall(ctx, serial, "clipboard-get", nil)
	if err != nil {
		out, fallbackErr := c.runAgentCommand(ctx, serial, 10*time.Second, 1<<20, "clipboard-get")
		if fallbackErr != nil {
			return "", err
		}
		raw = out
	}
	var res struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return "", err
	}
	return res.Text, nil
}

func (c *Client) AgentSetClipboard(ctx context.Context, serial, text string) error {
	if len(text) > 512<<10 {
		return errors.New("剪贴板文本过大")
	}
	_, err := c.AgentCall(ctx, serial, "clipboard-set", map[string]any{"text": text})
	if err != nil {
		if _, fallbackErr := c.runAgentCommand(ctx, serial, 10*time.Second, 64<<10, "clipboard-set", text); fallbackErr != nil {
			return err
		}
	}
	return nil
}
