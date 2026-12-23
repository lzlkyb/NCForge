package com.yonyou.studio.mdp.database.logger;

/** Routes vendor DAO messages through the same headless logger as the publish service. */
public final class Logger {
    private Logger() {}

    public static void info(String message) {
        com.yonyou.studio.mdp.services.logger.Logger.info(message);
    }

    public static void warning(String message) {
        com.yonyou.studio.mdp.services.logger.Logger.warning(message);
    }

    public static void error(String message) {
        com.yonyou.studio.mdp.services.logger.Logger.error(message);
    }

    public static void error(String message, Throwable cause) {
        com.yonyou.studio.mdp.services.logger.Logger.error(message, cause);
    }

    public static void setThreadState(String state) {
        // Studio's DAO logger does not use this legacy entry point.
    }
}
