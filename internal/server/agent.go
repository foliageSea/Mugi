package server

import (
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"mugi/internal/adb"
)

type agentBackend interface {
	AgentApps(ctx context.Context, serial string) ([]adb.AgentApp, error)
	AgentAppIconsBatch(ctx context.Context, serial string, pkgs []string) (map[string][]byte, error)
	AgentAppDetails(ctx context.Context, serial, pkg string) (*adb.AgentAppDetails, error)
	AgentSearchFiles(ctx context.Context, serial, remotePath, query string, limit int) (*adb.AgentFileSearchResult, error)
	AgentThumbnail(ctx context.Context, serial, remotePath string, size int) (*adb.AgentThumbnail, error)
	AgentMediaScan(ctx context.Context, serial, remotePath string) (*adb.AgentMediaScanResult, error)
}

func (s *Server) agentBackend(c *gin.Context) (agentBackend, bool) {
	b, ok := s.backend.(agentBackend)
	if !ok {
		fail(c, http.StatusNotImplemented, errors.New("当前后端不支持设备 Agent 扩展"))
	}
	return b, ok
}

func (s *Server) agentApps(c *gin.Context) {
	b, ok := s.agentBackend(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
	defer cancel()
	apps, err := b.AgentApps(ctx, c.Param("serial"))
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"apps": apps})
}

func (s *Server) agentAppIconsBatch(c *gin.Context) {
	b, ok := s.agentBackend(c)
	if !ok {
		return
	}
	var req struct {
		Packages []string `json:"packages" binding:"required"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10)
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	if len(req.Packages) == 0 || len(req.Packages) > 64 {
		fail(c, http.StatusBadRequest, errors.New("packages must contain between 1 and 64 items"))
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
	defer cancel()
	rawIcons, err := b.AgentAppIconsBatch(ctx, c.Param("serial"), req.Packages)
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	encoded := make(map[string]string, len(rawIcons))
	for pkg, data := range rawIcons {
		encoded[pkg] = base64.StdEncoding.EncodeToString(data)
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"icons": encoded})
}

func (s *Server) agentAppDetails(c *gin.Context) {
	b, ok := s.agentBackend(c)
	if !ok {
		return
	}
	pkg := c.Param("package")
	if !adb.ValidPackage(pkg) && pkg != "android" {
		fail(c, http.StatusBadRequest, errors.New("无效的应用包名"))
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()
	details, err := b.AgentAppDetails(ctx, c.Param("serial"), pkg)
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, details)
}

func (s *Server) searchFiles(c *gin.Context) {
	b, ok := s.agentBackend(c)
	if !ok {
		return
	}
	rp, err := sanitizeRemotePath(c.DefaultQuery("path", storageRoot))
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	query := strings.TrimSpace(c.Query("q"))
	if query == "" || len(query) > 200 {
		fail(c, http.StatusBadRequest, errors.New("请输入有效的搜索关键词"))
		return
	}
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "100"))
	ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
	defer cancel()
	result, err := b.AgentSearchFiles(ctx, c.Param("serial"), rp, query, limit)
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, result)
}

func (s *Server) fileThumbnail(c *gin.Context) {
	b, ok := s.agentBackend(c)
	if !ok {
		return
	}
	rp, err := sanitizeRemotePath(c.Query("path"))
	if err != nil || rp == storageRoot {
		fail(c, http.StatusBadRequest, errors.New("无效的文件路径"))
		return
	}
	size, _ := strconv.Atoi(c.DefaultQuery("size", "160"))
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	thumb, err := b.AgentThumbnail(ctx, c.Param("serial"), rp, size)
	if err != nil {
		c.Header("Cache-Control", "no-store")
		c.Status(http.StatusNotFound)
		return
	}
	c.Header("Cache-Control", "private, max-age=300")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, thumb.ContentType, thumb.Data)
}

func (s *Server) mediaScanFile(c *gin.Context) {
	b, ok := s.agentBackend(c)
	if !ok {
		return
	}
	var req filePathRequest
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4096)
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	rp, err := sanitizeRemotePath(req.Path)
	if err != nil || rp == storageRoot {
		fail(c, http.StatusBadRequest, errors.New("无效的文件路径"))
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	result, err := b.AgentMediaScan(ctx, c.Param("serial"), rp)
	if err != nil {
		fail(c, http.StatusBadGateway, err)
		return
	}
	c.JSON(http.StatusOK, result)
}
