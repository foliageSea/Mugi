package scrcpy

import (
	"context"
	"net/url"

	"mugi/internal/adb"
)

func (b *AdbBackend) AgentApps(ctx context.Context, serial string) ([]adb.AgentApp, error) {
	apps, err := b.Adb.AgentApps(ctx, serial)
	if err != nil {
		return nil, err
	}
	if len(apps) > 0 {
		keys := b.Adb.AppIconKeys(serial)
		for i := range apps {
			if key := keys[apps[i].Package]; key != "" {
				apps[i].IconURL = "/api/devices/" + url.PathEscape(serial) + "/apps/" + url.PathEscape(apps[i].Package) + "/icon?v=" + key
			}
		}
	}
	return apps, nil
}

func (b *AdbBackend) AgentAppIconsBatch(ctx context.Context, serial string, pkgs []string) (map[string][]byte, error) {
	return b.Adb.AgentAppIconsBatch(ctx, serial, pkgs)
}

func (b *AdbBackend) AgentAppDetails(ctx context.Context, serial, pkg string) (*adb.AgentAppDetails, error) {
	return b.Adb.AgentAppDetails(ctx, serial, pkg)
}

func (b *AdbBackend) AgentSearchFiles(ctx context.Context, serial, remotePath, query string, limit int) (*adb.AgentFileSearchResult, error) {
	return b.Adb.AgentSearchFiles(ctx, serial, remotePath, query, limit)
}

func (b *AdbBackend) AgentThumbnail(ctx context.Context, serial, remotePath string, size int) (*adb.AgentThumbnail, error) {
	return b.Adb.AgentThumbnail(ctx, serial, remotePath, size)
}

func (b *AdbBackend) AgentMediaScan(ctx context.Context, serial, remotePath string) (*adb.AgentMediaScanResult, error) {
	return b.Adb.AgentMediaScan(ctx, serial, remotePath)
}
