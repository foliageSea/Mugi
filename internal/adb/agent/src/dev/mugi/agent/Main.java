package dev.mugi.agent;

import android.content.Context;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * Unified device-side agent entry point executed under app_process (shell UID).
 *
 * Supported commands:
 *   daemon
 *   apps-list
 *   app-icons-batch <pkg1> [pkg2 ...]
 *   app-details <pkg>
 *   files-list <path>
 *   files-search <path> <query> [limit]
 *   thumbnail <path> [size]
 *   media-scan <path>
 *   control-state
 *   control-action <action> [value]
 *   set-stream-volume <stream> <value>
 *   set-ringer-mode <normal|vibrate|silent>
 *   set-night-mode <auto|yes|no>
 *   clipboard-get
 *   clipboard-set <text>
 *   ui-hierarchy
 *   processes
 *   displays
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
                case "daemon": {
                    new DaemonServer().run();
                    break;
                }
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
                case "control-state": {
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(DeviceAgent.controlState(ctx));
                    break;
                }
                case "control-action": {
                    if (args.length < 2 || args.length > 3) {
                        System.err.println("mugi-agent: expected <action> [value]");
                        System.exit(2);
                        return;
                    }
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(DeviceAgent.controlAction(ctx, args[1], args.length == 3 ? args[2] : ""));
                    break;
                }
                case "set-stream-volume": {
                    if (args.length != 3) {
                        System.err.println("mugi-agent: expected <stream> <value>");
                        System.exit(2);
                        return;
                    }
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(DeviceAgent.setStreamVolume(ctx, args[1], Integer.parseInt(args[2])));
                    break;
                }
                case "set-ringer-mode": {
                    if (args.length != 2) {
                        System.err.println("mugi-agent: expected <normal|vibrate|silent>");
                        System.exit(2);
                        return;
                    }
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(DeviceAgent.setRingerMode(ctx, args[1]));
                    break;
                }
                case "set-night-mode": {
                    if (args.length != 2) {
                        System.err.println("mugi-agent: expected <auto|yes|no>");
                        System.exit(2);
                        return;
                    }
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(DeviceAgent.setNightMode(ctx, args[1]));
                    break;
                }
                case "clipboard-get": {
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(DeviceAgent.getClipboard(ctx));
                    break;
                }
                case "clipboard-set": {
                    if (args.length != 2) {
                        System.err.println("mugi-agent: expected text argument");
                        System.exit(2);
                        return;
                    }
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(DeviceAgent.setClipboard(ctx, args[1]));
                    break;
                }
                case "ui-hierarchy": {
                    Context ctx = ContextBootstrap.foregroundContext();
                    try {
                        writeJson(UiAgent.dumpHierarchy(ctx));
                    } finally {
                        UiAgent.disconnect();
                    }
                    break;
                }
                case "processes": {
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(ProcessProfiler.listProcesses(ctx));
                    break;
                }
                case "displays": {
                    Context ctx = ContextBootstrap.foregroundContext();
                    writeJson(UiAgent.listDisplays(ctx));
                    break;
                }
                default:
                    System.err.println("mugi-agent: unknown subcommand: " + command);
                    System.exit(2);
                    return;
            }
            // Exit explicitly after one-shot commands so OEM non-daemon threads cannot hang app_process.
            System.exit(0);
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
