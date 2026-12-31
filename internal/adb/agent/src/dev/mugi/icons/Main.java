package dev.mugi.icons;

import android.content.pm.PackageManager;

import dev.mugi.agent.AppInspector;
import dev.mugi.agent.ContextBootstrap;

/** Runs as the ADB shell UID under app_process, not as an installed Android application. */
public final class Main {
    private Main() {}

    public static void main(String[] args) {
        if (args.length != 1 || !ContextBootstrap.isValidPackage(args[0])) {
            System.err.println("app-icons: expected one Android package ID");
            System.exit(2);
            return;
        }

        try {
            byte[] png = AppInspector.renderIconPng(
                    ContextBootstrap.foregroundContext(),
                    args[0],
                    AppInspector.DEFAULT_ICON_SIZE);
            // Do not write anything until lookup, rendering and encoding have all succeeded.
            System.out.write(png);
            System.out.flush();
            if (System.out.checkError()) {
                throw new IllegalStateException("could not write PNG");
            }
            // Exit explicitly so vendor framework non-daemon threads (e.g. Flyme EmsMonitor) cannot hang app_process.
            System.exit(0);
        } catch (PackageManager.NameNotFoundException e) {
            System.err.println("app-icons: package not found: " + args[0]);
            System.exit(1);
        } catch (Exception | LinkageError e) {
            System.err.println("app-icons: " + e);
            System.exit(1);
        }
    }
}
