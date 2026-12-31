package adb

import (
	"strings"
	"testing"
)

func TestAgentCommandQuoting(t *testing.T) {
	cmd := AgentCommand("/data/local/tmp/mugi/mugi-agent-abc.dex", "files-search", "/sdcard/My Docs", "hello 'world'")
	if !strings.Contains(cmd, "CLASSPATH=/data/local/tmp/mugi/mugi-agent-abc.dex app_process /system/bin dev.mugi.agent.Main 'files-search'") {
		t.Fatalf("unexpected command prefix: %s", cmd)
	}
	if !strings.Contains(cmd, "'/sdcard/My Docs'") {
		t.Fatalf("expected quoted path: %s", cmd)
	}
	if !strings.Contains(cmd, `'hello '"'"'world'"'"''`) {
		t.Fatalf("expected escaped single quotes: %s", cmd)
	}
}

func TestDetectThumbnailContentType(t *testing.T) {
	png := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, make([]byte, 16)...)
	if ct, ok := detectThumbnailContentType(png); !ok || ct != "image/png" {
		t.Fatalf("expected image/png, got %q %v", ct, ok)
	}
	jpeg := append([]byte{0xff, 0xd8, 0xff, 0xe0}, make([]byte, 16)...)
	if ct, ok := detectThumbnailContentType(jpeg); !ok || ct != "image/jpeg" {
		t.Fatalf("expected image/jpeg, got %q %v", ct, ok)
	}
	webp := append([]byte("RIFF\x00\x00\x00\x00WEBP"), make([]byte, 16)...)
	if ct, ok := detectThumbnailContentType(webp); !ok || ct != "image/webp" {
		t.Fatalf("expected image/webp, got %q %v", ct, ok)
	}
	if _, ok := detectThumbnailContentType([]byte("not an image payload at all")); ok {
		t.Fatal("accepted non-image payload")
	}
}
