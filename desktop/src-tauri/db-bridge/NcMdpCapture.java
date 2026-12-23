import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Pattern;
import javax.sql.rowset.CachedRowSet;
import javax.sql.rowset.RowSetProvider;

final class NcMdpCapture {
    private static final int MAX_SQL_CHARS = 2 * 1024 * 1024;
    private static final int MAX_STEPS = 6000;
    private static final int MAX_READS = 512;
    private static final int MAX_ROWS = 4096;
    private static final Pattern READ = Pattern.compile("(?is)^\\s*select\\s+.+");
    private static final Pattern WRITE = Pattern.compile(
            "(?is)^\\s*(?:insert\\s+into|update|delete\\s+from)\\s+md_[a-z0-9_]+(?=\\s|\\().+");
    private final Connection db;
    final List<Sql> writes = new ArrayList<>();
    final List<Read> reads = new ArrayList<>();
    private boolean committed;
    private boolean rejected;
    private int capturedChars;

    NcMdpCapture(Connection db) {
        this.db = db;
    }

    Connection connection() {
        return proxy(Connection.class, new InvocationHandler() {
            @Override public Object invoke(Object self, Method method, Object[] args) throws SQLException {
                switch (method.getName()) {
                case "getAutoCommit":
                case "isClosed": return false;
                case "setAutoCommit":
                case "close": return null; // The bridge owns the real read-only transaction.
                case "commit": committed = true; return null;
                case "rollback": rejected = true; return null;
                case "getMetaData": return metadata();
                case "createStatement":
                    if (args == null) return proxy(Statement.class, new Recorder(null));
                    break;
                case "prepareStatement":
                    if (args != null && args.length == 1) return proxy(PreparedStatement.class, new Recorder((String) args[0]));
                    break;
                default: break;
                }
                throw unsupported(method);
            }
        });
    }

    private DatabaseMetaData metadata() {
        return proxy(DatabaseMetaData.class, new InvocationHandler() {
            @Override public Object invoke(Object self, Method query, Object[] args) throws SQLException {
                if (query.getName().equals("getDatabaseProductName")) return "Oracle";
                throw unsupported(query);
            }
        });
    }

    void ensureComplete() throws SQLException {
        if (!committed || rejected) throw new SQLException("官方发布器未完整生成可核对的写入计划");
    }

    private SQLException unsupported(Method method) {
        return reject("官方 MDP 使用了当前预演未支持的 JDBC 操作 " + method.getName());
    }

    private SQLException reject(String message) {
        rejected = true;
        return new SQLException(message);
    }

    private void append(Sql sql) throws SQLException {
        if (!WRITE.matcher(sql.text).matches()) {
            throw reject("官方发布器生成了元数据登记范围以外的写入语句");
        }
        int chars = sql.text.length();
        for (Bind bind : sql.binds) chars += bind.display().length();
        if (writes.size() >= MAX_STEPS || chars > MAX_SQL_CHARS - capturedChars) {
            throw reject("发布语句超出单组件预演上限");
        }
        capturedChars += chars;
        writes.add(sql);
    }

    private CachedRowSet query(Sql sql) throws SQLException {
        if (!READ.matcher(sql.text).matches() || reads.size() >= MAX_READS) {
            throw reject("官方 MDP 查询超出可核对范围");
        }
        try {
            CachedRowSet rows = load(db, sql);
            reads.add(new Read(sql, digest(rows)));
            return rows;
        } catch (SQLException error) {
            rejected = true;
            throw error;
        }
    }

    private class Recorder implements InvocationHandler {
        private final String prepared;
        private final Map<Integer, Bind> binds = new TreeMap<>();
        private final List<Sql> batch = new ArrayList<>();

        Recorder(String prepared) {
            this.prepared = prepared;
        }

        @Override public Object invoke(Object self, Method method, Object[] args) throws SQLException {
            String operation = method.getName();
            switch (operation) {
            case "close": return null;
            case "clearParameters": binds.clear(); return null;
            case "clearBatch": batch.clear(); return null;
            case "addBatch":
                if (batch.size() >= MAX_STEPS) throw reject("官方批量语句超出预演上限");
                batch.add(sql(args));
                return null;
            case "executeBatch":
                int[] counts = new int[batch.size()];
                for (Sql entry : batch) append(entry);
                Arrays.fill(counts, 1);
                batch.clear();
                return counts;
            case "executeQuery": return query(sql(args));
            case "execute": append(sql(args)); return false;
            case "executeUpdate": append(sql(args)); return 1;
            case "setString": case "setInt": case "setLong": case "setBoolean":
            case "setDouble": case "setFloat": case "setBigDecimal": case "setNull":
                if (prepared == null || args.length != 2) throw unsupported(method);
                int index = (Integer) args[0];
                binds.put(index, new Bind(index, operation, args[1]));
                return null;
            default: throw unsupported(method);
            }
        }

        private Sql sql(Object[] args) throws SQLException {
            if (prepared == null && args != null && args.length == 1 && args[0] instanceof String) {
                return new Sql((String) args[0], new ArrayList<Bind>());
            }
            if (prepared != null && (args == null || args.length == 0)) {
                return new Sql(prepared, new ArrayList<>(binds.values()));
            }
            throw reject("官方 MDP 使用了当前预演未支持的 SQL 参数");
        }
    }

    static final class Sql {
        final String text;
        final List<Bind> binds;

        Sql(String text, List<Bind> binds) {
            this.text = text;
            this.binds = binds;
        }

        PreparedStatement prepare(Connection connection) throws SQLException {
            PreparedStatement statement = connection.prepareStatement(text);
            try {
                statement.setQueryTimeout(30);
                for (Bind bind : binds) bind.apply(statement);
                return statement;
            } catch (SQLException error) {
                statement.close();
                throw error;
            }
        }

        void apply(Connection connection) throws SQLException {
            try (PreparedStatement statement = prepare(connection)) {
                statement.executeUpdate();
            }
        }
    }

    static final class Bind {
        final int index;
        final String method;
        final Object value;

        Bind(int index, String method, Object value) {
            this.index = index;
            this.method = method;
            this.value = value;
        }

        String display() {
            return method.equals("setNull") ? "NULL (JDBC " + value + ")" : method + " · " + value;
        }

        void apply(PreparedStatement sql) throws SQLException {
            switch (method) {
            case "setString": sql.setString(index, (String) value); return;
            case "setInt": sql.setInt(index, (Integer) value); return;
            case "setLong": sql.setLong(index, (Long) value); return;
            case "setBoolean": sql.setBoolean(index, (Boolean) value); return;
            case "setDouble": sql.setDouble(index, (Double) value); return;
            case "setFloat": sql.setFloat(index, (Float) value); return;
            case "setBigDecimal": sql.setBigDecimal(index, (java.math.BigDecimal) value); return;
            case "setNull": sql.setNull(index, (Integer) value); return;
            default: throw new SQLException("不支持的绑定 " + method);
            }
        }
    }

    static final class Read {
        final Sql sql;
        final byte[] hash;

        Read(Sql sql, byte[] hash) {
            this.sql = sql;
            this.hash = hash;
        }

        boolean matches(Connection connection) throws SQLException {
            try (CachedRowSet rows = load(connection, sql)) {
                return Arrays.equals(hash, digest(rows));
            }
        }
    }

    private static CachedRowSet load(Connection connection, Sql sql) throws SQLException {
        try (PreparedStatement statement = sql.prepare(connection)) {
            statement.setMaxRows(MAX_ROWS + 1);
            try (ResultSet result = statement.executeQuery()) {
                CachedRowSet rows = RowSetProvider.newFactory().createCachedRowSet();
                rows.populate(result);
                if (rows.size() > MAX_ROWS) {
                    rows.close();
                    throw new SQLException("MDP 查询超出单组件行数上限");
                }
                return rows;
            }
        }
    }

    private static byte[] digest(CachedRowSet rows) throws SQLException {
        try {
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            int columns = rows.getMetaData().getColumnCount();
            while (rows.next()) {
                for (int column = 1; column <= columns; column++) {
                    String value = rows.getString(column);
                    update(hash, value);
                }
            }
            rows.beforeFirst();
            return hash.digest();
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static void update(MessageDigest hash, String value) {
        if (value == null) {
            hash.update((byte) '-');
            return;
        }
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        hash.update(Integer.toString(bytes.length).getBytes(StandardCharsets.US_ASCII));
        hash.update((byte) ':');
        hash.update(bytes);
    }

    private static <T> T proxy(final Class<T> type, final InvocationHandler handler) {
        return type.cast(Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[] {type}, new InvocationHandler() {
            @Override public Object invoke(Object self, Method method, Object[] args) throws Throwable {
                if (method.getDeclaringClass() == Object.class) {
                    switch (method.getName()) {
                    case "toString": return "MDP preview " + type.getSimpleName();
                    case "hashCode": return System.identityHashCode(self);
                    case "equals": return self == args[0];
                    default: break;
                    }
                }
                return handler.invoke(self, method, args);
            }
        }));
    }
}
