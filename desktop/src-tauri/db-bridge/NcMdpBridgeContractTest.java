import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Types;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import javax.sql.rowset.CachedRowSet;
import javax.sql.rowset.RowSetMetaDataImpl;
import javax.sql.rowset.RowSetProvider;

public final class NcMdpBridgeContractTest {
    public static void main(String[] args) throws Exception {
        reviewedStatementsAreOnlyReplayedForIdenticalReads();
        if (args.length == 3) verifyInstalledStudio(Paths.get(args[0]), Paths.get(args[1]), Paths.get(args[2]));
        System.out.println("MDP JDBC contracts passed");
    }

    private static void reviewedStatementsAreOnlyReplayedForIdenticalReads() throws Exception {
        FakeJdbc db = new FakeJdbc();
        NcMdpCapture capture = new NcMdpCapture(db.connection());
        NcMdpOracle.Target target = new NcMdpOracle.Target("NC_TEST", "uat", "NC", "NC");
        NcMdpOracle.Registration key = new NcMdpOracle.Registration("component1", "2", "0", 0);
        try (Connection preview = capture.connection();
                Statement query = preview.createStatement();
                PreparedStatement insert = preview.prepareStatement("insert into md_component(id,version) values (?,?)")) {
            try (ResultSet row = query.executeQuery("select test_marker from dual")) {
                checked(row.next() && row.getString("TEST_MARKER").equals("before"), "preview preserves read results");
            }
            insert.setString(1, key.id);
            insert.setInt(2, 2);
            insert.addBatch();
            insert.setString(1, "other");
            insert.executeBatch();
            preview.commit();
        }
        capture.ensureComplete();
        checked(db.writes.isEmpty(), "preview never calls JDBC writes");
        checked(capture.writes.size() == 1 && capture.writes.get(0).binds.get(0).value.equals(key.id),
                "prepared batches snapshot bound values");

        db.marker = "changed";
        try {
            NcMdpOracle.replay(db.connection(), target, key, Collections.<String>emptyList(), capture);
            throw new AssertionError("changed dependency accepted");
        } catch (SQLException expected) {
            checked(db.writes.isEmpty(), "stale preview was rejected before writing");
        }
        db.marker = "before";
        NcMdpOracle.replay(db.connection(), target, key, Collections.<String>emptyList(), capture);
        checked(db.writes.equals(Collections.singletonList(key.id)), "reviewed batch replayed with the original bind");
        checked(key.matches(NcMdpOracle.versions(db.connection(), key)), "registration matches the reviewed version");

        NcMdpCapture rejected = new NcMdpCapture(db.connection());
        try (Statement statement = rejected.connection().createStatement()) {
            try {
                statement.execute("alter table app_data add sample varchar2(20)");
                throw new AssertionError("DDL escaped the registration boundary");
            } catch (SQLException expected) {
                checked(rejected.writes.isEmpty(), "DDL is rejected");
            }
        }
    }

    private static void verifyInstalledStudio(Path root, Path fixture, Path scratch) throws Exception {
        FakeJdbc db = new FakeJdbc();
        NcMdpCapture capture = new NcMdpCapture(db.connection());
        try (NcMdpVendor vendor = NcMdpVendor.open(root, scratch)) {
            String id = "da8c71ab-7c8c-4458-bc68-adb573d74270";
            NcMdpOracle.Registration key = vendor.capture(fixture, id, "79", capture);
            checked(key.id.equals(id), "Studio parsed the selected BMF");
            checked(!capture.writes.isEmpty() && db.writes.isEmpty(), "vendor generated a write plan without touching JDBC");
            System.out.println("Installed Studio captured " + capture.writes.size() + " statements");
        }
    }

    private static final class FakeJdbc {
        String marker = "before";
        String registered;
        final List<String> writes = new ArrayList<>();

        Connection connection() {
            return proxy(Connection.class, new InvocationHandler() {
                @Override public Object invoke(Object self, Method method, Object[] args) {
                    if (method.getName().equals("createStatement")) return statement(Statement.class, null);
                    if (method.getName().equals("prepareStatement")) {
                        return statement(PreparedStatement.class, (String) args[0]);
                    }
                    if (method.getName().equals("close")) return null;
                    throw new AssertionError(method.getName());
                }
            });
        }

        private <T extends Statement> T statement(Class<T> kind, final String prepared) {
            return proxy(kind, new InvocationHandler() {
                private String id;
                private int version;

                @Override public Object invoke(Object self, Method method, Object[] args) throws SQLException {
                    switch (method.getName()) {
                    case "setString":
                        if ((Integer) args[0] == 1) id = (String) args[1];
                        return null;
                    case "setInt":
                        if ((Integer) args[0] == 2) version = (Integer) args[1];
                        return null;
                    case "close": case "setMaxRows": case "setQueryTimeout": return null;
                    case "execute":
                        checked(((String) args[0]).startsWith("SET TRANSACTION "), "unexpected direct statement");
                        return false;
                    case "executeQuery":
                        String sql = prepared == null ? (String) args[0] : prepared;
                        if (sql.contains("sys_context")) {
                            return rows(new String[] {"DB", "SERVICE", "SCHEMA", "LOGIN"}, "NC_TEST", "uat", "NC", "NC");
                        }
                        if (sql.contains("test_marker")) return rows(new String[] {"TEST_MARKER"}, marker);
                        if (sql.toLowerCase(java.util.Locale.ROOT).contains("select defaulttablename from")) {
                            return rows(new String[] {"DEFAULTTABLENAME"}, "bd_test_reference");
                        }
                        return sql.contains("order by version") && registered != null
                                ? rows(new String[] {"VERSION"}, registered) : rows(new String[] {"VERSION"});
                    case "executeUpdate":
                        writes.add(id);
                        registered = Integer.toString(version);
                        return 1;
                    default: throw new AssertionError(method.getName());
                    }
                }
            });
        }
    }

    private static CachedRowSet rows(String[] fields, String... values) throws SQLException {
        CachedRowSet rows = RowSetProvider.newFactory().createCachedRowSet();
        RowSetMetaDataImpl columns = new RowSetMetaDataImpl();
        columns.setColumnCount(fields.length);
        for (int i = 0; i < fields.length; i++) {
            columns.setColumnName(i + 1, fields[i]);
            columns.setColumnLabel(i + 1, fields[i]);
            columns.setColumnType(i + 1, Types.VARCHAR);
        }
        rows.setMetaData(columns);
        if (values.length > 0) {
            checked(values.length == fields.length, Arrays.toString(fields));
            rows.moveToInsertRow();
            for (int i = 0; i < values.length; i++) rows.updateString(i + 1, values[i]);
            rows.insertRow();
            rows.moveToCurrentRow();
        }
        rows.beforeFirst();
        return rows;
    }

    private static <T> T proxy(Class<T> type, InvocationHandler handler) {
        return type.cast(Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[] {type}, handler));
    }

    private static void checked(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
