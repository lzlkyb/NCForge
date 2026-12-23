package com.yonyou.uap.studio.connection;

import java.sql.Connection;

// Compile-time signatures for the vendor ABI. This class is excluded from ncdb.jar.
public abstract class PoolFacade {
    public abstract Connection getConnection(String name);
    public abstract String getDefaultDataSourceName();
}
