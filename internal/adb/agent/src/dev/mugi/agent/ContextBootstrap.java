package dev.mugi.agent;

import android.app.ActivityManager;
import android.content.Context;
import android.os.Looper;
import android.os.UserHandle;

import java.io.File;
import java.io.IOException;
import java.lang.reflect.Method;
import java.util.regex.Pattern;

/** Bootstraps a user-scoped Android framework Context inside app_process (shell UID). */
public final class ContextBootstrap {
    public static final Pattern PACKAGE_ID =
            Pattern.compile("(?:[A-Za-z][A-Za-z0-9_]*\\.)+[A-Za-z][A-Za-z0-9_]*|android");

    private static Context cachedContext;
    private static int cachedUserId = -1;

    private ContextBootstrap() {}

    public static boolean isValidPackage(String pkg) {
        return pkg != null && pkg.length() <= 255 && PACKAGE_ID.matcher(pkg).matches();
    }

    public static int currentUserId() throws ReflectiveOperationException {
        int user = (Integer) ActivityManager.class.getMethod("getCurrentUser").invoke(null);
        if (user < 0) {
            throw new IllegalStateException("could not determine foreground Android user");
        }
        return user;
    }

    @SuppressWarnings("deprecation") // app_process has no main Looper by default.
    public static synchronized Context foregroundContext() throws ReflectiveOperationException {
        int userId = currentUserId();
        if (cachedContext != null && cachedUserId == userId) {
            return cachedContext;
        }
        if (Looper.myLooper() == null) {
            Looper.prepareMainLooper();
        }
        Class<?> activityThread = Class.forName("android.app.ActivityThread");
        Object thread = activityThread.getMethod("currentActivityThread").invoke(null);
        if (thread == null) {
            thread = activityThread.getMethod("systemMain").invoke(null);
        }
        Context systemContext = (Context) activityThread.getMethod("getSystemContext").invoke(thread);
        UserHandle user = UserHandle.class.getConstructor(int.class).newInstance(userId);
        Method createAsUser = Context.class.getMethod(
                "createPackageContextAsUser", String.class, int.class, UserHandle.class);
        cachedContext = (Context) createAsUser.invoke(systemContext, "android", 0, user);
        cachedUserId = userId;
        return cachedContext;
    }

    /** Resolves and validates that a requested path stays inside external shared storage (/sdcard). */
    public static File resolveStoragePath(String rawPath) throws IOException {
        if (rawPath == null || rawPath.isEmpty() || rawPath.indexOf('\0') >= 0) {
            throw new IllegalArgumentException("invalid path");
        }
        String normalized = rawPath.trim();
        if (!normalized.equals("/sdcard") && !normalized.startsWith("/sdcard/")) {
            throw new IllegalArgumentException("path must be inside /sdcard");
        }
        for (String segment : normalized.split("/")) {
            if (".".equals(segment) || "..".equals(segment)) {
                throw new IllegalArgumentException("path traversal not allowed");
            }
        }
        File root = new File("/sdcard").getCanonicalFile();
        File target = new File(normalized).getCanonicalFile();
        String rootPath = root.getPath();
        String targetPath = target.getPath();
        if (!targetPath.equals(rootPath) && !targetPath.startsWith(rootPath + File.separator)) {
            throw new IllegalArgumentException("resolved path escapes storage root");
        }
        return target;
    }
}
