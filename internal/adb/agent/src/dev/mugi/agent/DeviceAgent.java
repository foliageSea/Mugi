package dev.mugi.agent;

import android.app.KeyguardManager;
import android.app.UiModeManager;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.display.DisplayManager;
import android.hardware.input.InputManager;
import android.media.AudioManager;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.Display;
import android.view.InputDevice;
import android.view.InputEvent;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Structured device state, fast hardware control actions, and independent clipboard access. */
public final class DeviceAgent {
    private static final String SHELL_PACKAGE = "com.android.shell";
    private static final int INJECT_INPUT_EVENT_MODE_ASYNC = 0;

    private DeviceAgent() {}

    public static JSONObject controlState(Context context) throws Exception {
        JSONObject result = new JSONObject();
        result.put("sdk", Build.VERSION.SDK_INT);
        result.put("battery", readBattery(context));
        result.put("unlocked", isUnlocked(context));
        result.put("interactive", isInteractive(context));
        result.put("wifi", readWifi(context));
        result.put("bluetooth", readBluetooth(context));
        result.put("airplane", readGlobalInt(context, Settings.Global.AIRPLANE_MODE_ON) == 1);
        result.put("brightness", readBrightness(context));
        result.put("volumes", readVolumes(context));
        result.put("ringerMode", readRingerMode(context));
        result.put("nightMode", readNightMode(context));
        return result;
    }

    /**
     * Executes a fast device control action inside the warm JVM and returns the updated controlState.
     */
    public static JSONObject controlAction(Context context, String action, String value)
            throws Exception {
        String op = action == null ? "" : action.trim();
        String val = value == null ? "" : value.trim();
        switch (op) {
            case "home":
                injectKey(KeyEvent.KEYCODE_HOME);
                break;
            case "back":
                injectKey(KeyEvent.KEYCODE_BACK);
                break;
            case "recents":
                injectKey(KeyEvent.KEYCODE_APP_SWITCH);
                break;
            case "wake":
                injectKey(KeyEvent.KEYCODE_WAKEUP);
                break;
            case "sleep":
                injectKey(KeyEvent.KEYCODE_SLEEP);
                break;
            case "power":
                injectKey(KeyEvent.KEYCODE_POWER);
                break;
            case "volume-up":
                adjustMediaVolume(context, AudioManager.ADJUST_RAISE);
                break;
            case "volume-down":
                adjustMediaVolume(context, AudioManager.ADJUST_LOWER);
                break;
            case "mute":
                injectKey(KeyEvent.KEYCODE_VOLUME_MUTE);
                break;
            case "media-volume":
                setStreamVolume(context, "music", Integer.parseInt(val));
                break;
            case "brightness":
                setLegacyBrightness(context, Integer.parseInt(val));
                break;
            case "display-brightness":
                setDisplayBrightness(context, Integer.parseInt(val));
                break;
            case "auto-brightness":
                setAutoBrightness(context, true);
                break;
            case "wifi":
                setRadio(context, "wifi", parseEnableChoice(val));
                break;
            case "bluetooth":
                setRadio(context, "bluetooth", parseEnableChoice(val));
                break;
            case "airplane":
                setRadio(context, "airplane", parseEnableChoice(val));
                break;
            case "rotation":
                setRotation(context, Integer.parseInt(val));
                break;
            case "auto-rotation":
                setAutoRotation(context, true);
                break;
            case "stay-awake":
                setStayAwake(context, parseBoolChoice(val));
                break;
            case "settings":
                openSettings(context, Settings.ACTION_SETTINGS);
                break;
            case "wifi-settings":
                openSettings(context, Settings.ACTION_WIFI_SETTINGS);
                break;
            case "bluetooth-settings":
                openSettings(context, Settings.ACTION_BLUETOOTH_SETTINGS);
                break;
            default:
                throw new IllegalArgumentException("unsupported control action: " + op);
        }
        JSONObject result = new JSONObject();
        result.put("ok", true);
        result.put("action", op);
        result.put("state", controlState(context));
        return result;
    }

    public static void injectKey(int keyCode) throws Exception {
        long now = SystemClock.uptimeMillis();
        KeyEvent down = new KeyEvent(
                now,
                now,
                KeyEvent.ACTION_DOWN,
                keyCode,
                0,
                0,
                KeyCharacterMap.VIRTUAL_KEYBOARD,
                0,
                0,
                InputDevice.SOURCE_KEYBOARD);
        KeyEvent up = new KeyEvent(
                now,
                now + 15,
                KeyEvent.ACTION_UP,
                keyCode,
                0,
                0,
                KeyCharacterMap.VIRTUAL_KEYBOARD,
                0,
                0,
                InputDevice.SOURCE_KEYBOARD);
        Method getInstance = InputManager.class.getMethod("getInstance");
        Object manager = getInstance.invoke(null);
        Method inject = InputManager.class.getMethod("injectInputEvent", InputEvent.class, int.class);
        Boolean okDown = (Boolean) inject.invoke(manager, down, INJECT_INPUT_EVENT_MODE_ASYNC);
        Boolean okUp = (Boolean) inject.invoke(manager, up, INJECT_INPUT_EVENT_MODE_ASYNC);
        if (!Boolean.TRUE.equals(okDown) || !Boolean.TRUE.equals(okUp)) {
            throw new IllegalStateException("injectInputEvent failed for keycode " + keyCode);
        }
    }

    private static void adjustMediaVolume(Context context, int direction) {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) {
            throw new IllegalStateException("AudioManager unavailable");
        }
        audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, 0);
    }

    private static void setAutoBrightness(Context context, boolean enabled) {
        Settings.System.putInt(
                context.getContentResolver(),
                Settings.System.SCREEN_BRIGHTNESS_MODE,
                enabled
                        ? Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC
                        : Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL);
    }

    private static void setLegacyBrightness(Context context, int value) {
        int clamped = Math.max(0, Math.min(value, 255));
        setAutoBrightness(context, false);
        Settings.System.putInt(
                context.getContentResolver(),
                Settings.System.SCREEN_BRIGHTNESS,
                clamped);
    }

    private static void setDisplayBrightness(Context context, int scaledMillionths) throws Exception {
        int clamped = Math.max(0, Math.min(scaledMillionths, 1_000_000));
        float level = clamped / 1_000_000f;
        setAutoBrightness(context, false);
        boolean applied = false;
        try {
            DisplayManager dm = (DisplayManager) context.getSystemService(Context.DISPLAY_SERVICE);
            if (dm != null) {
                Method setBrightness = DisplayManager.class.getMethod("setBrightness", int.class, float.class);
                setBrightness.invoke(dm, Display.DEFAULT_DISPLAY, level);
                applied = true;
            }
        } catch (Exception | LinkageError ignored) {
            // Fall through to system cmd.
        }
        if (!applied) {
            String formatted = String.format(Locale.US, "%.6f", level);
            if (!runLocalCommand("cmd", "display", "set-brightness", formatted)) {
                setLegacyBrightness(context, Math.round(level * 255f));
            }
        }
    }

    private static void setRotation(Context context, int rotation) {
        if (rotation < 0 || rotation > 3) {
            throw new IllegalArgumentException("invalid rotation: " + rotation);
        }
        Settings.System.putInt(context.getContentResolver(), Settings.System.ACCELEROMETER_ROTATION, 0);
        Settings.System.putInt(context.getContentResolver(), Settings.System.USER_ROTATION, rotation);
    }

    private static void setAutoRotation(Context context, boolean enabled) {
        Settings.System.putInt(
                context.getContentResolver(),
                Settings.System.ACCELEROMETER_ROTATION,
                enabled ? 1 : 0);
    }

    private static void setStayAwake(Context context, boolean enabled) {
        int value = enabled
                ? (BatteryManager.BATTERY_PLUGGED_AC
                        | BatteryManager.BATTERY_PLUGGED_USB
                        | BatteryManager.BATTERY_PLUGGED_WIRELESS)
                : 0;
        if (!Settings.Global.putInt(
                context.getContentResolver(),
                Settings.Global.STAY_ON_WHILE_PLUGGED_IN,
                value)) {
            runLocalCommand("svc", "power", "stayon", enabled ? "true" : "false");
        }
    }

    @SuppressWarnings("deprecation")
    private static void setRadio(Context context, String radio, boolean enabled) throws Exception {
        String verb = enabled ? "enable" : "disable";
        boolean ok = false;
        if ("wifi".equals(radio)) {
            ok = runLocalCommand("svc", "wifi", verb);
            if (!ok) {
                WifiManager wm = (WifiManager) context.getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    ok = wm.setWifiEnabled(enabled);
                }
            }
        } else if ("bluetooth".equals(radio)) {
            ok = runLocalCommand("cmd", "bluetooth_manager", verb);
            if (!ok) {
                BluetoothManager bm = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
                BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
                if (adapter != null) {
                    ok = enabled ? adapter.enable() : adapter.disable();
                }
            }
        } else if ("airplane".equals(radio)) {
            ok = runLocalCommand("cmd", "connectivity", "airplane-mode", verb);
        }
        if (!ok) {
            throw new IllegalStateException("failed to toggle " + radio);
        }
        try {
            Thread.sleep(160L);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    private static void openSettings(Context context, String action) throws Exception {
        try {
            Intent intent = new Intent(action);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
        } catch (Exception | LinkageError ignored) {
            if (!runLocalCommand("am", "start", "-a", action)) {
                throw new IllegalStateException("failed to open settings: " + action);
            }
        }
    }

    private static boolean runLocalCommand(String... command) {
        try {
            Process proc = new ProcessBuilder(command).redirectErrorStream(true).start();
            if (!proc.waitFor(4, TimeUnit.SECONDS)) {
                proc.destroyForcibly();
                return false;
            }
            return proc.exitValue() == 0;
        } catch (Exception ignored) {
            return false;
        }
    }

    private static String runLocalCommandOutput(int timeoutSeconds, int maxBytes, String... command) {
        Process proc = null;
        try {
            proc = new ProcessBuilder(command).redirectErrorStream(false).start();
            InputStream in = proc.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int total = 0;
            int n;
            while (total < maxBytes && (n = in.read(buf, 0, Math.min(buf.length, maxBytes - total))) != -1) {
                out.write(buf, 0, n);
                total += n;
            }
            if (!proc.waitFor(timeoutSeconds, TimeUnit.SECONDS)) {
                proc.destroyForcibly();
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            if (proc != null) {
                proc.destroyForcibly();
            }
            return "";
        }
    }

    private static boolean parseEnableChoice(String value) {
        if ("enable".equals(value)) return true;
        if ("disable".equals(value)) return false;
        throw new IllegalArgumentException("expected enable or disable");
    }

    private static boolean parseBoolChoice(String value) {
        if ("true".equals(value)) return true;
        if ("false".equals(value)) return false;
        throw new IllegalArgumentException("expected true or false");
    }

    public static JSONObject setStreamVolume(Context context, String streamName, int value) throws Exception {
        int stream = resolveStream(streamName);
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) {
            throw new IllegalStateException("AudioManager unavailable");
        }
        int min = minStreamVolume(audio, stream);
        int max = audio.getStreamMaxVolume(stream);
        int clamped = Math.max(min, Math.min(value, max));
        audio.setStreamVolume(stream, clamped, 0);
        JSONObject obj = new JSONObject();
        obj.put("stream", streamName);
        obj.put("level", audio.getStreamVolume(stream));
        obj.put("min", min);
        obj.put("max", max);
        return obj;
    }

    public static JSONObject setRingerMode(Context context, String mode) throws Exception {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) {
            throw new IllegalStateException("AudioManager unavailable");
        }
        int target;
        switch (mode == null ? "" : mode.trim().toLowerCase(Locale.ROOT)) {
            case "normal":
                target = AudioManager.RINGER_MODE_NORMAL;
                break;
            case "vibrate":
                target = AudioManager.RINGER_MODE_VIBRATE;
                break;
            case "silent":
                target = AudioManager.RINGER_MODE_SILENT;
                break;
            default:
                throw new IllegalArgumentException("invalid ringer mode: " + mode);
        }
        audio.setRingerMode(target);
        JSONObject obj = new JSONObject();
        obj.put("ringerMode", readRingerMode(context));
        return obj;
    }

    public static JSONObject setNightMode(Context context, String mode) throws Exception {
        UiModeManager ui = (UiModeManager) context.getSystemService(Context.UI_MODE_SERVICE);
        if (ui == null) {
            throw new IllegalStateException("UiModeManager unavailable");
        }
        int target;
        switch (mode == null ? "" : mode.trim().toLowerCase(Locale.ROOT)) {
            case "yes":
            case "dark":
                target = UiModeManager.MODE_NIGHT_YES;
                break;
            case "no":
            case "light":
                target = UiModeManager.MODE_NIGHT_NO;
                break;
            case "auto":
                target = UiModeManager.MODE_NIGHT_AUTO;
                break;
            default:
                throw new IllegalArgumentException("invalid night mode: " + mode);
        }
        ui.setNightMode(target);
        JSONObject obj = new JSONObject();
        obj.put("nightMode", readNightMode(context));
        return obj;
    }

    public static JSONObject getClipboard(Context context) throws Exception {
        String text = readPrimaryClipText(context);
        JSONObject obj = new JSONObject();
        obj.put("text", text != null ? text : "");
        return obj;
    }

    public static JSONObject setClipboard(Context context, String text) throws Exception {
        String value = text != null ? text : "";
        writePrimaryClipText(context, value);
        JSONObject obj = new JSONObject();
        obj.put("ok", true);
        obj.put("text", value);
        return obj;
    }

    private static JSONObject readBattery(Context context) throws Exception {
        JSONObject obj = new JSONObject();
        Intent battery = null;
        try {
            battery = context.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        } catch (Exception | LinkageError ignored) {
            // Fall through to BatteryManager properties.
        }
        int level = battery != null ? battery.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) : -1;
        int scale = battery != null ? battery.getIntExtra(BatteryManager.EXTRA_SCALE, -1) : -1;
        int status = battery != null ? battery.getIntExtra(BatteryManager.EXTRA_STATUS, -1) : -1;
        int plugged = battery != null ? battery.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) : 0;
        int temp = battery != null ? battery.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Integer.MIN_VALUE) : Integer.MIN_VALUE;
        int voltage = battery != null ? battery.getIntExtra(BatteryManager.EXTRA_VOLTAGE, -1) : -1;

        BatteryManager bm = (BatteryManager) context.getSystemService(Context.BATTERY_SERVICE);
        if ((level < 0 || scale <= 0) && bm != null) {
            int cap = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
            if (cap >= 0 && cap <= 100) {
                level = cap;
                scale = 100;
            }
        }
        if (level >= 0 && scale > 0) {
            obj.put("percent", Math.round((level * 100f) / scale));
        } else {
            obj.put("percent", JSONObject.NULL);
        }
        obj.put("charging", status == BatteryManager.BATTERY_STATUS_CHARGING);
        obj.put("status", batteryStatusLabel(status));
        obj.put("power", pluggedLabel(plugged));
        if (temp != Integer.MIN_VALUE) {
            obj.put("temperature", temp / 10.0);
        }
        if (voltage > 0) {
            obj.put("voltageMv", voltage);
        }
        if (bm != null) {
            int currentUa = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW);
            if (currentUa != Integer.MIN_VALUE && currentUa != 0) {
                obj.put("currentMa", Math.round(currentUa / 1000.0));
            }
        }
        return obj;
    }

    private static String batteryStatusLabel(int status) {
        switch (status) {
            case BatteryManager.BATTERY_STATUS_CHARGING:
                return "充电中";
            case BatteryManager.BATTERY_STATUS_DISCHARGING:
                return "放电中";
            case BatteryManager.BATTERY_STATUS_NOT_CHARGING:
                return "未充电";
            case BatteryManager.BATTERY_STATUS_FULL:
                return "已充满";
            default:
                return "状态未知";
        }
    }

    private static String pluggedLabel(int plugged) {
        if (plugged == 0) {
            return "未接电源";
        }
        StringBuilder sb = new StringBuilder();
        if ((plugged & BatteryManager.BATTERY_PLUGGED_AC) != 0) appendPower(sb, "AC");
        if ((plugged & BatteryManager.BATTERY_PLUGGED_USB) != 0) appendPower(sb, "USB");
        if ((plugged & BatteryManager.BATTERY_PLUGGED_WIRELESS) != 0) appendPower(sb, "Wireless");
        return sb.length() > 0 ? sb.toString() : "已接电源";
    }

    private static void appendPower(StringBuilder sb, String label) {
        if (sb.length() > 0) {
            sb.append(" / ");
        }
        sb.append(label);
    }

    private static boolean isInteractive(Context context) {
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isInteractive();
    }

    private static boolean isUnlocked(Context context) {
        if (!isInteractive(context)) {
            return false;
        }
        KeyguardManager km = (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
        return km == null || !km.isKeyguardLocked();
    }

    private static final Pattern WIFI_STATE_PATTERN =
            Pattern.compile("(?i)^\\s*wi-?fi is (enabled|disabled|enabling|disabling)\\b");
    private static final Pattern WIFI_CONNECTED_PATTERN =
            Pattern.compile("(?i)^\\s*wi-?fi is connected(?: to \"([^\"]+)\"| to (\\S+)|\\s*$)");
    private static final Pattern WIFI_DISCONNECTED_PATTERN =
            Pattern.compile("(?i)^\\s*wi-?fi is (?:not connected|disconnected)\\b");
    private static final Pattern BT_STATE_PATTERN =
            Pattern.compile("(?i)^\\s*state:\\s*([A-Za-z0-9_]+)\\b");
    private static final Pattern BT_ENABLED_PATTERN =
            Pattern.compile("(?i)^\\s*enabled:\\s*(true|false)\\b");

    @SuppressWarnings("deprecation")
    private static JSONObject readWifi(Context context) throws Exception {
        JSONObject obj = new JSONObject();
        Boolean enabled = null;
        Boolean connected = null;
        String ssid = null;
        Integer rssi = null;

        try {
            WifiManager wm = (WifiManager) context.getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                try {
                    enabled = wm.isWifiEnabled();
                } catch (Exception | LinkageError ignored) {
                    // Fall through to shell/settings.
                }
                if (Boolean.TRUE.equals(enabled)) {
                    try {
                        WifiInfo info = wm.getConnectionInfo();
                        if (info != null) {
                            connected = info.getNetworkId() != -1;
                            String rawSsid = info.getSSID();
                            if (rawSsid != null
                                    && !rawSsid.isEmpty()
                                    && !"<unknown ssid>".equals(rawSsid)) {
                                if (rawSsid.startsWith("\"")
                                        && rawSsid.endsWith("\"")
                                        && rawSsid.length() >= 2) {
                                    rawSsid = rawSsid.substring(1, rawSsid.length() - 1);
                                }
                                ssid = rawSsid;
                            }
                            if (info.getRssi() > -127) {
                                rssi = info.getRssi();
                            }
                        }
                    } catch (Exception | LinkageError ignored) {
                        // Location/AppOps may block getConnectionInfo under shell UID.
                    }
                }
            }
        } catch (Exception | LinkageError ignored) {
            // Fall through.
        }

        if (enabled == null || (Boolean.TRUE.equals(enabled) && (connected == null || ssid == null))) {
            String status = runLocalCommandOutput(2, 16 << 10, "cmd", "wifi", "status");
            for (String line : status.split("\\r?\\n")) {
                Matcher stateMatcher = WIFI_STATE_PATTERN.matcher(line);
                if (stateMatcher.find()) {
                    String s = stateMatcher.group(1).toLowerCase(Locale.ROOT);
                    if ("enabled".equals(s)) {
                        enabled = true;
                    } else if ("disabled".equals(s)) {
                        enabled = false;
                        connected = false;
                    }
                    continue;
                }
                Matcher connMatcher = WIFI_CONNECTED_PATTERN.matcher(line);
                if (connMatcher.find()) {
                    connected = true;
                    String parsedSsid = connMatcher.group(1) != null ? connMatcher.group(1) : connMatcher.group(2);
                    if (parsedSsid != null && !parsedSsid.isEmpty() && !"<unknown ssid>".equals(parsedSsid)) {
                        ssid = parsedSsid;
                    }
                    continue;
                }
                if (WIFI_DISCONNECTED_PATTERN.matcher(line).find()) {
                    connected = false;
                }
            }
        }

        if (enabled == null) {
            int setting = readGlobalInt(context, Settings.Global.WIFI_ON);
            if (setting >= 0) {
                enabled = setting != 0;
                if (!enabled) {
                    connected = false;
                }
            }
        }

        obj.put("enabled", enabled != null ? enabled : JSONObject.NULL);
        obj.put("connected", connected != null ? connected : JSONObject.NULL);
        if (ssid != null && !ssid.isEmpty()) {
            obj.put("ssid", ssid);
        }
        if (rssi != null) {
            obj.put("rssi", rssi);
        }
        return obj;
    }

    private static JSONObject readBluetooth(Context context) throws Exception {
        JSONObject obj = new JSONObject();
        JSONArray connected = new JSONArray();
        Boolean enabled = null;

        try {
            BluetoothManager bm = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
            BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
            if (adapter != null) {
                try {
                    enabled = adapter.isEnabled();
                } catch (Exception | LinkageError ignored) {
                    // Fall through.
                }
                if (Boolean.TRUE.equals(enabled)) {
                    try {
                        Set<BluetoothDevice> bonded = adapter.getBondedDevices();
                        if (bonded != null) {
                            for (BluetoothDevice device : bonded) {
                                if (device == null || !isBluetoothConnected(device)) {
                                    continue;
                                }
                                JSONObject item = new JSONObject();
                                item.put("name", device.getName() != null ? device.getName() : device.getAddress());
                                item.put("address", device.getAddress());
                                int bat = bluetoothBatteryLevel(device);
                                if (bat >= 0 && bat <= 100) {
                                    item.put("battery", bat);
                                }
                                connected.put(item);
                            }
                        }
                    } catch (Exception | LinkageError ignored) {
                        // Android 12+ may restrict getBondedDevices under shell UID.
                    }
                }
            }
        } catch (Exception | LinkageError ignored) {
            // Fall through.
        }

        if (enabled == null) {
            String dump = runLocalCommandOutput(2, 16 << 10, "dumpsys", "-t", "2", "bluetooth_manager");
            for (String line : dump.split("\\r?\\n")) {
                Matcher stateMatcher = BT_STATE_PATTERN.matcher(line);
                if (stateMatcher.find()) {
                    String st = stateMatcher.group(1).toUpperCase(Locale.ROOT);
                    if ("ON".equals(st) || "STATE_ON".equals(st) || "12".equals(st)) {
                        enabled = true;
                        break;
                    }
                    if ("OFF".equals(st)
                            || "STATE_OFF".equals(st)
                            || "10".equals(st)
                            || "BLE_ON".equals(st)
                            || "STATE_BLE_ON".equals(st)
                            || "15".equals(st)) {
                        enabled = false;
                        break;
                    }
                }
                Matcher enabledMatcher = BT_ENABLED_PATTERN.matcher(line);
                if (enabledMatcher.find()) {
                    enabled = "true".equalsIgnoreCase(enabledMatcher.group(1));
                    break;
                }
            }
        }

        if (enabled == null) {
            int setting = readGlobalInt(context, Settings.Global.BLUETOOTH_ON);
            if (setting == 1) {
                enabled = true;
            } else if (setting == 0) {
                enabled = false;
            }
        }

        obj.put("enabled", enabled != null ? enabled : JSONObject.NULL);
        obj.put("connectedDevices", connected);
        return obj;
    }

    private static boolean isBluetoothConnected(BluetoothDevice device) {
        try {
            Method m = BluetoothDevice.class.getMethod("isConnected");
            return Boolean.TRUE.equals(m.invoke(device));
        } catch (Exception | LinkageError ignored) {
            return false;
        }
    }

    private static int bluetoothBatteryLevel(BluetoothDevice device) {
        try {
            Method m = BluetoothDevice.class.getMethod("getBatteryLevel");
            Object v = m.invoke(device);
            return v instanceof Integer ? (Integer) v : -1;
        } catch (Exception | LinkageError ignored) {
            return -1;
        }
    }

    private static JSONObject readBrightness(Context context) throws Exception {
        JSONObject obj = new JSONObject();
        int level = readSystemInt(context, Settings.System.SCREEN_BRIGHTNESS);
        int mode = readSystemInt(context, Settings.System.SCREEN_BRIGHTNESS_MODE);
        obj.put("level", level >= 0 && level <= 255 ? level : JSONObject.NULL);
        obj.put("auto", mode == 1 ? true : mode == 0 ? false : JSONObject.NULL);
        JSONObject displayBrightness = readDisplayBrightness(context);
        if (displayBrightness != null) {
            obj.put("display", displayBrightness);
        }
        return obj;
    }

    private static JSONObject readDisplayBrightness(Context context) {
        try {
            DisplayManager dm = (DisplayManager) context.getSystemService(Context.DISPLAY_SERVICE);
            if (dm == null) return null;
            Display display = dm.getDisplay(Display.DEFAULT_DISPLAY);
            if (display == null) return null;
            Method getInfo = Display.class.getMethod("getBrightnessInfo");
            Object info = getInfo.invoke(display);
            if (info == null) return null;
            float brightness = readFloatField(info, "brightness");
            float min = readFloatField(info, "brightnessMinimum");
            float max = readFloatField(info, "brightnessMaximum");
            if (brightness >= 0f && brightness <= 1f && min >= 0f && max > min && max <= 1f) {
                JSONObject obj = new JSONObject();
                obj.put("level", brightness);
                obj.put("min", min);
                obj.put("max", max);
                return obj;
            }
        } catch (Exception | LinkageError ignored) {
            // Pre-API 31 or restricted OEM build.
        }
        return null;
    }

    private static float readFloatField(Object target, String name) throws Exception {
        Field field = target.getClass().getField(name);
        return field.getFloat(target);
    }

    private static JSONObject readVolumes(Context context) throws Exception {
        JSONObject obj = new JSONObject();
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) {
            return obj;
        }
        obj.put("music", streamInfo(audio, AudioManager.STREAM_MUSIC));
        obj.put("ring", streamInfo(audio, AudioManager.STREAM_RING));
        obj.put("notification", streamInfo(audio, AudioManager.STREAM_NOTIFICATION));
        obj.put("alarm", streamInfo(audio, AudioManager.STREAM_ALARM));
        obj.put("voiceCall", streamInfo(audio, AudioManager.STREAM_VOICE_CALL));
        return obj;
    }

    private static JSONObject streamInfo(AudioManager audio, int stream) throws Exception {
        JSONObject obj = new JSONObject();
        obj.put("level", audio.getStreamVolume(stream));
        obj.put("min", minStreamVolume(audio, stream));
        obj.put("max", audio.getStreamMaxVolume(stream));
        return obj;
    }

    private static int minStreamVolume(AudioManager audio, int stream) {
        if (Build.VERSION.SDK_INT >= 28) {
            try {
                return audio.getStreamMinVolume(stream);
            } catch (Exception | LinkageError ignored) {
                return 0;
            }
        }
        return 0;
    }

    private static int resolveStream(String name) {
        switch (name == null ? "" : name.trim().toLowerCase(Locale.ROOT)) {
            case "music":
            case "media":
                return AudioManager.STREAM_MUSIC;
            case "ring":
                return AudioManager.STREAM_RING;
            case "notification":
                return AudioManager.STREAM_NOTIFICATION;
            case "alarm":
                return AudioManager.STREAM_ALARM;
            case "voicecall":
            case "voice_call":
            case "call":
                return AudioManager.STREAM_VOICE_CALL;
            default:
                throw new IllegalArgumentException("unsupported audio stream: " + name);
        }
    }

    private static String readRingerMode(Context context) {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) {
            return "unknown";
        }
        switch (audio.getRingerMode()) {
            case AudioManager.RINGER_MODE_NORMAL:
                return "normal";
            case AudioManager.RINGER_MODE_VIBRATE:
                return "vibrate";
            case AudioManager.RINGER_MODE_SILENT:
                return "silent";
            default:
                return "unknown";
        }
    }

    private static String readNightMode(Context context) {
        UiModeManager ui = (UiModeManager) context.getSystemService(Context.UI_MODE_SERVICE);
        if (ui == null) {
            return "unknown";
        }
        switch (ui.getNightMode()) {
            case UiModeManager.MODE_NIGHT_YES:
                return "yes";
            case UiModeManager.MODE_NIGHT_NO:
                return "no";
            case UiModeManager.MODE_NIGHT_AUTO:
                return "auto";
            default:
                return "unknown";
        }
    }

    private static int readGlobalInt(Context context, String key) {
        try {
            return Settings.Global.getInt(context.getContentResolver(), key, -1);
        } catch (Exception | LinkageError ignored) {
            return -1;
        }
    }

    private static int readSystemInt(Context context, String key) {
        try {
            return Settings.System.getInt(context.getContentResolver(), key, -1);
        } catch (Exception | LinkageError ignored) {
            return -1;
        }
    }

    private static Object getClipboardService() throws ReflectiveOperationException {
        Class<?> sm = Class.forName("android.os.ServiceManager");
        IBinder binder = (IBinder) sm.getMethod("getService", String.class).invoke(null, "clipboard");
        if (binder == null) {
            throw new IllegalStateException("clipboard binder service unavailable");
        }
        Class<?> stub = Class.forName("android.content.IClipboard$Stub");
        return stub.getMethod("asInterface", IBinder.class).invoke(null, binder);
    }

    private static String readPrimaryClipText(Context context) throws Exception {
        ClipData clip = null;
        try {
            Object service = getClipboardService();
            int userId = ContextBootstrap.currentUserId();
            clip = invokeGetPrimaryClip(service, userId);
        } catch (Exception | LinkageError ignored) {
            // Fall back to Context ClipboardManager.
        }
        if (clip == null) {
            try {
                ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null && cm.hasPrimaryClip()) {
                    clip = cm.getPrimaryClip();
                }
            } catch (Exception | LinkageError ignored) {
                // Ignore fallback failure.
            }
        }
        if (clip == null || clip.getItemCount() == 0) {
            return "";
        }
        CharSequence text = clip.getItemAt(0).coerceToText(context);
        return text != null ? text.toString() : "";
    }

    private static ClipData invokeGetPrimaryClip(Object service, int userId) throws Exception {
        for (Method m : service.getClass().getMethods()) {
            if (!"getPrimaryClip".equals(m.getName())) {
                continue;
            }
            Class<?>[] p = m.getParameterTypes();
            if (p.length == 1 && p[0] == String.class) {
                return (ClipData) m.invoke(service, SHELL_PACKAGE);
            }
            if (p.length == 2 && p[0] == String.class && p[1] == int.class) {
                return (ClipData) m.invoke(service, SHELL_PACKAGE, userId);
            }
            if (p.length == 3 && p[0] == String.class && p[1] == String.class && p[2] == int.class) {
                return (ClipData) m.invoke(service, SHELL_PACKAGE, null, userId);
            }
            if (p.length == 4
                    && p[0] == String.class
                    && p[1] == String.class
                    && p[2] == int.class
                    && p[3] == int.class) {
                return (ClipData) m.invoke(service, SHELL_PACKAGE, null, userId, 0);
            }
            if (p.length == 5
                    && p[0] == String.class
                    && p[1] == String.class
                    && p[2] == int.class
                    && p[3] == int.class
                    && p[4] == boolean.class) {
                return (ClipData) m.invoke(service, SHELL_PACKAGE, null, userId, 0, true);
            }
        }
        return null;
    }

    private static void writePrimaryClipText(Context context, String text) throws Exception {
        ClipData clip = ClipData.newPlainText("mugi", text);
        try {
            Object service = getClipboardService();
            int userId = ContextBootstrap.currentUserId();
            if (invokeSetPrimaryClip(service, clip, userId)) {
                return;
            }
        } catch (Exception | LinkageError ignored) {
            // Fall back to Context ClipboardManager.
        }
        ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm == null) {
            throw new IllegalStateException("clipboard service unavailable");
        }
        cm.setPrimaryClip(clip);
    }

    private static boolean invokeSetPrimaryClip(Object service, ClipData clip, int userId)
            throws Exception {
        for (Method m : service.getClass().getMethods()) {
            if (!"setPrimaryClip".equals(m.getName())) {
                continue;
            }
            Class<?>[] p = m.getParameterTypes();
            if (p.length == 2 && p[0] == ClipData.class && p[1] == String.class) {
                m.invoke(service, clip, SHELL_PACKAGE);
                return true;
            }
            if (p.length == 3
                    && p[0] == ClipData.class
                    && p[1] == String.class
                    && p[2] == int.class) {
                m.invoke(service, clip, SHELL_PACKAGE, userId);
                return true;
            }
            if (p.length == 4
                    && p[0] == ClipData.class
                    && p[1] == String.class
                    && p[2] == String.class
                    && p[3] == int.class) {
                m.invoke(service, clip, SHELL_PACKAGE, null, userId);
                return true;
            }
            if (p.length == 5
                    && p[0] == ClipData.class
                    && p[1] == String.class
                    && p[2] == String.class
                    && p[3] == int.class
                    && p[4] == int.class) {
                m.invoke(service, clip, SHELL_PACKAGE, null, userId, 0);
                return true;
            }
            if (p.length == 6
                    && p[0] == ClipData.class
                    && p[1] == String.class
                    && p[2] == String.class
                    && p[3] == int.class
                    && p[4] == int.class
                    && p[5] == boolean.class) {
                m.invoke(service, clip, SHELL_PACKAGE, null, userId, 0, true);
                return true;
            }
        }
        return false;
    }
}
