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

func (b *AdbBackend) AgentControlState(ctx context.Context, serial string) (*adb.AgentControlState, error) {
	return b.Adb.AgentControlState(ctx, serial)
}

func (b *AdbBackend) AgentControlAction(ctx context.Context, serial, action, value string) (*adb.AgentControlState, error) {
	return b.Adb.AgentControlAction(ctx, serial, action, value)
}

func (b *AdbBackend) AgentSetStreamVolume(ctx context.Context, serial, stream string, value int) (*adb.AgentVolumeStream, error) {
	return b.Adb.AgentSetStreamVolume(ctx, serial, stream, value)
}

func (b *AdbBackend) AgentSetRingerMode(ctx context.Context, serial, mode string) (string, error) {
	return b.Adb.AgentSetRingerMode(ctx, serial, mode)
}

func (b *AdbBackend) AgentSetNightMode(ctx context.Context, serial, mode string) (string, error) {
	return b.Adb.AgentSetNightMode(ctx, serial, mode)
}

func (b *AdbBackend) AgentGetClipboard(ctx context.Context, serial string) (string, error) {
	return b.Adb.AgentGetClipboard(ctx, serial)
}

func (b *AdbBackend) AgentSetClipboard(ctx context.Context, serial, text string) error {
	return b.Adb.AgentSetClipboard(ctx, serial, text)
}

func (b *AdbBackend) SubscribeAgentEvents(ctx context.Context, serial string) (<-chan adb.AgentEvent, func(), error) {
	return b.Adb.SubscribeAgentEvents(ctx, serial)
}

func (b *AdbBackend) AgentUiHierarchy(ctx context.Context, serial string) (*adb.AgentUiHierarchy, error) {
	return b.Adb.AgentUiHierarchy(ctx, serial)
}

func (b *AdbBackend) AgentProcesses(ctx context.Context, serial string) (*adb.AgentProcessSnapshot, error) {
	return b.Adb.AgentProcesses(ctx, serial)
}

func (b *AdbBackend) AgentDisplays(ctx context.Context, serial string) ([]adb.AgentDisplayInfo, error) {
	return b.Adb.AgentDisplays(ctx, serial)
}
