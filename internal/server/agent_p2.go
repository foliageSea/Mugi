package server

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"mugi/internal/adb"
)

type agentInspectorBackend interface {
	AgentUiHierarchy(ctx context.Context, serial string) (*adb.AgentUiHierarchy, error)
	AgentProcesses(ctx context.Context, serial string) (*adb.AgentProcessSnapshot, error)
	AgentDisplays(ctx context.Context, serial string) ([]adb.AgentDisplayInfo, error)
}

func (s *Server) agentInspectorBackend(c *gin.Context) (agentInspectorBackend, bool) {
	b, ok := s.backend.(agentInspectorBackend)
	if !ok {
		fail(c, http.StatusNotImplemented, errors.New("当前后端不支持视图检查与进程分析"))
	}
	return b, ok
}

func (s *Server) agentUiHierarchy(c *gin.Context) {
	b, ok := s.agentInspectorBackend(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()
	tree, err := b.AgentUiHierarchy(ctx, c.Param("serial"))
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, tree)
}

func (s *Server) agentProcesses(c *gin.Context) {
	b, ok := s.agentInspectorBackend(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	snap, err := b.AgentProcesses(ctx, c.Param("serial"))
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, snap)
}

func (s *Server) agentDisplays(c *gin.Context) {
	b, ok := s.agentInspectorBackend(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	displays, err := b.AgentDisplays(ctx, c.Param("serial"))
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"displays": displays})
}
