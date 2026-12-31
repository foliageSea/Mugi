package server

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"

	"mugi/internal/adb"
)

type agentDaemonBackend interface {
	AgentControlState(ctx context.Context, serial string) (*adb.AgentControlState, error)
	AgentControlAction(ctx context.Context, serial, action, value string) (*adb.AgentControlState, error)
	AgentSetStreamVolume(ctx context.Context, serial, stream string, value int) (*adb.AgentVolumeStream, error)
	AgentSetRingerMode(ctx context.Context, serial, mode string) (string, error)
	AgentSetNightMode(ctx context.Context, serial, mode string) (string, error)
	AgentGetClipboard(ctx context.Context, serial string) (string, error)
	AgentSetClipboard(ctx context.Context, serial, text string) error
	SubscribeAgentEvents(ctx context.Context, serial string) (<-chan adb.AgentEvent, func(), error)
}

func (s *Server) agentDaemonBackend(c *gin.Context) (agentDaemonBackend, bool) {
	b, ok := s.backend.(agentDaemonBackend)
	if !ok {
		fail(c, http.StatusNotImplemented, errors.New("当前后端不支持常驻设备 Agent"))
	}
	return b, ok
}

func (s *Server) agentControlState(c *gin.Context) {
	b, ok := s.agentDaemonBackend(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 12*time.Second)
	defer cancel()
	state, err := b.AgentControlState(ctx, c.Param("serial"))
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, state)
}

func (s *Server) agentControlAction(c *gin.Context) {
	b, ok := s.agentDaemonBackend(c)
	if !ok {
		return
	}
	var req struct {
		Action string `json:"action" binding:"required"`
		Value  string `json:"value"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4096)
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	if _, err := adb.OperationCommand(req.Action, req.Value); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 12*time.Second)
	defer cancel()
	state, err := b.AgentControlAction(ctx, c.Param("serial"), req.Action, req.Value)
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"ok": true, "state": state})
}

func (s *Server) agentSetVolume(c *gin.Context) {
	b, ok := s.agentDaemonBackend(c)
	if !ok {
		return
	}
	var req struct {
		Stream     string `json:"stream"`
		Value      *int   `json:"value"`
		RingerMode string `json:"ringerMode"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4096)
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	if req.RingerMode != "" {
		mode, err := b.AgentSetRingerMode(ctx, c.Param("serial"), req.RingerMode)
		if err != nil {
			fail(c, http.StatusBadGateway, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"ringerMode": mode})
		return
	}
	if req.Stream == "" || req.Value == nil {
		fail(c, http.StatusBadRequest, errors.New("请提供 stream/value 或 ringerMode"))
		return
	}
	vol, err := b.AgentSetStreamVolume(ctx, c.Param("serial"), req.Stream, *req.Value)
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.JSON(http.StatusOK, vol)
}

func (s *Server) agentSetNightMode(c *gin.Context) {
	b, ok := s.agentDaemonBackend(c)
	if !ok {
		return
	}
	var req struct {
		Mode string `json:"mode" binding:"required"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4096)
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	mode, err := b.AgentSetNightMode(ctx, c.Param("serial"), req.Mode)
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"nightMode": mode})
}

func (s *Server) agentGetClipboard(c *gin.Context) {
	b, ok := s.agentDaemonBackend(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	text, err := b.AgentGetClipboard(ctx, c.Param("serial"))
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"text": text})
}

func (s *Server) agentSetClipboard(c *gin.Context) {
	b, ok := s.agentDaemonBackend(c)
	if !ok {
		return
	}
	var req struct {
		Text string `json:"text"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 600<<10)
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	if err := b.AgentSetClipboard(ctx, c.Param("serial"), req.Text); err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (s *Server) agentEventsWS(c *gin.Context) {
	b, ok := s.agentDaemonBackend(c)
	if !ok {
		return
	}
	ws, err := s.upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(16 << 10)

	subCtx, cancelSub := context.WithTimeout(c.Request.Context(), 12*time.Second)
	events, unsubscribe, err := b.SubscribeAgentEvents(subCtx, c.Param("serial"))
	cancelSub()
	if err != nil {
		_ = ws.WriteJSON(gin.H{"type": "error", "message": err.Error()})
		return
	}
	defer unsubscribe()

	_ = ws.WriteJSON(gin.H{"type": "ready"})

	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			if _, _, err := ws.ReadMessage(); err != nil {
				return
			}
		}
	}()

	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-done:
			return
		case <-ticker.C:
			if ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
				return
			}
		case evt, ok := <-events:
			if !ok {
				return
			}
			_ = ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if ws.WriteJSON(gin.H{
				"type":  "event",
				"event": evt.Event,
				"ts":    evt.TS,
				"data":  evt.Data,
			}) != nil {
				return
			}
		}
	}
}
