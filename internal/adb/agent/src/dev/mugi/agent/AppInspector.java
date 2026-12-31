package dev.mugi.agent;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ProviderInfo;
import android.content.pm.ResolveInfo;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Queries Android PackageManager for localized app metadata, batch icons, and details. */
public final class AppInspector {
    public static final int DEFAULT_ICON_SIZE = 96;
    public static final int MAX_BATCH_ICONS = 64;

    private AppInspector() {}

    @SuppressWarnings("deprecation")
    public static byte[] renderIconPng(Context context, String packageId, int size) throws Exception {
        PackageManager pm = context.getPackageManager();
        ApplicationInfo app = pm.getApplicationInfo(packageId, 0);
        Drawable icon = null;
        if (app.icon != 0) {
            try {
                icon = pm.getDrawable(packageId, app.icon, app);
            } catch (Exception | LinkageError ignored) {
                // Fall through to Resources / launcher icon lookup.
            }
            if (icon == null) {
                try {
                    icon = pm.getResourcesForApplication(app).getDrawable(app.icon, null);
                } catch (Exception | LinkageError ignored) {
                    // Fall through.
                }
            }
        }
        if (icon == null) {
            try {
                Intent launch = new Intent(Intent.ACTION_MAIN);
                launch.addCategory(Intent.CATEGORY_LAUNCHER);
                launch.setPackage(packageId);
                List<ResolveInfo> resolved = pm.queryIntentActivities(launch, 0);
                if (resolved != null && !resolved.isEmpty() && resolved.get(0) != null) {
                    ResolveInfo first = resolved.get(0);
                    int resId = first.getIconResource();
                    if (resId != 0) {
                        icon = pm.getResourcesForApplication(app).getDrawable(resId, null);
                    }
                    if (icon == null) {
                        icon = first.loadIcon(pm);
                    }
                }
            } catch (Exception | LinkageError ignored) {
                // Fall through.
            }
        }
        if (icon == null && app.icon != 0) {
            try {
                icon = pm.getApplicationIcon(app);
            } catch (Exception | LinkageError ignored) {
                // Fall through.
            }
        }
        if (icon == null) {
            throw new IllegalStateException("icon unavailable for " + packageId);
        }
        return drawableToPng(icon, size);
    }

    public static byte[] drawableToPng(Drawable drawable, int size) {
        int clamped = Math.max(32, Math.min(size, 192));
        Bitmap bitmap = Bitmap.createBitmap(clamped, clamped, Bitmap.Config.ARGB_8888);
        try {
            drawable.setBounds(0, 0, clamped, clamped);
            drawable.draw(new Canvas(bitmap));
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes)) {
                throw new IllegalStateException("PNG encoding failed");
            }
            return bytes.toByteArray();
        } finally {
            bitmap.recycle();
        }
    }

    public static JSONObject listApps(Context context) throws Exception {
        PackageManager pm = context.getPackageManager();
        Set<String> launchable = queryLaunchablePackages(pm);
        List<PackageInfo> packages = pm.getInstalledPackages(0);
        JSONArray items = new JSONArray();
        for (PackageInfo pkg : packages) {
            if (pkg == null || pkg.packageName == null || pkg.applicationInfo == null) {
                continue;
            }
            ApplicationInfo app = pkg.applicationInfo;
            JSONObject obj = new JSONObject();
            obj.put("package", pkg.packageName);
            obj.put("name", safeLabel(pm, app, pkg.packageName));
            obj.put("system", (app.flags & ApplicationInfo.FLAG_SYSTEM) != 0);
            obj.put("disabled", !app.enabled);
            obj.put("launchable", launchable.contains(pkg.packageName));
            obj.put("versionName", pkg.versionName != null ? pkg.versionName : "");
            obj.put("versionCode", versionCodeOf(pkg));
            obj.put("targetSdk", app.targetSdkVersion);
            if (Build.VERSION.SDK_INT >= 24) {
                obj.put("minSdk", app.minSdkVersion);
            }
            obj.put("firstInstallTime", pkg.firstInstallTime);
            obj.put("lastUpdateTime", pkg.lastUpdateTime);
            obj.put("apkSize", totalApkSize(app));
            obj.put("splitCount", app.splitSourceDirs != null ? app.splitSourceDirs.length : 0);
            obj.put("codePath", app.sourceDir != null ? app.sourceDir : "");
            items.put(obj);
        }
        JSONObject result = new JSONObject();
        result.put("apps", items);
        return result;
    }

    public static JSONObject batchIcons(Context context, List<String> packages, int size) throws Exception {
        JSONObject icons = new JSONObject();
        int count = Math.min(packages.size(), MAX_BATCH_ICONS);
        for (int i = 0; i < count; i++) {
            String pkg = packages.get(i);
            if (!ContextBootstrap.isValidPackage(pkg)) {
                continue;
            }
            try {
                byte[] png = renderIconPng(context, pkg, size);
                icons.put(pkg, Base64.encodeToString(png, Base64.NO_WRAP));
            } catch (Exception | LinkageError ignored) {
                // Skip unavailable icons; clients fall back to placeholder.
            }
        }
        JSONObject result = new JSONObject();
        result.put("icons", icons);
        return result;
    }

    @SuppressWarnings("deprecation")
    public static JSONObject appDetails(Context context, String packageId) throws Exception {
        if (!ContextBootstrap.isValidPackage(packageId)) {
            throw new IllegalArgumentException("invalid package: " + packageId);
        }
        PackageManager pm = context.getPackageManager();
        int flags = PackageManager.GET_PERMISSIONS
                | PackageManager.GET_ACTIVITIES
                | PackageManager.GET_SERVICES
                | PackageManager.GET_RECEIVERS
                | PackageManager.GET_PROVIDERS;
        PackageInfo pkg = pm.getPackageInfo(packageId, flags);
        ApplicationInfo app = pkg.applicationInfo;
        Set<String> launchable = queryLaunchablePackages(pm);

        JSONObject result = new JSONObject();
        result.put("package", pkg.packageName);
        result.put("name", app != null ? safeLabel(pm, app, pkg.packageName) : pkg.packageName);
        result.put("system", app != null && (app.flags & ApplicationInfo.FLAG_SYSTEM) != 0);
        result.put("disabled", app != null && !app.enabled);
        result.put("launchable", launchable.contains(pkg.packageName));
        result.put("versionName", pkg.versionName != null ? pkg.versionName : "");
        result.put("versionCode", versionCodeOf(pkg));
        result.put("firstInstallTime", pkg.firstInstallTime);
        result.put("lastUpdateTime", pkg.lastUpdateTime);
        result.put("installer", installerPackage(pm, pkg.packageName));

        if (app != null) {
            result.put("uid", app.uid);
            result.put("targetSdk", app.targetSdkVersion);
            if (Build.VERSION.SDK_INT >= 24) {
                result.put("minSdk", app.minSdkVersion);
            }
            result.put("dataDir", app.dataDir != null ? app.dataDir : "");
            result.put("apkSize", totalApkSize(app));

            JSONArray apks = new JSONArray();
            if (app.sourceDir != null) {
                apks.put(apkEntry(app.sourceDir));
            }
            if (app.splitSourceDirs != null) {
                for (String split : app.splitSourceDirs) {
                    if (split != null) {
                        apks.put(apkEntry(split));
                    }
                }
            }
            result.put("apkPaths", apks);
        }

        JSONArray perms = new JSONArray();
        if (pkg.requestedPermissions != null) {
            int[] permFlags = pkg.requestedPermissionsFlags;
            for (int i = 0; i < pkg.requestedPermissions.length; i++) {
                String name = pkg.requestedPermissions[i];
                if (name == null) {
                    continue;
                }
                boolean granted = permFlags != null
                        && i < permFlags.length
                        && (permFlags[i] & PackageInfo.REQUESTED_PERMISSION_GRANTED) != 0;
                JSONObject p = new JSONObject();
                p.put("name", name);
                p.put("granted", granted);
                perms.put(p);
            }
        }
        result.put("permissions", perms);

        JSONArray activities = new JSONArray();
        if (pkg.activities != null) {
            for (ActivityInfo info : pkg.activities) {
                if (info != null && info.name != null) {
                    JSONObject item = new JSONObject();
                    item.put("name", info.name);
                    item.put("exported", info.exported);
                    item.put("enabled", info.enabled);
                    activities.put(item);
                }
            }
        }
        result.put("activities", activities);

        JSONArray services = new JSONArray();
        if (pkg.services != null) {
            for (ServiceInfo info : pkg.services) {
                if (info != null && info.name != null) {
                    JSONObject item = new JSONObject();
                    item.put("name", info.name);
                    item.put("exported", info.exported);
                    item.put("enabled", info.enabled);
                    services.put(item);
                }
            }
        }
        result.put("services", services);

        JSONArray receivers = new JSONArray();
        if (pkg.receivers != null) {
            for (ActivityInfo info : pkg.receivers) {
                if (info != null && info.name != null) {
                    JSONObject item = new JSONObject();
                    item.put("name", info.name);
                    item.put("exported", info.exported);
                    item.put("enabled", info.enabled);
                    receivers.put(item);
                }
            }
        }
        result.put("receivers", receivers);

        JSONArray providers = new JSONArray();
        if (pkg.providers != null) {
            for (ProviderInfo info : pkg.providers) {
                if (info != null && info.name != null) {
                    JSONObject item = new JSONObject();
                    item.put("name", info.name);
                    item.put("exported", info.exported);
                    item.put("enabled", info.enabled);
                    if (info.authority != null) {
                        item.put("authority", info.authority);
                    }
                    providers.put(item);
                }
            }
        }
        result.put("providers", providers);

        return result;
    }

    private static Set<String> queryLaunchablePackages(PackageManager pm) {
        Intent intent = new Intent(Intent.ACTION_MAIN);
        intent.addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> resolved = pm.queryIntentActivities(intent, 0);
        Set<String> set = new HashSet<>();
        if (resolved != null) {
            for (ResolveInfo info : resolved) {
                if (info != null && info.activityInfo != null && info.activityInfo.packageName != null) {
                    set.add(info.activityInfo.packageName);
                }
            }
        }
        return set;
    }

    private static String safeLabel(PackageManager pm, ApplicationInfo app, String fallback) {
        try {
            CharSequence label = pm.getApplicationLabel(app);
            if (label != null) {
                String text = label.toString().trim();
                if (!text.isEmpty()) {
                    return text;
                }
            }
        } catch (Exception | LinkageError ignored) {
            // Fall back to package name.
        }
        return fallback;
    }

    @SuppressWarnings("deprecation")
    private static long versionCodeOf(PackageInfo pkg) {
        if (Build.VERSION.SDK_INT >= 28) {
            return pkg.getLongVersionCode();
        }
        return pkg.versionCode;
    }

    @SuppressWarnings("deprecation")
    private static String installerPackage(PackageManager pm, String packageId) {
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                String installer = pm.getInstallSourceInfo(packageId).getInstallingPackageName();
                return installer != null ? installer : "";
            }
            String installer = pm.getInstallerPackageName(packageId);
            return installer != null ? installer : "";
        } catch (Exception | LinkageError ignored) {
            return "";
        }
    }

    private static long totalApkSize(ApplicationInfo app) {
        long total = fileSize(app.sourceDir);
        if (app.splitSourceDirs != null) {
            for (String split : app.splitSourceDirs) {
                total += fileSize(split);
            }
        }
        return total;
    }

    private static long fileSize(String path) {
        if (path == null || path.isEmpty()) {
            return 0;
        }
        File f = new File(path);
        return f.isFile() ? f.length() : 0;
    }

    private static JSONObject apkEntry(String path) throws Exception {
        JSONObject obj = new JSONObject();
        obj.put("path", path);
        obj.put("size", fileSize(path));
        return obj;
    }
}
