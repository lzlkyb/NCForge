package com.yonyou.studio.mdp.services.logger;

/** Supplies the Studio logger's static API without initializing the Eclipse workbench. */
public final class Logger {
    private Logger() {}

    public static void info(String message) {
        System.err.println(message);
    }

    public static void warning(String message) {
        System.err.println(message);
    }

    public static void error(String message) {
        System.err.println(message);
    }

    public static void error(String message, Throwable cause) {
        System.err.println(message);
        if (cause != null) cause.printStackTrace(System.err);
    }
}
