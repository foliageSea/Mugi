# Android Mugi Agent DEX

mugi embeds the checked-in [raw DEX](../assets/mugi-agent.dex) in Go and imports the same artifact in Vite. Normal mugi builds do not need the Android SDK.

## Rebuild

Install JDK 17 and the Android SDK packages `platforms;android-35` and
`build-tools;35.0.0`. Set `ANDROID_HOME` (or `ANDROID_SDK_ROOT`) to that SDK and
put `java` and `javac` on your PATH. From the repository root, run:

```sh
./internal/adb/agent/build.sh
```

Include the regenerated [DEX](../assets/mugi-agent.dex) with source changes. The
script invokes D8 directly (minimum API 23) and writes a raw DEX, not a ZIP or APK.

## Device protocol

Copy the DEX to a shell-readable temporary path under `/data/local/tmp` and make
it read-only (`chmod 444`) before executing it. No APK installation or root access
is needed. Run over a binary-safe shell with no PTY (e.g. `adb shell -T`):

### Unified Agent (`dev.mugi.agent.Main`)

```sh
CLASSPATH=/data/local/tmp/mugi/mugi-agent-<sha256>.dex app_process /system/bin dev.mugi.agent.Main <subcommand> [args...]
```

Supported subcommands:
- `daemon`: persistent stdin/stdout NDJSON RPC + real-time event stream (`state`, `clipboard`, `notification`) running inside one warm JVM.
- `apps-list`: JSON list of all installed packages for the foreground user with localized labels, versions, SDK levels, install timestamps, APK sizes, and split counts.
- `app-icons-batch <pkg1> [pkg2 ...]`: renders up to 64 icons in one ART process and outputs JSON `{ "icons": { "<pkg>": "<base64-png>" } }`.
- `app-details <pkg>`: structured package metadata, APK paths & sizes, runtime permissions with granted state, and exported components.
- `files-list <path>`: structured directory listing under `/sdcard`.
- `files-search <path> <query> [limit]`: recursive search under `/sdcard`.
- `thumbnail <path> [size]`: on-device thumbnail bytes (JPEG/PNG) for images, videos, and APKs.
- `media-scan <path>`: invokes Android `MediaScannerConnection` so newly uploaded media shows up in Gallery immediately.
- `control-state`: structured device control state (battery, unlock, Wi-Fi SSID, connected Bluetooth devices & battery, brightness & float `BrightnessInfo`, multi-stream volumes, ringer mode, night mode).
- `control-action <action> [value]`: fast in-process control action (`home`, `back`, `recents`, `wake`, `sleep`, `power`, `volume-up`, `volume-down`, `mute`, `media-volume`, `brightness`, `display-brightness`, `auto-brightness`, `wifi`, `bluetooth`, `airplane`, `rotation`, `auto-rotation`, `stay-awake`, `settings`, `wifi-settings`, `bluetooth-settings`) returning the refreshed `control-state` snapshot in one RPC.
- `set-stream-volume <stream> <value>`: adjusts `music`, `ring`, `notification`, `alarm`, or `voiceCall` stream volume.
- `set-ringer-mode <normal|vibrate|silent>`: changes device ringer mode.
- `set-night-mode <auto|yes|no>`: switches Android UI night mode.
- `clipboard-get` / `clipboard-set <text>`: reads or writes primary device clipboard independently of scrcpy.
- `ui-hierarchy`: dumps active window `AccessibilityNodeInfo` tree with screen bounds and attributes via `UiAutomation`.
- `processes`: per-app running process snapshot with PSS/RSS memory, thread counts, and importance.
- `displays`: active physical and virtual display metadata.

### Legacy Single-Icon Entry (`dev.mugi.icons.Main`)

```sh
CLASSPATH=/data/local/tmp/mugi/mugi-agent-<sha256>.dex app_process /system/bin dev.mugi.icons.Main com.android.settings
```

Pass exactly one Android package ID. On success, stdout is a 96 × 96 PNG and the exit status is 0.
