package dev.mugi.agent;

import android.app.Notification;
import android.app.UiAutomation;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Point;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Bundle;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.Parcelable;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * UiAutomation helper for UI hierarchy dumps, display info, and real-time notification/toast events.
 * Runs under the ADB shell UID without installing an AccessibilityService APK.
 */
public final class UiAgent {
    private static final int MAX_NODES = 1500;
    private static final int MAX_DEPTH = 32;
    private static final int FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES = 1;

    public interface NotificationListener {
        void onNotification(JSONObject notification);
    }

    private static HandlerThread uiThread;
    private static UiAutomation uiAutomation;
    private static final AtomicInteger notificationSeq = new AtomicInteger(0);

    private UiAgent() {}

    public static synchronized UiAutomation connect() throws Exception {
        if (uiAutomation != null) {
            return uiAutomation;
        }
        HandlerThread thread = new HandlerThread("mugi-ui-automation");
        thread.start();
        Looper looper = thread.getLooper();
        try {
            Class<?> connClass = Class.forName("android.app.UiAutomationConnection");
            Object connection = connClass.getDeclaredConstructor().newInstance();
            Class<?> iConnClass = Class.forName("android.app.IUiAutomationConnection");
            Constructor<UiAutomation> ctor =
                    UiAutomation.class.getDeclaredConstructor(Looper.class, iConnClass);
            ctor.setAccessible(true);
            UiAutomation automation = ctor.newInstance(looper, connection);

            boolean connected = false;
            if (Build.VERSION.SDK_INT >= 24) {
                try {
                    Method connectWithFlags = UiAutomation.class.getDeclaredMethod("connect", int.class);
                    connectWithFlags.setAccessible(true);
                    connectWithFlags.invoke(automation, FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
                    connected = true;
                } catch (NoSuchMethodException ignored) {
                    // Fall back to no-arg connect().
                }
            }
            if (!connected) {
                Method connectNoArg = UiAutomation.class.getDeclaredMethod("connect");
                connectNoArg.setAccessible(true);
                connectNoArg.invoke(automation);
            }
            uiThread = thread;
            uiAutomation = automation;
            return automation;
        } catch (Exception e) {
            thread.quitSafely();
            throw e;
        }
    }

    public static synchronized void disconnect() {
        if (uiAutomation != null) {
            try {
                Method disconnect = UiAutomation.class.getDeclaredMethod("disconnect");
                disconnect.setAccessible(true);
                disconnect.invoke(uiAutomation);
            } catch (Exception | LinkageError ignored) {
                // Best effort cleanup.
            }
            uiAutomation = null;
        }
        if (uiThread != null) {
            uiThread.quitSafely();
            uiThread = null;
        }
    }

    public static void startNotificationListener(Context context, NotificationListener listener)
            throws Exception {
        UiAutomation automation = connect();
        PackageManager pm = context.getPackageManager();
        automation.setOnAccessibilityEventListener(event -> {
            if (event == null
                    || event.getEventType() != AccessibilityEvent.TYPE_NOTIFICATION_STATE_CHANGED) {
                return;
            }
            try {
                JSONObject item = parseNotificationEvent(pm, event);
                if (item != null) {
                    listener.onNotification(item);
                }
            } catch (Exception | LinkageError ignored) {
                // Ignore malformed event.
            }
        });
    }

    private static JSONObject parseNotificationEvent(PackageManager pm, AccessibilityEvent event)
            throws Exception {
        String pkg = event.getPackageName() != null ? event.getPackageName().toString() : "";
        String appName = resolveAppName(pm, pkg);
        String title = "";
        String text = "";
        boolean isToast = true;

        Parcelable parcel = event.getParcelableData();
        if (parcel instanceof Notification) {
            isToast = false;
            Notification n = (Notification) parcel;
            Bundle extras = n.extras;
            if (extras != null) {
                CharSequence t = extras.getCharSequence(Notification.EXTRA_TITLE);
                CharSequence body = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
                if (body == null || body.length() == 0) {
                    body = extras.getCharSequence(Notification.EXTRA_TEXT);
                }
                if (t != null) {
                    title = t.toString().trim();
                }
                if (body != null) {
                    text = body.toString().trim();
                }
            }
            if (text.isEmpty() && n.tickerText != null) {
                text = n.tickerText.toString().trim();
            }
        }
        if (text.isEmpty()) {
            List<CharSequence> texts = event.getText();
            if (texts != null && !texts.isEmpty()) {
                StringBuilder sb = new StringBuilder();
                for (CharSequence cs : texts) {
                    if (cs == null) continue;
                    String s = cs.toString().trim();
                    if (s.isEmpty()) continue;
                    if (sb.length() > 0) sb.append('\n');
                    sb.append(s);
                }
                text = sb.toString();
            }
        }
        if (title.isEmpty() && text.isEmpty()) {
            return null;
        }
        JSONObject obj = new JSONObject();
        obj.put("id", "n-" + System.currentTimeMillis() + "-" + notificationSeq.incrementAndGet());
        obj.put("packageName", pkg);
        obj.put("appName", appName);
        obj.put("title", title.isEmpty() ? appName : title);
        obj.put("text", text);
        obj.put("isToast", isToast);
        obj.put("ts", System.currentTimeMillis());
        return obj;
    }

    private static String resolveAppName(PackageManager pm, String pkg) {
        if (pkg == null || pkg.isEmpty()) {
            return "系统通知";
        }
        try {
            ApplicationInfo info = pm.getApplicationInfo(pkg, 0);
            CharSequence label = pm.getApplicationLabel(info);
            if (label != null && label.length() > 0) {
                return label.toString().trim();
            }
        } catch (Exception | LinkageError ignored) {
            // Fall back to package name.
        }
        return pkg;
    }

    @SuppressWarnings("deprecation")
    public static JSONObject dumpHierarchy(Context context) throws Exception {
        UiAutomation automation = connect();
        AccessibilityNodeInfo root = automation.getRootInActiveWindow();
        if (root == null) {
            throw new IllegalStateException("no active window root node available");
        }
        int width = 0;
        int height = 0;
        DisplayManager dm = (DisplayManager) context.getSystemService(Context.DISPLAY_SERVICE);
        if (dm != null) {
            Display display = dm.getDisplay(Display.DEFAULT_DISPLAY);
            if (display != null) {
                Point size = new Point();
                display.getRealSize(size);
                width = size.x;
                height = size.y;
            }
        }
        int[] counter = new int[] { 0 };
        boolean[] truncated = new boolean[] { false };
        try {
            String pkg = root.getPackageName() != null ? root.getPackageName().toString() : "";
            JSONObject rootJson = serializeNode(root, 0, 0, counter, truncated);
            if ((width <= 0 || height <= 0) && rootJson != null) {
                JSONArray b = rootJson.optJSONArray("bounds");
                if (b != null && b.length() == 4) {
                    width = b.optInt(2, 0);
                    height = b.optInt(3, 0);
                }
            }
            JSONObject result = new JSONObject();
            result.put("width", width);
            result.put("height", height);
            result.put("packageName", pkg);
            result.put("nodeCount", counter[0]);
            result.put("truncated", truncated[0]);
            result.put("root", rootJson);
            return result;
        } finally {
            recycleNode(root);
        }
    }

    private static JSONObject serializeNode(
            AccessibilityNodeInfo node,
            int index,
            int depth,
            int[] counter,
            boolean[] truncated) throws Exception {
        if (node == null) {
            return null;
        }
        if (counter[0] >= MAX_NODES || depth > MAX_DEPTH) {
            truncated[0] = true;
            return null;
        }
        counter[0]++;
        Rect rect = new Rect();
        node.getBoundsInScreen(rect);

        JSONObject obj = new JSONObject();
        obj.put("index", index);
        obj.put("id", node.getViewIdResourceName() != null ? node.getViewIdResourceName() : "");
        obj.put("className", node.getClassName() != null ? node.getClassName().toString() : "");
        obj.put("packageName", node.getPackageName() != null ? node.getPackageName().toString() : "");
        obj.put("text", node.getText() != null ? node.getText().toString() : "");
        obj.put("contentDesc", node.getContentDescription() != null ? node.getContentDescription().toString() : "");
        JSONArray bounds = new JSONArray();
        bounds.put(rect.left);
        bounds.put(rect.top);
        bounds.put(rect.right);
        bounds.put(rect.bottom);
        obj.put("bounds", bounds);
        obj.put("clickable", node.isClickable());
        obj.put("enabled", node.isEnabled());
        obj.put("checked", node.isChecked());
        obj.put("focused", node.isFocused());
        obj.put("scrollable", node.isScrollable());
        obj.put("visible", node.isVisibleToUser());

        JSONArray children = new JSONArray();
        int childCount = node.getChildCount();
        for (int i = 0; i < childCount; i++) {
            if (counter[0] >= MAX_NODES) {
                truncated[0] = true;
                break;
            }
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null) {
                continue;
            }
            try {
                JSONObject childJson = serializeNode(child, i, depth + 1, counter, truncated);
                if (childJson != null) {
                    children.put(childJson);
                }
            } finally {
                recycleNode(child);
            }
        }
        obj.put("children", children);
        return obj;
    }

    @SuppressWarnings("deprecation")
    private static void recycleNode(AccessibilityNodeInfo node) {
        if (Build.VERSION.SDK_INT < 34) {
            try {
                node.recycle();
            } catch (Exception ignored) {
                // Ignore recycle errors.
            }
        }
    }

    @SuppressWarnings("deprecation")
    public static JSONObject listDisplays(Context context) throws Exception {
        DisplayManager dm = (DisplayManager) context.getSystemService(Context.DISPLAY_SERVICE);
        JSONArray items = new JSONArray();
        if (dm != null) {
            Display[] displays = dm.getDisplays();
            if (displays != null) {
                for (Display d : displays) {
                    if (d == null) continue;
                    Point size = new Point();
                    d.getRealSize(size);
                    DisplayMetrics metrics = new DisplayMetrics();
                    d.getRealMetrics(metrics);
                    JSONObject obj = new JSONObject();
                    obj.put("id", d.getDisplayId());
                    obj.put("name", d.getName() != null ? d.getName() : "Display " + d.getDisplayId());
                    obj.put("width", size.x);
                    obj.put("height", size.y);
                    obj.put("densityDpi", metrics.densityDpi);
                    obj.put("state", d.getState());
                    items.put(obj);
                }
            }
        }
        JSONObject result = new JSONObject();
        result.put("displays", items);
        return result;
    }
}
