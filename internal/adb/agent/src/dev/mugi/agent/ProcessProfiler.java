package dev.mugi.agent;

import android.app.ActivityManager;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Debug;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Collects per-app running process memory (PSS/RSS), threads, and importance. */
public final class ProcessProfiler {
    private static final int MAX_PROCESSES = 120;

    private ProcessProfiler() {}

    public static JSONObject listProcesses(Context context) throws Exception {
        ActivityManager am = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        PackageManager pm = context.getPackageManager();
        if (am == null) {
            throw new IllegalStateException("ActivityManager unavailable");
        }

        ActivityManager.MemoryInfo memInfo = new ActivityManager.MemoryInfo();
        am.getMemoryInfo(memInfo);

        List<ActivityManager.RunningAppProcessInfo> running = am.getRunningAppProcesses();
        if (running == null) {
            running = Collections.emptyList();
        }

        int count = Math.min(running.size(), MAX_PROCESSES);
        int[] pids = new int[count];
        for (int i = 0; i < count; i++) {
            pids[i] = running.get(i).pid;
        }
        Debug.MemoryInfo[] procMem = count > 0 ? am.getProcessMemoryInfo(pids) : new Debug.MemoryInfo[0];

        Map<String, String> labelCache = new HashMap<>();
        List<ProcEntry> entries = new ArrayList<>(count);
        for (int i = 0; i < count; i++) {
            ActivityManager.RunningAppProcessInfo proc = running.get(i);
            String pkg = proc.pkgList != null && proc.pkgList.length > 0
                    ? proc.pkgList[0]
                    : proc.processName;
            String appName = labelCache.get(pkg);
            if (appName == null) {
                appName = safeLabel(pm, pkg);
                labelCache.put(pkg, appName);
            }
            int pssKb = (procMem != null && i < procMem.length && procMem[i] != null)
                    ? procMem[i].getTotalPss()
                    : 0;
            ProcStatus status = readProcStatus(proc.pid);
            entries.add(new ProcEntry(
                    proc.pid,
                    proc.uid,
                    proc.processName != null ? proc.processName : pkg,
                    pkg,
                    appName,
                    importanceLabel(proc.importance),
                    pssKb,
                    status.rssKb,
                    status.threads));
        }

        entries.sort((a, b) -> Integer.compare(
                b.pssKb > 0 ? b.pssKb : b.rssKb,
                a.pssKb > 0 ? a.pssKb : a.rssKb));

        JSONArray arr = new JSONArray();
        for (ProcEntry e : entries) {
            JSONObject obj = new JSONObject();
            obj.put("pid", e.pid);
            obj.put("uid", e.uid);
            obj.put("processName", e.processName);
            obj.put("packageName", e.packageName);
            obj.put("appName", e.appName);
            obj.put("importance", e.importance);
            obj.put("pssKb", e.pssKb);
            obj.put("rssKb", e.rssKb);
            obj.put("threads", e.threads);
            arr.put(obj);
        }

        JSONObject result = new JSONObject();
        result.put("totalMemoryKb", memInfo.totalMem / 1024L);
        result.put("availableMemoryKb", memInfo.availMem / 1024L);
        result.put("lowMemory", memInfo.lowMemory);
        result.put("processes", arr);
        return result;
    }

    private static String safeLabel(PackageManager pm, String pkg) {
        if (pkg == null || pkg.isEmpty()) {
            return "";
        }
        try {
            ApplicationInfo app = pm.getApplicationInfo(pkg, 0);
            CharSequence label = pm.getApplicationLabel(app);
            if (label != null && label.length() > 0) {
                return label.toString().trim();
            }
        } catch (Exception | LinkageError ignored) {
            // Fall back to package name.
        }
        return pkg;
    }

    @SuppressWarnings("deprecation")
    private static String importanceLabel(int importance) {
        if (importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND) {
            return "foreground";
        }
        if (importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE) {
            return "visible";
        }
        if (importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_SERVICE) {
            return "service";
        }
        if (importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_CACHED) {
            return "cached";
        }
        return "background";
    }

    private static ProcStatus readProcStatus(int pid) {
        int rssKb = 0;
        int threads = 0;
        File statusFile = new File("/proc/" + pid + "/status");
        if (!statusFile.canRead()) {
            return new ProcStatus(0, 0);
        }
        try (BufferedReader reader = new BufferedReader(new FileReader(statusFile))) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.startsWith("VmRSS:")) {
                    rssKb = parseLeadingInt(line.substring(6));
                } else if (line.startsWith("Threads:")) {
                    threads = parseLeadingInt(line.substring(8));
                }
            }
        } catch (Exception ignored) {
            // Process may have exited or denied /proc access.
        }
        return new ProcStatus(rssKb, threads);
    }

    private static int parseLeadingInt(String raw) {
        String trimmed = raw.trim();
        int end = 0;
        while (end < trimmed.length() && Character.isDigit(trimmed.charAt(end))) {
            end++;
        }
        if (end == 0) {
            return 0;
        }
        try {
            return Integer.parseInt(trimmed.substring(0, end));
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    private static final class ProcStatus {
        final int rssKb;
        final int threads;

        ProcStatus(int rssKb, int threads) {
            this.rssKb = rssKb;
            this.threads = threads;
        }
    }

    private static final class ProcEntry {
        final int pid;
        final int uid;
        final String processName;
        final String packageName;
        final String appName;
        final String importance;
        final int pssKb;
        final int rssKb;
        final int threads;

        ProcEntry(
                int pid,
                int uid,
                String processName,
                String packageName,
                String appName,
                String importance,
                int pssKb,
                int rssKb,
                int threads) {
            this.pid = pid;
            this.uid = uid;
            this.processName = processName;
            this.packageName = packageName;
            this.appName = appName;
            this.importance = importance;
            this.pssKb = pssKb;
            this.rssKb = rssKb;
            this.threads = threads;
        }
    }
}
