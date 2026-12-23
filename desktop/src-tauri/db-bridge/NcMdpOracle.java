import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Hashtable;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Properties;

final class NcMdpOracle {
    private NcMdpOracle() {}

    static Connection connect(String[] args, int start) throws Exception {
        String url;
        String user;
        String password;
        String schema;
        switch (args[start]) {
        case "connect":
            url = args[start + 1];
            user = args[start + 2];
            password = args[start + 3];
            schema = args[start + 5];
            break;
        case "connectProp":
            Hashtable<?, ?> source = NcDbBridge.readDataSource(args[start + 1], args[start + 2]);
            url = Objects.toString(source.get("url"), "");
            user = Objects.toString(source.get("user"), "");
            password = Objects.toString(source.get("password"), "");
            schema = args[start + 4];
            if (!url.trim().equals(args[start + 5].trim()) || !user.equalsIgnoreCase(args[start + 6])) {
                throw new SQLException("prop.xml 数据源与已保存连接的地址或账号不一致，请先更新连接");
            }
            break;
        default: throw new IllegalArgumentException("无法识别已保存连接的登录方式");
        }
        if (!url.trim().toLowerCase(Locale.ROOT).startsWith("jdbc:oracle:thin:@")) {
            throw new SQLException("官方发布只接受 Oracle Thin 连接");
        }
        if (!schema.isEmpty() && !schema.matches("[A-Za-z][A-Za-z0-9_$#]{0,127}")) {
            throw new SQLException("当前 Schema 无法供 MDP 连接使用");
        }
        Properties options = new Properties();
        options.setProperty("user", user);
        options.setProperty("password", password);
        options.setProperty("oracle.net.CONNECT_TIMEOUT", "15000");
        options.setProperty("oracle.jdbc.ReadTimeout", "45000");
        Class.forName("oracle.jdbc.OracleDriver");
        Connection db;
        try {
            db = DriverManager.getConnection(url.trim(), options);
        } catch (SQLException error) {
            throw new SQLException("连接测试库失败，Oracle 错误码 " + error.getErrorCode());
        }
        try {
            db.setAutoCommit(false);
            if (!schema.isEmpty()) statement(db, "ALTER SESSION SET CURRENT_SCHEMA = " + schema);
            return db;
        } catch (SQLException error) {
            db.close();
            throw error;
        }
    }

    static Target begin(Connection db, boolean readOnly) throws SQLException {
        statement(db, readOnly ? "SET TRANSACTION READ ONLY" : "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
        String sql = "select sys_context('USERENV','DB_UNIQUE_NAME'), sys_context('USERENV','SERVICE_NAME'), "
                + "sys_context('USERENV','CURRENT_SCHEMA'), sys_context('USERENV','SESSION_USER') from dual";
        try (Statement query = db.createStatement()) {
            query.setQueryTimeout(20);
            try (ResultSet row = query.executeQuery(sql)) {
                if (!row.next()) throw new SQLException("无法读取实际 Oracle 目标");
                return new Target(row.getString(1), row.getString(2), row.getString(3), row.getString(4));
            }
        }
    }

    private static void statement(Connection db, String sql) throws SQLException {
        try (Statement statement = db.createStatement()) {
            statement.setQueryTimeout(20);
            statement.execute(sql);
        }
    }

    static List<String> versions(Connection db, Registration key) throws SQLException {
        List<String> versions = new ArrayList<>();
        String sql = "select version from md_component where id = ? and "
                + (key.industry == null ? "industry is null" : "industry = ?") + " and versiontype = ? order by version";
        try (PreparedStatement query = db.prepareStatement(sql)) {
            query.setQueryTimeout(20);
            query.setMaxRows(2);
            query.setString(1, key.id);
            if (key.industry == null) {
                query.setInt(2, key.versionType);
            } else {
                query.setString(2, key.industry);
                query.setInt(3, key.versionType);
            }
            try (ResultSet rows = query.executeQuery()) {
                while (rows.next()) {
                    String version = rows.getString(1);
                    if (version == null) throw new SQLException("目标库登记版本为空");
                    versions.add(Integer.toString(Integer.parseInt(version.trim())));
                }
            } catch (NumberFormatException error) {
                throw new SQLException("目标库登记版本格式异常");
            }
        }
        return versions;
    }

    static void replay(Connection db, Target expected, Registration key, List<String> baseline, NcMdpCapture capture)
            throws SQLException {
        if (!expected.equals(begin(db, false)) || !versions(db, key).equals(baseline)) {
            throw new SQLException("测试库、Schema 或组件登记版本已变化，请重新预演");
        }
        for (NcMdpCapture.Read read : capture.reads) {
            if (!read.matches(db)) throw new SQLException("官方发布所依赖的库内数据已变化，请重新预演");
        }
        for (NcMdpCapture.Sql step : capture.writes) step.apply(db);
        if (!key.matches(versions(db, key))) {
            throw new SQLException("执行后未找到预期的组件登记，本次事务将回滚");
        }
    }

    static final class Registration {
        final String id;
        final String version;
        final String industry;
        final int versionType;

        Registration(String id, String version, String industry, Integer versionType) {
            if (!id.matches("[A-Za-z0-9_-]{1,120}") || !version.matches("[0-9]{1,10}")
                    || (industry != null && !industry.isEmpty() && !industry.matches("[A-Za-z0-9_-]{1,40}"))
                    || versionType == null) {
                throw new IllegalArgumentException("无法核验 Studio 的组件登记键，请检查 BMF 的 id、version、industry 和 versionType");
            }
            this.id = id;
            this.version = version;
            this.industry = industry == null || industry.isEmpty() ? null : industry;
            this.versionType = versionType;
        }

        boolean matches(List<String> versions) {
            return versions.size() == 1 && versions.get(0).equals(version);
        }
    }

    static final class Target {
        final String database;
        final String schema;
        final String user;

        Target(String databaseName, String service, String schema, String user) throws SQLException {
            if (databaseName == null || service == null || schema == null || user == null) {
                throw new SQLException("实际 Oracle 目标信息不完整");
            }
            this.database = databaseName + " / " + service;
            this.schema = schema;
            this.user = user;
        }

        @Override public boolean equals(Object candidate) {
            if (!(candidate instanceof Target)) return false;
            Target other = (Target) candidate;
            return database.equals(other.database) && schema.equals(other.schema) && user.equals(other.user);
        }

        @Override public int hashCode() {
            return Objects.hash(database, schema, user);
        }
    }
}
