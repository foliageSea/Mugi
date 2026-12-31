package dev.mugi.agent;

import android.content.Context;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * Unified device-side agent entry point executed under app_process (shell UID).
 *
 * Supported commands:
 *   apps-list
 *   app-icons-batch <pkg1> [pkg2 ...]
 *   app-details <pkg>
 *   files-list <path>
 *   files-search <path> <query> [limit]
 *   thumbnail <path> [size]
 *   media-scan <path>
 */
public final class Main {
    private Main() {}

    public static void main(String[] args) {
        if (args.length < 1) {
            System.err.println("mugi-agent: missing subcommand");
            System.exit(2);
            return;
        }
        String command = args[0];
        try {
            switch (command) {
                case "apps-list": {
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(AppInspector.listApps(ctx));
                    break;
                }
                case "app-icons-batch": {
                    if (args.length < 2) {
                        System.err.println("mugi-agent: expected at least one package ID");
                        System.exit(2);
                        return;
                    }
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(AppInspector.batchIcons(
                            ctx,
                            Arrays.asList(args).subList(1, args.length),
                            AppInspector.DEFAULT_ICON_SIZE));
                    break;
                }
                case "app-details": {
                    if (args.length != 2) {
                        System.err.println("mugi-agent: expected one package ID");
                        System.exit(2);
                        return;
                    }
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(AppInspector.appDetails(ctx, args[1]));
                    break;
                }
                case "files-list": {
                    if (args.length != 2) {
                        System.err.println("mugi-agent: expected directory path");
                        System.exit(2);
                        return;
                    }
                    writeJson(FileAgent.listFiles(args[1]));
                    break;
                }
                case "files-search": {
                    if (args.length < 3 || args.length > 4) {
                        System.err.println("mugi-agent: expected <path> <query> [limit]");
                        System.exit(2);
                        return;
                    }
                    int limit = args.length == 4 ? Integer.parseInt(args[3]) : 100;
                    writeJson(FileAgent.searchFiles(args[1], args[2], limit));
                    break;
                }
                case "thumbnail": {
                    if (args.length < 2 || args.length > 3) {
                        System.err.println("mugi-agent: expected <path> [size]");
                        System.exit(2);
                        return;
                    }
                    int size = args.length == 3 ? Integer.parseInt(args[2]) : 160;
                    Context ctx = ContextBootstrap.foregroundContext();
                    FileAgent.ThumbnailResult thumb = FileAgent.thumbnail(ctx, args[1], size);
                    writeBytes(thumb.bytes);
                    break;
                }
                case "media-scan": {
                    if (args.length != 2) {
                        System.err.println("mugi-agent: expected file path");
                        System.exit(2);
                        return;
                    }
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(FileAgent.mediaScan(ctx, args[1]));
                    break;
                }
                default:
                    System.err.println("mugi-agent: unknown subcommand: " + command);
                    System.exit(2);
            }
        } catch (IllegalArgumentException e) {
            System.err.println("mugi-agent: " + e.getMessage());
            System.exit(2);
        } catch (Exception | LinkageError e) {
            System.err.println("mugi-agent: " + e);
            System.exit(1);
        }
    }

    private static void writeJson(JSONObject obj) throws Exception {
        byte[] bytes = obj.toString().getBytes(StandardCharsets.UTF_8);
        writeBytes(bytes);
    }

    private static void writeBytes(byte[] bytes) throws Exception {
        System.out.write(bytes);
        System.out.flush();
        if (System.out.checkError()) {
            throw new IllegalStateException("stdout write failed");
        }
    }
}
