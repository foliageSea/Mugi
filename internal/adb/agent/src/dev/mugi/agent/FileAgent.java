package dev.mugi.agent;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.graphics.drawable.Drawable;
import android.media.ExifInterface;
import android.media.MediaMetadataRetriever;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.webkit.MimeTypeMap;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** Structured file listing, recursive search, on-device thumbnails, and MediaScanner. */
public final class FileAgent {
    private static final int DEFAULT_THUMB_SIZE = 160;
    private static final int MAX_THUMB_SIZE = 320;
    private static final int MAX_SEARCH_LIMIT = 200;
    private static final int MAX_SEARCH_VISITED = 15000;
    private static final int MAX_SEARCH_DEPTH = 12;

    private static final Set<String> IMAGE_EXTS = new HashSet<>(Arrays.asList(
            "jpg", "jpeg", "png", "webp", "gif", "bmp", "heic", "heif"));
    private static final Set<String> VIDEO_EXTS = new HashSet<>(Arrays.asList(
            "mp4", "mkv", "webm", "mov", "3gp", "avi", "m4v", "ts"));

    private FileAgent() {}

    public static final class ThumbnailResult {
        public final byte[] bytes;
        public final String mime;

        public ThumbnailResult(byte[] bytes, String mime) {
            this.bytes = bytes;
            this.mime = mime;
        }
    }

    public static JSONObject listFiles(String rawPath) throws Exception {
        File dir = ContextBootstrap.resolveStoragePath(rawPath);
        if (!dir.exists() || !dir.isDirectory()) {
            throw new IllegalArgumentException("directory does not exist: " + rawPath);
        }
        File[] children = dir.listFiles();
        JSONArray items = new JSONArray();
        if (children != null) {
            for (File child : children) {
                String name = child.getName();
                if (".".equals(name) || "..".equals(name)) {
                    continue;
                }
                boolean isDir = child.isDirectory();
                JSONObject item = new JSONObject();
                item.put("name", name);
                item.put("size", isDir ? 0 : child.length());
                item.put("isDir", isDir);
                item.put("mtime", child.lastModified() / 1000L);
                if (!isDir) {
                    String mime = guessMime(name);
                    if (mime != null) {
                        item.put("mime", mime);
                    }
                }
                items.put(item);
            }
        }
        JSONObject result = new JSONObject();
        result.put("path", normalizeLogicalPath(rawPath));
        result.put("files", items);
        return result;
    }

    public static JSONObject searchFiles(String rawPath, String query, int limit) throws Exception {
        File root = ContextBootstrap.resolveStoragePath(rawPath);
        if (!root.exists() || !root.isDirectory()) {
            throw new IllegalArgumentException("directory does not exist: " + rawPath);
        }
        String needle = query != null ? query.trim().toLowerCase(Locale.ROOT) : "";
        if (needle.isEmpty()) {
            throw new IllegalArgumentException("search query is empty");
        }
        int clampedLimit = Math.max(1, Math.min(limit <= 0 ? 100 : limit, MAX_SEARCH_LIMIT));
        String logicalRoot = normalizeLogicalPath(rawPath);

        ArrayDeque<SearchNode> queue = new ArrayDeque<>();
        queue.add(new SearchNode(root, logicalRoot, 0));
        JSONArray results = new JSONArray();
        int visited = 0;

        while (!queue.isEmpty() && results.length() < clampedLimit && visited < MAX_SEARCH_VISITED) {
            SearchNode current = queue.poll();
            File[] children = current.file.listFiles();
            if (children == null) {
                continue;
            }
            for (File child : children) {
                if (visited >= MAX_SEARCH_VISITED || results.length() >= clampedLimit) {
                    break;
                }
                visited++;
                String name = child.getName();
                if (".".equals(name) || "..".equals(name)) {
                    continue;
                }
                String childPath = current.logicalPath.equals("/")
                        ? "/" + name
                        : current.logicalPath + "/" + name;
                boolean isDir = child.isDirectory();
                if (name.toLowerCase(Locale.ROOT).contains(needle)) {
                    JSONObject item = new JSONObject();
                    item.put("path", childPath);
                    item.put("name", name);
                    item.put("size", isDir ? 0 : child.length());
                    item.put("isDir", isDir);
                    item.put("mtime", child.lastModified() / 1000L);
                    if (!isDir) {
                        String mime = guessMime(name);
                        if (mime != null) {
                            item.put("mime", mime);
                        }
                    }
                    results.put(item);
                }
                if (isDir && current.depth < MAX_SEARCH_DEPTH) {
                    queue.add(new SearchNode(child, childPath, current.depth + 1));
                }
            }
        }

        JSONObject result = new JSONObject();
        result.put("path", logicalRoot);
        result.put("query", query.trim());
        result.put("truncated", results.length() >= clampedLimit || visited >= MAX_SEARCH_VISITED);
        result.put("results", results);
        return result;
    }

    public static ThumbnailResult thumbnail(Context context, String rawPath, int size) throws Exception {
        File file = ContextBootstrap.resolveStoragePath(rawPath);
        if (!file.exists() || !file.isFile()) {
            throw new IllegalArgumentException("file not found: " + rawPath);
        }
        int targetSize = Math.max(32, Math.min(size <= 0 ? DEFAULT_THUMB_SIZE : size, MAX_THUMB_SIZE));
        String ext = extensionOf(file.getName());
        if (IMAGE_EXTS.contains(ext)) {
            return imageThumbnail(file, targetSize, "png".equals(ext) || "webp".equals(ext));
        }
        if (VIDEO_EXTS.contains(ext)) {
            return videoThumbnail(file, targetSize);
        }
        if ("apk".equals(ext)) {
            return apkThumbnail(context, file, targetSize);
        }
        throw new IllegalArgumentException("unsupported thumbnail format: " + ext);
    }

    @SuppressWarnings("deprecation")
    public static JSONObject mediaScan(Context context, String rawPath) throws Exception {
        File file = ContextBootstrap.resolveStoragePath(rawPath);
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<String> scannedUri = new AtomicReference<>("");
        try {
            MediaScannerConnection.scanFile(
                    context,
                    new String[] { file.getAbsolutePath() },
                    null,
                    (scannedPath, uri) -> {
                        if (uri != null) {
                            scannedUri.set(uri.toString());
                        }
                        latch.countDown();
                    });
            latch.await(3, TimeUnit.SECONDS);
        } catch (Exception | LinkageError ignored) {
            // Fall back to legacy broadcast below.
        }
        if (scannedUri.get().isEmpty()) {
            try {
                Intent broadcast = new Intent(Intent.ACTION_MEDIA_SCANNER_SCAN_FILE, Uri.fromFile(file));
                context.sendBroadcast(broadcast);
            } catch (Exception | LinkageError ignored) {
                // Best effort.
            }
        }
        JSONObject result = new JSONObject();
        result.put("ok", true);
        result.put("path", normalizeLogicalPath(rawPath));
        result.put("uri", scannedUri.get());
        return result;
    }

    private static ThumbnailResult imageThumbnail(File file, int targetSize, boolean preserveAlpha)
            throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getAbsolutePath(), bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            throw new IllegalStateException("could not decode image bounds");
        }
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = calculateInSampleSize(bounds.outWidth, bounds.outHeight, targetSize);
        opts.inPreferredConfig = preserveAlpha ? Bitmap.Config.ARGB_8888 : Bitmap.Config.RGB_565;
        Bitmap decoded = BitmapFactory.decodeFile(file.getAbsolutePath(), opts);
        if (decoded == null) {
            throw new IllegalStateException("could not decode image");
        }
        Bitmap rotated = applyExifRotation(decoded, file);
        Bitmap scaled = scaleDown(rotated, targetSize);
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            boolean usePng = preserveAlpha && scaled.hasAlpha();
            Bitmap.CompressFormat format = usePng
                    ? Bitmap.CompressFormat.PNG
                    : Bitmap.CompressFormat.JPEG;
            int quality = usePng ? 100 : 80;
            if (!scaled.compress(format, quality, out)) {
                throw new IllegalStateException("thumbnail compression failed");
            }
            return new ThumbnailResult(out.toByteArray(), usePng ? "image/png" : "image/jpeg");
        } finally {
            if (scaled != rotated) {
                scaled.recycle();
            }
            if (rotated != decoded) {
                rotated.recycle();
            }
            decoded.recycle();
        }
    }

    private static ThumbnailResult videoThumbnail(File file, int targetSize) throws Exception {
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        Bitmap frame = null;
        Bitmap scaled = null;
        try {
            retriever.setDataSource(file.getAbsolutePath());
            frame = retriever.getFrameAtTime(1_000_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
            if (frame == null) {
                frame = retriever.getFrameAtTime();
            }
            if (frame == null) {
                throw new IllegalStateException("could not extract video frame");
            }
            scaled = scaleDown(frame, targetSize);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (!scaled.compress(Bitmap.CompressFormat.JPEG, 80, out)) {
                throw new IllegalStateException("video thumbnail compression failed");
            }
            return new ThumbnailResult(out.toByteArray(), "image/jpeg");
        } finally {
            if (scaled != null && scaled != frame) {
                scaled.recycle();
            }
            if (frame != null) {
                frame.recycle();
            }
            try {
                retriever.release();
            } catch (Exception ignored) {
                // Ignore release errors.
            }
        }
    }

    private static ThumbnailResult apkThumbnail(Context context, File file, int targetSize)
            throws Exception {
        PackageManager pm = context.getPackageManager();
        PackageInfo info = pm.getPackageArchiveInfo(file.getAbsolutePath(), 0);
        if (info == null || info.applicationInfo == null) {
            throw new IllegalStateException("could not inspect APK archive");
        }
        ApplicationInfo app = info.applicationInfo;
        app.sourceDir = file.getAbsolutePath();
        app.publicSourceDir = file.getAbsolutePath();
        Drawable icon = app.loadIcon(pm);
        if (icon == null) {
            throw new IllegalStateException("APK has no icon");
        }
        return new ThumbnailResult(AppInspector.drawableToPng(icon, targetSize), "image/png");
    }

    private static int calculateInSampleSize(int width, int height, int reqSize) {
        int sample = 1;
        while ((width / sample) >= reqSize * 2 && (height / sample) >= reqSize * 2) {
            sample *= 2;
        }
        return Math.max(1, sample);
    }

    private static Bitmap applyExifRotation(Bitmap bitmap, File file) {
        try {
            ExifInterface exif = new ExifInterface(file.getAbsolutePath());
            int orientation = exif.getAttributeInt(
                    ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            int degrees = 0;
            switch (orientation) {
                case ExifInterface.ORIENTATION_ROTATE_90:
                    degrees = 90;
                    break;
                case ExifInterface.ORIENTATION_ROTATE_180:
                    degrees = 180;
                    break;
                case ExifInterface.ORIENTATION_ROTATE_270:
                    degrees = 270;
                    break;
                default:
                    return bitmap;
            }
            Matrix matrix = new Matrix();
            matrix.postRotate(degrees);
            return Bitmap.createBitmap(
                    bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), matrix, true);
        } catch (Exception | LinkageError ignored) {
            return bitmap;
        }
    }

    private static Bitmap scaleDown(Bitmap source, int maxSide) {
        int width = source.getWidth();
        int height = source.getHeight();
        int longest = Math.max(width, height);
        if (longest <= maxSide || longest <= 0) {
            return source;
        }
        float ratio = (float) maxSide / (float) longest;
        int targetW = Math.max(1, Math.round(width * ratio));
        int targetH = Math.max(1, Math.round(height * ratio));
        return Bitmap.createScaledBitmap(source, targetW, targetH, true);
    }

    private static String extensionOf(String name) {
        int dot = name.lastIndexOf('.');
        if (dot < 0 || dot == name.length() - 1) {
            return "";
        }
        return name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    private static String guessMime(String name) {
        String ext = extensionOf(name);
        if (ext.isEmpty()) {
            return null;
        }
        if ("apk".equals(ext)) {
            return "application/vnd.android.package-archive";
        }
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
    }

    private static String normalizeLogicalPath(String rawPath) {
        String trimmed = rawPath.trim();
        while (trimmed.length() > 1 && trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        return trimmed;
    }

    private static final class SearchNode {
        final File file;
        final String logicalPath;
        final int depth;

        SearchNode(File file, String logicalPath, int depth) {
            this.file = file;
            this.logicalPath = logicalPath;
            this.depth = depth;
        }
    }
}
