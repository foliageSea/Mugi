package dev.mugi.agent;

import android.content.Context;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Persistent NDJSON RPC + event push server running inside one warm app_process JVM.
 *
 * Frame types written to stdout (one compact JSON object per line):
 *   {"type":"ready","version":1,"sdk":35,"capabilities":[...]}
 *   {"type":"response","id":"...","ok":true,"data":{...}}
 *   {"type":"response","id":"...","ok":false,"error":"..."}
 *   {"type":"event","event":"state|clipboard","ts":1700000000000,"data":{...}}
 */
public final class DaemonServer {
    private static final long MONITOR_INTERVAL_MS = 2500L;

    private final Object writeLock = new Object();
    private final AtomicBoolean running = new AtomicBoolean(true);

    public void run() throws Exception {
        Context context = ContextBootstrap.foregroundContext();

        JSONObject ready = new JSONObject();
        ready.put("type", "ready");
        ready.put("version", 1);
        ready.put("sdk", Build.VERSION.SDK_INT);
        JSONArray caps = new JSONArray();
        caps.put("apps");
        caps.put("files");
        caps.put("control");
        caps.put("clipboard");
        caps.put("events");
        caps.put("ui");
        caps.put("notifications");
        caps.put("profiler");
        ready.put("capabilities", caps);
        writeLine(ready);

        try {
            UiAgent.startNotificationListener(context, item -> emitEvent("notification", item));
        } catch (Exception | LinkageError ignored) {
            // UiAutomation may already be claimed by another tool; keep daemon running.
        }

        Thread watcher = new Thread(() -> watchLoop(context), "mugi-agent-watcher");
        watcher.setDaemon(true);
        watcher.start();

        try {
            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(System.in, StandardCharsets.UTF_8));
            String line;
            while (running.get() && (line = reader.readLine()) != null) {
                line = line.trim();
                if (line.isEmpty()) {
                    continue;
                }
                handleRequestLine(context, line);
            }
        } finally {
            running.set(false);
            watcher.interrupt();
            UiAgent.disconnect();
        }
    }

    private void handleRequestLine(Context context, String line) {
        String id = "";
        try {
            JSONObject req = new JSONObject(line);
            id = req.optString("id", "");
            String method = req.optString("method", "");
            JSONObject params = req.optJSONObject("params");
            if (params == null) {
                params = new JSONObject();
            }
            if ("shutdown".equals(method)) {
                JSONObject ok = new JSONObject();
                ok.put("ok", true);
                sendResponse(id, true, ok, null);
                running.set(false);
                return;
            }
            Object data = dispatch(context, method, params);
            sendResponse(id, true, data, null);
        } catch (Exception | LinkageError e) {
            sendResponse(id, false, null, e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    private Object dispatch(Context context, String method, JSONObject params) throws Exception {
        switch (method) {
            case "ping": {
                JSONObject pong = new JSONObject();
                pong.put("pong", true);
                pong.put("ts", System.currentTimeMillis());
                return pong;
            }
            case "apps-list":
                return AppInspector.listApps(context);
            case "app-icons-batch": {
                JSONArray arr = params.optJSONArray("packages");
                List<String> pkgs = new ArrayList<>();
                if (arr != null) {
                    for (int i = 0; i < arr.length(); i++) {
                        String pkg = arr.optString(i, "");
                        if (!pkg.isEmpty()) {
                            pkgs.add(pkg);
                        }
                    }
                }
                int size = params.optInt("size", AppInspector.DEFAULT_ICON_SIZE);
                return AppInspector.batchIcons(context, pkgs, size);
            }
            case "app-details":
                return AppInspector.appDetails(context, params.optString("package", ""));
            case "files-list":
                return FileAgent.listFiles(params.optString("path", "/sdcard/Download"));
            case "files-search":
                return FileAgent.searchFiles(
                        params.optString("path", "/sdcard"),
                        params.optString("query", ""),
                        params.optInt("limit", 100));
            case "media-scan":
                return FileAgent.mediaScan(context, params.optString("path", ""));
            case "control-state":
                return DeviceAgent.controlState(context);
            case "control-action":
                return DeviceAgent.controlAction(
                        context,
                        params.optString("action", ""),
                        params.optString("value", ""));
            case "set-stream-volume":
                return DeviceAgent.setStreamVolume(
                        context,
                        params.optString("stream", "music"),
                        params.optInt("value", 0));
            case "set-ringer-mode":
                return DeviceAgent.setRingerMode(context, params.optString("mode", ""));
            case "set-night-mode":
                return DeviceAgent.setNightMode(context, params.optString("mode", ""));
            case "clipboard-get":
                return DeviceAgent.getClipboard(context);
            case "clipboard-set":
                return DeviceAgent.setClipboard(context, params.optString("text", ""));
            case "ui-hierarchy":
                return UiAgent.dumpHierarchy(context);
            case "processes":
                return ProcessProfiler.listProcesses(context);
            case "displays":
                return UiAgent.listDisplays(context);
            default:
                throw new IllegalArgumentException("unknown method: " + method);
        }
    }

    private void watchLoop(Context context) {
        String lastStateJson = null;
        String lastClipboard = null;
        while (running.get()) {
            try {
                JSONObject state = DeviceAgent.controlState(context);
                String serialized = state.toString();
                if (!serialized.equals(lastStateJson)) {
                    lastStateJson = serialized;
                    emitEvent("state", state);
                }
            } catch (Exception | LinkageError ignored) {
                // Transient framework error; retry next cycle.
            }
            try {
                JSONObject clip = DeviceAgent.getClipboard(context);
                String text = clip.optString("text", "");
                if (lastClipboard == null) {
                    lastClipboard = text;
                } else if (!text.equals(lastClipboard)) {
                    lastClipboard = text;
                    emitEvent("clipboard", clip);
                }
            } catch (Exception | LinkageError ignored) {
                // Clipboard access may be restricted on some ROMs.
            }
            try {
                Thread.sleep(MONITOR_INTERVAL_MS);
            } catch (InterruptedException ignored) {
                break;
            }
        }
    }

    void emitEvent(String eventName, JSONObject data) {
        try {
            JSONObject frame = new JSONObject();
            frame.put("type", "event");
            frame.put("event", eventName);
            frame.put("ts", System.currentTimeMillis());
            frame.put("data", data);
            writeLine(frame);
        } catch (Exception ignored) {
            // Stop silently if pipe broke.
        }
    }

    private void sendResponse(String id, boolean ok, Object data, String error) {
        try {
            JSONObject frame = new JSONObject();
            frame.put("type", "response");
            frame.put("id", id);
            frame.put("ok", ok);
            if (ok) {
                frame.put("data", data != null ? data : new JSONObject());
            } else {
                frame.put("error", error != null ? error : "unknown error");
            }
            writeLine(frame);
        } catch (Exception ignored) {
            running.set(false);
        }
    }

    private void writeLine(JSONObject obj) {
        byte[] bytes = (obj.toString() + "\n").getBytes(StandardCharsets.UTF_8);
        synchronized (writeLock) {
            try {
                System.out.write(bytes);
                System.out.flush();
                if (System.out.checkError()) {
                    running.set(false);
                }
            } catch (Exception e) {
                running.set(false);
            }
        }
    }
}
