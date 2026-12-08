import java.io.BufferedReader;
import java.io.File;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.io.Reader;
import java.lang.reflect.Constructor;
import java.math.BigDecimal;
import java.sql.CallableStatement;
import java.sql.Clob;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Timestamp;
import java.sql.Types;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Hashtable;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * NCForge 的数据库桥（JDBC，驱动用 NC home 自带的 ojdbc6.jar）。
 *
 * <p><b>一个桥进程管多条连接</b>：每条连接是一个 {@link Session}，各有自己的 JDBC Connection、
 * 结果游标、事务计数，以及一个专属工作线程。这样做的原因是内存——JVM 本身的底价
 * （JRE + 驱动类 + 元数据）约 50~70MB，而每多一条连接只多几 MB；一连接一进程会让
 * 「开四个库看数据」变成 250MB 常驻。
 *
 * <p>为什么每个会话要有自己的工作线程：慢查询必须只堵住它自己那条连接。主线程只管读
 * stdin 和投递任务，任何命令都不在它身上执行，于是 A 库的报表跑十分钟也不会影响 B 库。
 *
 * <p><b>取消</b>：{@code cancel} 命令不走会话队列，直接在主线程调
 * {@code Statement.cancel()}——两者必须能并发，否则「停止」会排在正在跑的查询后面。
 * 被取消的语句自己会回 ORA-01013，作为它原本那个请求的错误返回。
 *
 * <p><b>读写不在这里限制</b>：能不能写由数据库账号的权限决定。这里只负责把事务状态
 * 讲清楚——手动提交模式下记下「几条写语句、影响多少行、从什么时候开始」，
 * 每次执行都回给界面，界面据此显示事务条、在关标签/断开前提醒。
 *
 * <p>prop.xml 的口令用 NC 自带的 {@code nc.bs.framework.datatool.PropXMLReader} 解
 * （classpath 里要有 NC home 的 external/lib/basic.jar 与 lib/fwcheck.jar）。
 * 解出的口令只在本进程内存里用于连库，不回传、不落盘。
 *
 * <p>协议与 NcSvnBridge 一致：stdin 每行一条请求，TAB 分隔；stdout 每行一条 JSON。
 * <pre>
 *   1\thello\t-                      （无会话命令：会话名写 -）
 *   2\tpropList\t-\tD:\ncc\1909home
 *   3\tconn-1\tconnectProp\tD:\ncc\1909home\tdesign\tfalse
 *   4\tconn-1\texec\tselect * from bd_material\t500\t30
 *   5\tconn-1\tmore\t500
 *   6\tconn-1\tcommit / rollback / autocommit\ttrue
 *   7\tconn-1\ttables / ncNames / columns\tbd_material / indexes\tbd_material / ddl\tbd_material
 *   8\tconn-1\texplain\tselect …
 *   9\tconn-1\tschema\t0\t200 / ping / disconnect
 *  10\tconn-1\tcancel                  （主线程直接处理，不等队列）
 *  11\tquit\t-
 * </pre>
 * 响应：{"id":"3","ok":true,"data":{...}} / {"id":"3","ok":false,"error":"...","code":"sql"}
 *
 * <p>兼容旧的三段格式 `id \t cmd \t 参数…`（会话名固定 "-"）：手工用管道调试时方便，
 * 判断依据是第二段是不是已知命令名。
 */
public class NcDbBridge {

    private static final Pattern PLSQL = Pattern.compile(
            "^\\s*(begin|declare|call|exec|execute)\\b");
    private static final Pattern DDL = Pattern.compile(
            "^\\s*(create|alter|drop|truncate|rename|comment|grant|revoke)\\b");
    private static final Pattern WRITES = Pattern.compile(
            "^\\s*(insert|update|delete|merge|replace)\\b");
    /** 事务显式结束：编辑器里手写 commit/rollback 也要清计数。 */
    private static final Pattern TX_END = Pattern.compile("^\\s*(commit|rollback)\\b");
    private static final Pattern FOR_UPDATE = Pattern.compile("\\bfor\\s+update\\b");
    /**
     * PL/SQL 里「游标 OUT 参数」的写法：`open :1 for select …`。
     *
     * 这是 JDBC 调用存储过程的标准形态（DBMS_SQL / PL/SQL Developer / DBeaver 导出的脚本里都有），
     * 但**普通 {@code Statement} 表达不了它**：`:1` 是游标类型的 OUT 参数，必须
     * `prepareCall` + `registerOutParameter(1, CURSOR)` 才拿得到行。
     * 2026-10-31 真库实测：走普通 Statement 报 `ORA-01008 并非所有变量都已绑定`。
     */
    private static final Pattern CURSOR_OPEN = Pattern.compile(
            "\\bopen\\s*:\\s*(\\d+)\\s+for\\b");

    /**
     * 游标 OUT 参数的类型码。
     *
     * **编译期不能引 `oracle.jdbc.OracleTypes`**：桥只依赖 JDK 标准库（见
     * `scripts/build-bridge-jar.mjs` 的 `cp: []`），驱动是运行时才加载的。所以运行时反射取一次，
     * 取不到就用 −10（`OracleTypes.CURSOR` 的历史值；NC 自带的 ufjdk 是 Java 7，
     * 连 `java.sql.Types.REF_CURSOR` 都还没有，别指望它）。
     */
    private static final int CURSOR_TYPE = cursorType();

    private static final int CLOB_MAX = 1024 * 1024;
    /**
     * 详情页「加载完整值」的预算，**单位随列类型**：文本按字符、二进制按字节（hex 翻倍）。
     *
     * 4 MiB 的来历：2026-12-08 用户的一条 LONG RAW（`uapbd_log_h.INTRANSLATEJSON`）有
     * 2.78 MB JSON，旧口径 `CLOB_MAX / 2` 只给 512 KiB，详情页永远只能看开头。
     * 与 Rust 侧 `db_rust::LOB_VIEW_MAX` 必须一致。
     *
     * 🔴 导出 / 搬运仍走 {@link #CLOB_MAX}，别把这里当成导出上限。
     */
    private static final int LOB_VIEW_MAX = 4 * 1024 * 1024;
    /**
     * 网格通道：一格大文本只带这么多字符，完整值由 `lobValue` 按需取。
     *
     * 与 Rust 侧 `LOB_PREVIEW` 必须一致：两个引擎同一个查询要显示成一样的长度。
     * 导出 / 表间搬运走 `execFull` → 用 `CLOB_MAX` 而不是这里（见 `fullLob`）。
     */
    private static final int CLOB_PREVIEW = 8 * 1024;

    /**
     * 「这条会话有没有未提交事务」的数据库真源，与 Rust `db_rust.rs::TX_ACTIVE_SQL`
     * 必须一字不差：两个引擎问同一条字典视图，界面上才不会出现「换个引擎结论就变」。
     * 低权限账号读不到时返回 null 降级，绝不把「查不了」当成「没有事务」。
     */
    private static final String TX_ACTIVE_SQL = "select count(*) from v$transaction where ses_addr = (select saddr from v$session where sid = sys_context('userenv','sid'))";

    private static int cursorType() {
        try {
            return Class.forName("oracle.jdbc.OracleTypes").getField("CURSOR").getInt(null);
        } catch (Throwable ignore) {
            // 没驱动（离线编译/单测）时用 OracleTypes.CURSOR 的历史值；真跑的时候驱动一定在
            return -10;
        }
    }

    /** stdout 只留给协议。多个会话线程都会往这里写，PrintStream 的 println 是原子的。 */
    private static PrintStream out;

    /** 无会话命令（hello / propList / propCred / quit）的会话名占位。 */
    private static final String NO_SESSION = "-";

    /** 活着的会话。主线程负责增删，工作线程只读自己的那一条。 */
    private static final Map<String, Session> SESSIONS = new ConcurrentHashMap<String, Session>();

    /** 已知命令名：用来区分「新格式的第二段是会话名」还是「旧格式的第二段就是命令」。 */
    private static final Set<String> CMDS = new HashSet<String>(Arrays.asList(
            "hello", "propList", "propCred", "connect", "connectProp", "exec", "execBound", "execBoundResult", "readOnly", "more", "closeResult", "commit",
            "rollback", "autocommit", "tables", "ncNames", "query", "columns", "indexes", "ddl",
            "explain", "sessions", "objects", "locate", "source", "schema", "schemas", "setSchema", "ping", "probe",
            "disconnect", "quit", "cancel",
            // 🔴 dispatch 里能处理的命令**都要**在这里：这张表用来区分「新格式第二段是会话名」
            // 还是「旧格式第二段就是命令」。漏一个，手工调试/旧格式发它就是「会话不存在」。
            // 这 8 个是当时漏登记的（含分组执行），见 scripts/db-bridge-contract.test.mjs 的对账守卫。
            "arguments", "execFull", "execFullBound", "execScript", "lobValue",
            "schemaBatch", "txActive", "txStatus"));

    /**
     * 能直接拼进 `alter session set current_schema = …` 的名字。
     *
     * <p>schema 名在 SQL 里是<b>标识符</b>，JDBC 的绑定变量只能替字面量，替不了标识符，
     * 所以只能拼串。这里按 Oracle 标识符的字符集卡死（字母开头，其余字母/数字/_$#，
     * 最长 128），与 Rust 侧 {@code db_conns::valid_schema} 完全一致 —— 两侧不一致会出现
     * 「Rust 引擎能过、JVM 桥报错」这种只在某个引擎上复现的怪问题。
     */
    private static final java.util.regex.Pattern SCHEMA_NAME =
            java.util.regex.Pattern.compile("[A-Za-z][A-Za-z0-9_$#]{0,127}");

    /**
     * 对象树里的非表对象类型（`user_objects.object_type` 的取值）。
     *
     * 两个用途：①`objects()` 的 `in (...)` 列表；②`ddl()` 拼
     * `dbms_metadata.get_ddl('&lt;type&gt;', ?)` 时的**注入防线** —— 类型名是 SQL 字面量、
     * 绑不进去，只能拼，所以必须只认这几个。改这里要同步 Rust 侧 `OBJECT_TYPES`。
     */
    private static final List<String> OBJECT_TYPES = Arrays.asList(
            "PACKAGE", "PACKAGE BODY", "PROCEDURE", "FUNCTION",
            "SEQUENCE", "SYNONYM", "TRIGGER", "TYPE", "TYPE BODY");

    /** `OBJECT_TYPES` 拼成 SQL 的 `in (...)` 列表（写死常量，不含用户输入）。 */
    private static final String OBJECT_TYPES_IN = "'PACKAGE','PACKAGE BODY','PROCEDURE','FUNCTION',"
            + "'SEQUENCE','SYNONYM','TRIGGER','TYPE','TYPE BODY'";

    public static void main(String[] args) throws Exception {
        // stdout 只留给协议；第三方库的 System.out 一律改道 stderr，否则一行日志就把 JSON 流冲乱
        out = new PrintStream(new FileOutputStream(FileDescriptor.out), true, "UTF-8");
        System.setOut(new PrintStream(new FileOutputStream(FileDescriptor.err), true, "UTF-8"));

        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, "UTF-8"));
        String line;
        while ((line = in.readLine()) != null) {
            if (line.trim().isEmpty()) {
                continue;
            }
            String[] parts = line.split("\t", -1);
            String id = parts[0];
            String sess;
            String cmd;
            int start;
            if (parts.length > 1 && !CMDS.contains(unescape(parts[1]))) {
                // 新格式：id \t 会话名 \t 命令 \t 参数…
                sess = unescape(parts[1]);
                cmd = parts.length > 2 ? unescape(parts[2]) : "";
                start = 3;
            } else {
                // 旧格式（手工调试）：id \t 命令 \t 参数…
                sess = NO_SESSION;
                cmd = parts.length > 1 ? unescape(parts[1]) : "";
                start = 2;
            }
            List<String> a = new ArrayList<String>();
            for (int i = start; i < parts.length; i++) {
                a.add(unescape(parts[i]));
            }
            try {
                route(id, sess, cmd, a);
            } catch (Throwable e) {
                Throwable c = e.getCause() != null ? e.getCause() : e;
                err(id, "other", c.getClass().getSimpleName() + ": " + c.getMessage());
            }
            if ("quit".equals(cmd)) {
                break;
            }
        }
        // 退出：把所有会话的未提交事务回滚掉再放人
        shutdownAll();
    }

    /**
     * 主线程只做路由，不做任何可能阻塞的活。
     *
     * <p>三个例外说明一下：{@code cancel} 必须在这里做（要能插进正在执行的语句后面），
     * {@code hello}/{@code propList} 不碰数据库所以随手做掉，{@code connect} 要先建会话
     * 对象（真正的握手仍然在会话线程里跑）。
     */
    private static void route(String id, String sess, String cmd, List<String> a) throws Exception {
        if ("quit".equals(cmd)) {
            ok(id, "{}");
            return;
        }
        if ("hello".equals(cmd)) {
            ok(id, "{\"version\":\"3\",\"java\":\"" + esc(System.getProperty("java.version"))
                    + "\",\"sessions\":" + SESSIONS.size() + "}");
            return;
        }
        if ("propList".equals(cmd)) {
            ok(id, propList(a.get(0)));
            return;
        }
        if ("propCred".equals(cmd)) {
            ok(id, propCred(a.get(0), a.get(1)));
            return;
        }
        if ("cancel".equals(cmd)) {
            // 不走队列：这条命令存在的意义就是绕过正在执行的那条语句
            boolean hit = cancel(sess);
            ok(id, "{\"cancelled\":" + hit + "}");
            return;
        }
        if ("connect".equals(cmd) || "connectProp".equals(cmd)) {
            Session old = SESSIONS.remove(sess);
            if (old != null) {
                old.close();
            }
            Session s = new Session(sess);
            SESSIONS.put(sess, s);
            s.submit(id, cmd, a);
            return;
        }
        Session s = SESSIONS.get(sess);
        if (s == null) {
            err(id, "other", "会话不存在或已断开（" + sess + "）");
            return;
        }
        if ("disconnect".equals(cmd)) {
            // 从表里摘掉后，后续命令会得到「会话不存在」；会话线程自己回响应再退出
            SESSIONS.remove(sess);
        }
        s.submit(id, cmd, a);
    }

    /** 取消指定会话上正在执行的语句。返回是否真的找到了在跑的语句。 */
    private static boolean cancel(String sess) {
        Session s = SESSIONS.get(sess);
        if (s == null) {
            return false;
        }
        // 先置位再取消：分组执行时循环在会话线程里，两条语句之间没有人看前端的
        // `stopRequested`，只能靠这个标志让它在下一条之前收手。
        s.abortBatch = true;
        Statement st = s.running;
        if (st == null) {
            return false;
        }
        try {
            st.cancel();
            return true;
        } catch (SQLException e) {
            // 语句刚好执行完了很正常，不算错
            return false;
        }
    }

    private static void shutdownAll() {
        for (Session s : SESSIONS.values()) {
            s.close();
        }
        SESSIONS.clear();
    }

    // ───────────────────────── 会话 ─────────────────────────

    private static final class CursorError extends SQLException {
        final String code;
        CursorError(String code, String message) { super(message); this.code = code; }
    }

    /** 一条连接的全套状态。字段只在它自己的工作线程里读写（`running` 除外）。 */
    private static final class Session {
        final String name;
        final LinkedBlockingQueue<Job> queue = new LinkedBlockingQueue<Job>();
        final Thread worker;

        Connection conn;
        /** 正在执行的那条语句，供 cancel 从别的线程调。 */
        volatile Statement running;
        /**
         * 分组执行中：这条语句后面先不取 `dbms_output`。
         *
         * `get_line` 是一次完整的数据库往返（实测约 4ms），而 DML / DDL / 普通查询
         * 根本不会往输出缓冲里写东西（`put_line` 只能从 PL/SQL 调）。批次里攒着，
         * 到「可能是 PL/SQL 的那条」之后、或这一批结束时再取一次。
         */
        volatile boolean deferOutput;
        /** 分组执行中用户点了停止：批量循环在下一条之前自己收手（`cancel` 从别的线程置位）。 */
        volatile boolean abortBatch;

        /** 上一次 exec 留下的游标：结果超过行上限时保留，供「加载更多」接着取。 */
        Statement cursorStmt;
        ResultSet cursor;
        int cursorCols;
        /** 当前这条查询（含后续 more）是否按全量 CLOB 取值；每次 exec 重设。 */
        boolean fullLob;
        private static final int MAX_RESULT_CURSORS = 32;
        final Map<String, CursorState> resultCursors = new LinkedHashMap<String, CursorState>();

        /** 每个结果独占 JDBC 资源及取值模式，下一条查询不能覆盖它的分页位置。 */
        static final class CursorState {
            final Statement statement;
            final ResultSet rows;
            final int columns;
            final boolean fullLob;
            CursorState(Statement statement, ResultSet rows, int columns, boolean fullLob) {
                this.statement = statement; this.rows = rows; this.columns = columns; this.fullLob = fullLob;
            }
            void close() {
                try { if (rows != null) rows.close(); } catch (SQLException ignore) { }
                try { if (statement != null) statement.close(); } catch (SQLException ignore) { }
            }
        }

        /** 手动提交模式下的未提交事务：写语句条数、影响行数、开始时刻。 */
        int txStatements;
        long txRows;
        long txSince;
        boolean readOnly, readOnlyStarted, previousAuto;
        boolean statsUnavailable;
        /** `v$transaction` 读不到（低权限）：只探测一次，重连时重置。 */
        boolean txUnavailable;

        volatile boolean closed;

        Session(final String name) {
            this.name = name;
            this.worker = new Thread(new Runnable() {
                public void run() {
                    loop();
                }
            }, "ncdb-" + name);
            this.worker.setDaemon(true);
            this.worker.start();
        }

        void submit(String id, String cmd, List<String> args) {
            queue.add(new Job(id, cmd, args));
        }

        /** 停止受理新命令，并让正在跑的那条语句停下来。 */
        void close() {
            closed = true;
            queue.clear();
            queue.add(new Job("0", null, new ArrayList<String>()));
            Statement st = running;
            if (st != null) {
                try {
                    st.cancel();
                } catch (SQLException ignore) {
                    // 已经跑完了
                }
            }
        }

        private void loop() {
            try {
                while (true) {
                    Job j = queue.take();
                    if (j.cmd == null) {
                        break; // poison pill
                    }
                    try {
                        dispatch(j.id, j.cmd, j.args);
                    } catch (CursorError e) {
                        err(j.id, e.code, e.getMessage());
                    } catch (SQLException e) {
                        if (connectionLost(e)) closeQuietly();
                        err(j.id, "sql", sqlMessage(e));
                    } catch (Throwable e) {
                        Throwable c = e.getCause() != null ? e.getCause() : e;
                        err(j.id, "other", c.getClass().getSimpleName() + ": " + c.getMessage());
                    } finally {
                        running = null;
                    }
                    if (closed) {
                        break;
                    }
                }
            } catch (InterruptedException e) {
                // 退出
            } finally {
                closeQuietly();
            }
        }

        private void dispatch(String id, String cmd, List<String> a) throws Exception {
            if ("connect".equals(cmd)) {
                // 第 5 参是默认 schema（老调用没有 → 空串 = 不切），连上就 alter session，
                // 之后写 `select * from org_orgs` 不用再带 `aier633.` 前缀。
                ok(id, connect(a.get(0), a.get(1), a.size() > 2 ? a.get(2) : "", flag(a, 3),
                        a.size() > 4 ? a.get(4) : "", true));
            } else if ("connectProp".equals(cmd)) {
                Hashtable<?, ?> ds = readDataSource(a.get(0), a.get(1));
                String url = str(ds.get("databaseUrl"));
                if (url == null) {
                    throw new SQLException("prop.xml 里没有数据源 " + a.get(1));
                }
                // 第 4 参才是 schema（第 3 参是 autoCommit，见 connect_args 的构造顺序）
                ok(id, connect(url, str(ds.get("user")), str(ds.get("password")), flag(a, 2),
                        a.size() > 3 ? a.get(3) : "", true));
            } else if ("exec".equals(cmd) || "execFull".equals(cmd)) {
                // execFull：导出 / 表间搬运的全量取数通道，CLOB 给到 1M 而不是网格的 8K 预览。
                ok(id, execResult(a.get(0), intArg(a, 1, 500), intArg(a, 2, 30), flag(a, 3),
                        "execFull".equals(cmd), a.size() > 4 ? a.get(4) : ""));
            } else if ("execBoundResult".equals(cmd)) {
                ok(id, execResult(a.get(0), intArg(a, 1, 500), intArg(a, 2, 30), false, false,
                        a.get(3), a.subList(4, a.size())));
            } else if ("execBound".equals(cmd) || "execFullBound".equals(cmd)) {
                ok(id, execParams(a.get(0), intArg(a,1,500), intArg(a,2,30), a.subList(3,a.size()),
                        false, "execFullBound".equals(cmd)));
            } else if ("execScript".equals(cmd)) {
                // 一批语句一次走完（分组执行）。参数：maxRows, timeout, collectStats,
                // onError("stop"|"continue")，之后是 (sql, 结果标识) 成对。
                ok(id, execScript(a));
            } else if ("readOnly".equals(cmd)) {
                ok(id, setReadOnly(flag(a,0)));
            } else if ("more".equals(cmd)) {
                ok(id, moreResult(intArg(a, 0, 500), a.size() > 1 ? a.get(1) : ""));
            } else if ("closeResult".equals(cmd)) {
                ok(id, "{\"closed\":" + closeResult(a.size() > 0 ? a.get(0) : "") + "}");
            } else if ("lobValue".equals(cmd)) {
                ok(id, lobValue(a.get(0), intArg(a, 1, 0), a.get(2), intArg(a, 3, LOB_VIEW_MAX),
                        a.size() > 4 && "true".equals(a.get(4))));
            } else if ("commit".equals(cmd)) {
                requireConn();
                conn.commit();
                resetTx();
                ok(id, "{\"tx\":" + txJson() + "}");
            } else if ("rollback".equals(cmd)) {
                requireConn();
                conn.rollback();
                resetTx();
                ok(id, "{\"tx\":" + txJson() + "}");
            } else if ("autocommit".equals(cmd)) {
                requireConn();
                boolean on = flag(a, 0);
                // 切到自动提交时 JDBC 会把在途事务提交掉——界面在有未提交事务时不允许直接切
                conn.setAutoCommit(on);
                resetTx();
                ok(id, "{\"tx\":" + txJson() + "}");
            } else if ("tables".equals(cmd)) {
                ok(id, tables());
            } else if ("ncNames".equals(cmd)) {
                ok(id, ncNames());
            } else if ("query".equals(cmd)) {
                ok(id, query(a.get(0), intArg(a, 1, 1000)));
            } else if ("columns".equals(cmd)) {
                ok(id, columns(a.get(0)));
            } else if ("arguments".equals(cmd)) {
                ok(id, arguments(a.get(0)));
            } else if ("indexes".equals(cmd)) {
                ok(id, indexes(a.get(0)));
            } else if ("ddl".equals(cmd)) {
                ok(id, ddl(a.get(0), a.size() > 1 ? a.get(1) : null));
            } else if ("objects".equals(cmd)) {
                ok(id, objects());
            } else if ("locate".equals(cmd)) {
                ok(id, locate(a.get(0)));
            } else if ("source".equals(cmd)) {
                ok(id, source(a.get(0)));
            } else if ("explain".equals(cmd)) {
                ok(id, explain(a.get(0)));
            } else if ("sessions".equals(cmd)) {
                ok(id, sessions());
            } else if ("schemaBatch".equals(cmd)) {
                ok(id, query(a.get(0), 1000));
            } else if ("schema".equals(cmd)) {
                ok(id, schema(Integer.parseInt(a.get(0)), Integer.parseInt(a.get(1))));
            } else if ("schemas".equals(cmd)) {
                ok(id, schemas());
            } else if ("setSchema".equals(cmd)) {
                ok(id, setSchema(a.size() > 0 ? a.get(0) : ""));
            } else if ("txActive".equals(cmd)) {
                // 重连前置校验用：只问字典，不探活、不改本地计数。
                Boolean txFlag = txActive();
                ok(id, "{\"active\":" + (txFlag == null ? "null" : txFlag.toString()) + "}");
            } else if ("txStatus".equals(cmd)) {
                // 前端「核对事务」：探活 + 数据库真源 + 本地计数一次给齐。
                boolean alive = conn != null && !conn.isClosed();
                if (alive) {
                    try (Statement s = conn.createStatement()) {
                        s.setQueryTimeout(2);
                        try (ResultSet rs = s.executeQuery("select 1 from dual")) {
                            alive = rs.next();
                        }
                    } catch (SQLException e) {
                        alive = false;
                    }
                }
                if (!alive) closeAllCursors();
                Boolean txFlag = txActive();
                String aj = txFlag == null ? "null" : txFlag.toString();
                ok(id, "{\"alive\":" + alive + ",\"tx\":" + txJson(txFlag, true)
                        + ",\"active\":" + aj + "}");
            } else if ("ping".equals(cmd)) {
                boolean alive = conn != null && !conn.isClosed();
                if (!alive) closeAllCursors();
                ok(id, "{\"alive\":" + alive + ",\"tx\":" + txJson() + "}");
            } else if ("probe".equals(cmd)) {
                boolean alive = conn != null && !conn.isClosed();
                if (alive) {
                    // isClosed() only checks the local handle. Check the wire without replacing the user's cursor.
                    try (Statement s = conn.createStatement()) {
                        s.setQueryTimeout(2);
                        try (ResultSet rs = s.executeQuery("select 1 from dual")) {
                            alive = rs.next();
                        }
                    }
                }
                if (!alive) closeAllCursors();
                ok(id, "{\"alive\":" + alive + ",\"tx\":" + txJson() + "}");
            } else if ("disconnect".equals(cmd)) {
                closeQuietly();
                ok(id, "{}");
                closed = true;
            } else {
                err(id, "other", "未知命令：" + cmd);
            }
        }

        // ───────────────────── 连接与事务 ─────────────────────

        private String connect(String url, String user, String pass, boolean autoCommit, String schema,
                boolean strictSchema) throws Exception {
            closeQuietly();
            // ojdbc6 没带 META-INF/services/java.sql.Driver，JDBC 4 的自动加载认不到它，必须显式注册
            try {
                Class.forName("oracle.jdbc.OracleDriver");
            } catch (ClassNotFoundException e) {
                throw new SQLException("找不到 Oracle 驱动（ojdbc6.jar）：检查 NC home 的 driver/oracle_11g 是否完整");
            }
            Properties p = new Properties();
            p.setProperty("user", user == null ? "" : user);
            p.setProperty("password", pass == null ? "" : pass);
            p.setProperty("oracle.net.CONNECT_TIMEOUT", "15000");
            DriverManager.setLoginTimeout(15);
            conn = DriverManager.getConnection(url, p);
            statsUnavailable = false;
            txUnavailable = false;
            readOnly = false; readOnlyStarted = false;
            conn.setAutoCommit(autoCommit);
            resetTx();
            // DBMS_OUTPUT 默认关着：打开后 PL/SQL 里的 put_line 才能在「输出」标签里看到
            try {
                Statement st = conn.createStatement();
                st.execute("begin dbms_output.enable(1000000); end;");
                st.close();
            } catch (SQLException ignore) {
                // 没有权限也不影响连库
            }
            DatabaseMetaData md = conn.getMetaData();
            // 默认 schema 跟着连接一起设（严格模式）：配置里写错名字就别假装连好了 ——
            // 用户看到的「已连接」必须等于「prefix 真能省掉」，否则他会以为工具坏了。
            String warning = "";
            if (strictSchema) {
                try {
                    applySchema(schema);
                } catch (SQLException e) {
                    // 连接过程里失败不抛（抛了连会话都不会建，用户连改配置的入口都没有），
                    // 把原因带回去，前端在连接卡片上标一行黄字。
                    warning = e.getMessage();
                }
            } else {
                applySchema(schema);
            }
            String current = currentSchema();
            return "{\"url\":\"" + esc(url)
                    + "\",\"product\":\"" + esc(md.getDatabaseProductName())
                    + "\",\"version\":\"" + esc(md.getDatabaseProductVersion())
                    + "\",\"user\":\"" + esc(md.getUserName())
                    + "\",\"schema\":\"" + esc(current)
                    + "\",\"schemaWarning\":\"" + esc(warning)
                    + "\",\"autoCommit\":" + conn.getAutoCommit() + "}";
        }

        /**
         * 切默认 schema。空串 = 回到登录账号自己的 schema。
         *
         * <p>名字校验在拼串之前（见 {@link #SCHEMA_NAME}）；执行后再读一次
         * {@code sys_context} 核对，因为 Oracle 对不存在的 schema 不报错（它只在下一次
         * 名字解析时抛 ORA-00942），不核对的话界面上会显示一个假的当前 schema。
         *
         * <p>事务安全：{@code alter session} 是会话控制语句，<b>不隐式提交</b>当前事务
         * （Oracle Concepts「Implicit Commit」列出的语句里没有它），所以在有未提交 update
         * 的会话上切 schema 不会把那些改动提交掉。
         */
        private void applySchema(String name) throws SQLException {
            requireConn();
            String target = name == null ? "" : name.trim();
            if (target.isEmpty()) {
                target = conn.getMetaData().getUserName();
            }
            if (target == null || !SCHEMA_NAME.matcher(target).matches()) {
                throw new SQLException("schema 名不合法：" + target
                        + "（只能字母开头，其余用字母、数字、下划线，最长 128 个字符）");
            }
            target = target.toUpperCase(java.util.Locale.ROOT);
            closeAllCursors();
            Statement st = conn.createStatement();
            try {
                st.execute("alter session set current_schema = " + target);
            } finally {
                st.close();
            }
            String now = currentSchema();
            if (now != null && !now.equalsIgnoreCase(target)) {
                throw new SQLException("切换默认 schema 没生效：期望 " + target + "，当前仍是 " + now);
            }
        }

        /** 当前会话的默认 schema；读不到返回 null（调用方自己决定回落到什么）。 */
        private String currentSchema() {
            if (conn == null) {
                return null;
            }
            Statement st = null;
            try {
                st = conn.createStatement();
                ResultSet rs = st.executeQuery("select sys_context('userenv','current_schema') from dual");
                try {
                    return rs.next() ? rs.getString(1) : null;
                } finally {
                    rs.close();
                }
            } catch (SQLException e) {
                return null;
            } finally {
                if (st != null) {
                    try { st.close(); } catch (SQLException ignore) { /* 关不掉也没别的办法 */ }
                }
            }
        }

        /** 库里能看到的 schema 清单（{@code all_users}，任何账号都读得到）。 */
        private String schemas() throws SQLException {
            requireConn();
            // 独立 Statement，不走 exec()：那条路会 closeCursor()，把「加载更多」的游标毁掉
            Statement st = conn.createStatement();
            StringBuilder sb = new StringBuilder("[");
            int n = 0;
            try {
                ResultSet rs = st.executeQuery("select username from all_users order by username");
                try {
                    while (rs.next()) {
                        String name = rs.getString(1);
                        if (name == null) {
                            continue;
                        }
                        if (n++ > 0) {
                            sb.append(',');
                        }
                        sb.append('"').append(esc(name)).append('"');
                    }
                } finally {
                    rs.close();
                }
            } finally {
                st.close();
            }
            String now = currentSchema();
            String user = conn.getMetaData().getUserName();
            return "{\"schemas\":" + sb.append(']')
                    + ",\"current\":\"" + esc(now == null ? user : now)
                    + "\",\"user\":\"" + esc(user) + "\"}";
        }

        /** 切 schema 的命令入口：切完把生效后的名字回给前端（界面上那个胶囊显示它）。 */
        private String setSchema(String name) throws SQLException {
            applySchema(name);
            String now = currentSchema();
            return "{\"schema\":\"" + esc(now == null ? name : now) + "\"}";
        }

        /**
         * ORA-00942 修复探查：这个名字在哪些 schema 下是表/视图、同义词指向谁。
         * 刻意不按 current_schema 过滤——要找的正是「当前 schema 解析不到」的表。
         * 与纯 Rust 引擎的 locate 同协议：{name, objects:[{owner,type}], synonyms:[{owner,tableOwner,tableName}]}。
         */
        private String locate(String name) throws SQLException {
            requireConn();
            String n = name == null ? "" : name.toUpperCase();
            StringBuilder objs = new StringBuilder("[");
            PreparedStatement ps = conn.prepareStatement(
                    "select owner, object_type from all_objects where object_name = ? and object_type in ('TABLE','VIEW') order by owner");
            try {
                ps.setString(1, n);
                ResultSet rs = ps.executeQuery();
                try {
                    int k = 0;
                    while (rs.next() && k < 50) {
                        if (k++ > 0) objs.append(',');
                        objs.append("{\"owner\":\"").append(esc(rs.getString(1)))
                                .append("\",\"type\":\"").append(esc(rs.getString(2))).append("\"}");
                    }
                } finally {
                    rs.close();
                }
            } finally {
                ps.close();
            }
            StringBuilder syns = new StringBuilder("[");
            ps = conn.prepareStatement(
                    "select owner, table_owner, table_name from all_synonyms where synonym_name = ? order by owner");
            try {
                ps.setString(1, n);
                ResultSet rs = ps.executeQuery();
                try {
                    int k = 0;
                    while (rs.next() && k < 50) {
                        if (k++ > 0) syns.append(',');
                        syns.append("{\"owner\":\"").append(esc(rs.getString(1)))
                                .append("\",\"tableOwner\":\"").append(esc(rs.getString(2)))
                                .append("\",\"tableName\":\"").append(esc(rs.getString(3))).append("\"}");
                    }
                } finally {
                    rs.close();
                }
            } finally {
                ps.close();
            }
            return "{\"name\":\"" + esc(n) + "\",\"objects\":" + objs.append(']')
                    + ",\"synonyms\":" + syns.append(']') + "}";
        }

        private void resetTx() {
            readOnlyStarted = false;
            txStatements = 0;
            txRows = 0;
            txSince = 0;
        }

        private String txJson() throws SQLException {
            return txJson(null, false);
        }

        /** `active` 只由 `txStatus` 带出去：网格每次 exec 拿到的 tx 不带它，等于「尚未核对」。 */
        private String txJson(Boolean active, boolean includeActive) throws SQLException {
            boolean auto = conn == null || conn.isClosed() || conn.getAutoCommit();
            StringBuilder b = new StringBuilder("{\"autoCommit\":").append(auto)
                    .append(",\"statements\":").append(txStatements)
                    .append(",\"rows\":").append(txRows)
                    .append(",\"since\":").append(txSince);
            if (includeActive) {
                b.append(",\"active\":").append(active == null ? "null" : active.toString());
            }
            return b.append('}').toString();
        }

        /** `v$transaction` 真源；null = 查不了（没连上 / 没授权 / 字典被锁），调用方须降级。 */
        private Boolean txActive() {
            if (txUnavailable || conn == null) {
                return null;
            }
            boolean bad = false;
            Boolean out = null;
            try (Statement s = conn.createStatement()) {
                s.setQueryTimeout(3);
                try (ResultSet rs = s.executeQuery(TX_ACTIVE_SQL)) {
                    out = rs.next() && rs.getInt(1) > 0;
                }
            } catch (SQLException e) {
                bad = true;
            }
            if (bad) {
                txUnavailable = true;
            }
            return out;
        }

        // ───────────────────── 执行 ─────────────────────

        private String setReadOnly(boolean enabled) throws Exception {
            requireConn();
            if (enabled != readOnly) {
                if (txStatements > 0) throw new SQLException("有未提交写入，请先提交或回滚再切换只读查询");
                closeAllCursors();
                if (enabled) { previousAuto = conn.getAutoCommit(); conn.setAutoCommit(false); }
                conn.rollback();
                if (!enabled) conn.setAutoCommit(previousAuto);
                readOnly = enabled; readOnlyStarted = false;
            }
            if (enabled && !readOnlyStarted) {
                Statement s = conn.createStatement();
                try { s.execute("set transaction read only"); readOnlyStarted = true; } finally { s.close(); }
            }
            return "{\"readOnly\":" + readOnly + ",\"tx\":" + txJson() + "}";
        }
        /**
         * 一批语句一次走完（分组执行）。
         *
         * 省的是两条**每条语句都要付**的钱（同一台库实测）：桥往返约 0.3ms，
         * 以及 `dbms_output.get_line` **约 4ms**——后者是一次完整往返，也是大头。
         *
         * 🔴 单条语句失败不让整个命令失败：前端要知道「跑到第几条」，只有拿到这一条的
         * 结果对象才能定位。所以错误以 `{"kind":"error",…}` 混在 results 里，
         * 由前端按自己的策略决定还要不要下一批。
         *
         * 输出不在每条里返回（`deferOutput` 全批开着），而是按「在哪条之后取到」分组
         * 放在 `outputs` 里：`get_line` 取的是缓冲区现存内容，攒着取不会丢行，
         * 只是归属挪到那一条上——前端按位置贴回去，「第几条打印了什么」照样对得上。
         */
        private String execScript(List<String> a) throws Exception {
            requireConn();
            int maxRows = intArg(a, 0, 500);
            int timeout = intArg(a, 1, 30);
            boolean collectStats = flag(a, 2);
            boolean keepGoing = a.size() > 3 && "continue".equals(a.get(3));
            // 上一批没消费掉的停止请求不能带进这一批
            abortBatch = false;
            deferOutput = true;
            StringBuilder res = new StringBuilder("{\"results\":[");
            StringBuilder outs = new StringBuilder("\"outputs\":[");
            int done = 0;
            int outCount = 0;
            try {
                for (int i = 4; i + 1 < a.size(); i += 2) {
                    if (abortBatch) {
                        break;
                    }
                    String sql = a.get(i);
                    String rid = a.get(i + 1);
                    boolean mayPrint = mayPrintOutput(sql);
                    boolean fatal = false;
                    boolean failed = false;
                    if (done > 0) {
                        res.append(',');
                    }
                    done++;
                    try {
                        res.append(execResult(sql, maxRows, timeout, collectStats, false, rid));
                    } catch (SQLException e) {
                        failed = true;
                        fatal = connectionLost(e);
                        if (fatal) {
                            closeQuietly();
                        }
                        res.append("{\"kind\":\"error\",\"errorCode\":\"")
                                .append(fatal ? "session-lost" : "sql")
                                .append("\",\"error\":\"").append(esc(sqlMessage(e)))
                                .append("\",\"output\":[],\"ms\":0}");
                    }
                    boolean last = i + 2 >= a.size();
                    // 断线那条已经 closeQuietly 了：输出缓冲随会话一起没了，别再去取
                    // （txJson 能处理空连接，dbmsOutput 的调用在这里省掉更干净）。
                    if (!fatal && (mayPrint || last)) {
                        String lines = dbmsOutput();
                        if (!"[]".equals(lines)) {
                            if (outCount++ > 0) {
                                outs.append(',');
                            }
                            outs.append('[').append(done).append(',').append(lines).append(']');
                        }
                    }
                    if (fatal || (failed && !keepGoing)) {
                        break;
                    }
                }
            } finally {
                // 提前收手（停止 / 出错即停）时最后跑完的未必是计划里的最后一条，
                // 循环里那个 `last` 判定就取不到输出，攒下的 `put_line` 行会被下一条
                // 语句冒领。这里按「实际跑了几条」再兜一次；conn 已断时 dbmsOutput 回 "[]"。
                if (done > 0 && done < (a.size() - 4) / 2) {
                    String lines = dbmsOutput();
                    if (!"[]".equals(lines)) {
                        if (outCount++ > 0) {
                            outs.append(',');
                        }
                        outs.append('[').append(done).append(',').append(lines).append(']');
                    }
                }
                // 无论怎么退出都要复位：下一条普通 exec 还得照常取输出
                deferOutput = false;
            }
            res.append("],");
            outs.append("],");
            return res.append(outs).append("\"executed\":").append(done)
                    .append(",\"tx\":").append(txJson()).append('}').toString();
        }

        /**
         * 这条语句有没有可能往 `dbms_output` 里写东西（决定要不要在它后面取一次）。
         *
         * `put_line` 只能从 PL/SQL 里调用，所以 DML / DDL / 普通查询后面那次 `get_line`
         * 基本是白跑。判不准的一律当「可能」——多一次往返是小事，把用户打印的内容吞掉是事故。
         * DDL 例外：`create procedure … put_line …` 只是把文本存进字典，执行时不打印。
         */
        static boolean mayPrintOutput(String sql) {
            String head = leadingKeywords(sql);
            if (PLSQL.matcher(head).find()) {
                return true;
            }
            for (String ddl : new String[]{"create", "alter", "drop", "comment", "grant", "revoke", "truncate"}) {
                if (head.startsWith(ddl)) {
                    return false;
                }
            }
            return head.contains("put_line") || sql.toLowerCase().contains("put_line");
        }

        private String exec(String raw, int maxRows, int timeout, boolean collectStats, boolean fullLob) throws Exception {
            return execParams(raw,maxRows,timeout,null,collectStats,fullLob);
        }
        private CursorState saveCursor() {
            return new CursorState(cursorStmt, cursor, cursorCols, fullLob);
        }
        private void useCursor(CursorState state) {
            cursorStmt = state == null ? null : state.statement;
            cursor = state == null ? null : state.rows;
            cursorCols = state == null ? 0 : state.columns;
            fullLob = state != null && state.fullLob;
        }
        private String execResult(String raw, int maxRows, int timeout, boolean collectStats,
                                  boolean fullLob, String resultId) throws Exception {
            return execResult(raw, maxRows, timeout, collectStats, fullLob, resultId, null);
        }
        private String execResult(String raw, int maxRows, int timeout, boolean collectStats,
                                  boolean fullLob, String resultId, List<String> binds) throws Exception {
            if (resultId == null || resultId.isEmpty()) return execParams(raw,maxRows,timeout,binds,collectStats,fullLob);
            requireConn();
            String sql = normalize(raw), head = leadingKeywords(sql);
            boolean mayReturnRows = head.startsWith("select") || head.startsWith("with") || cursorOutBinds(sql).length > 0;
            if (mayReturnRows && !resultCursors.containsKey(resultId) && resultCursors.size() >= MAX_RESULT_CURSORS) {
                throw new CursorError("cursor-limit", "最多保留 32 个可继续读取的结果，请关闭部分结果后重试");
            }
            closeResult(resultId);
            CursorState legacy = saveCursor();
            // 会话工作线程串行执行：复用旧执行路径时暂存旧槽，避免复制绑定、事务和 LOB 逻辑。
            useCursor(null);
            boolean success = false;
            try {
                String result = execParams(raw,maxRows,timeout,binds,collectStats,fullLob);
                if (cursor != null && resultCursors.size() >= MAX_RESULT_CURSORS) {
                    throw new CursorError("cursor-limit", "最多保留 32 个可继续读取的结果，请关闭部分结果后重试");
                }
                success = true;
                return result;
            } finally {
                if (success && cursor != null) resultCursors.put(resultId,saveCursor());
                else closeCursor();
                useCursor(legacy);
            }
        }
        private String moreResult(int maxRows, String resultId) throws SQLException {
            if (resultId == null || resultId.isEmpty()) return more(maxRows);
            requireConn();
            CursorState state = resultCursors.remove(resultId);
            if (state == null) throw new CursorError("cursor-closed", "这个结果的游标已关闭，请重新执行查询");
            CursorState legacy = saveCursor();
            useCursor(state);
            running = cursorStmt;
            boolean success = false;
            try {
                String result = more(maxRows);
                success = true;
                return result;
            } finally {
                if (success && cursor != null) resultCursors.put(resultId,saveCursor());
                else closeCursor();
                useCursor(legacy);
                running = null;
            }
        }
        private boolean closeResult(String resultId) {
            CursorState state = resultCursors.remove(resultId);
            if (state == null) return false; // 读完后前端释放同一个结果仍然安全。
            state.close();
            return true;
        }
        private String execParams(String raw, int maxRows, int timeout, List<String> binds) throws Exception {
            return execParams(raw,maxRows,timeout,binds,false,false);
        }
        private String execParams(String raw, int maxRows, int timeout, List<String> binds, boolean collectStats) throws Exception {
            return execParams(raw,maxRows,timeout,binds,collectStats,false);
        }
        private String execParams(String raw, int maxRows, int timeout, List<String> binds,
                                  boolean collectStats, boolean fullLob) throws Exception {
            requireConn();
            closeCursor();
            // 必须在 closeCursor 之后：标志跟着这条查询（含后续所有 more）走。
            this.fullLob = fullLob;
            String sql = normalize(raw);
            String head = leadingKeywords(sql);
            if (sql.isEmpty()) {
                throw new SQLException("空语句");
            }
            long t0 = System.currentTimeMillis();
            // 仅显式请求 Autotrace 时前后读取 v$mystat；普通执行避免这两次往返。
            // 读不到（低权限账号没有 V_$MYSTAT 授权）时为 null，界面据此不显示统计行。
            // Optional statistics are probed once per connection when unavailable.
            long[] statBefore = !collectStats || statsUnavailable ? null : statSnapshot();
            if (collectStats && statBefore == null) statsUnavailable = true;
            // 游标 OUT 参数要走 CallableStatement（见 CURSOR_OPEN 注释）；
            // 其余语句仍是普通 Statement，行为一字不改。
            int[] cursorBinds = cursorOutBinds(sql);
            Statement st = null;
            boolean keep = false;
            try {
                String body;
                if (cursorBinds.length > 0) {
                    CallableStatement cs = prepareCursorCall(sql, cursorBinds);
                    st = cs;
                    st.setFetchSize(Math.max(2, Math.min(127, maxRows) + 1));
                    st.setQueryTimeout(timeout);
                    running = st; // 让 cancel 能找到它
                    cs.execute();
                    ResultSet first = cursorResult(cs, cursorBinds[0]);
                    // 多个游标：第一个进顶层（这样「加载更多」还能接着用那条游标），
                    // 其余的按 Rust 引擎的 `sets` 形状带出去，前端已经有「结果集 1/2…」标签。
                    String extra = cursorBinds.length > 1 ? cursorSets(cs, cursorBinds, maxRows) : "";
                    if (first == null) {
                        body = "\"kind\":\"update\",\"updateCount\":0";
                    } else {
                        body = readRows(first, maxRows);
                        keep = cursor == first;
                        if (keep) {
                            cursorStmt = st;
                        }
                    }
                    if (!extra.isEmpty()) {
                        body = body + ",\"sets\":" + extra;
                    }
                } else {
                    if (binds == null) st = conn.createStatement();
                    else {
                        PreparedStatement ps = conn.prepareStatement(toQuestionMarks(sql));
                        st = ps;
                        for (int i=0; i<binds.size(); i+=2) {
                            int n=i/2+1; String type=binds.get(i), value=binds.get(i+1);
                            if ("null".equals(type)) ps.setNull(n, java.sql.Types.VARCHAR);
                            else if ("number".equals(type)) ps.setBigDecimal(n,new java.math.BigDecimal(value));
                            else if ("bool".equals(type)) ps.setInt(n,"true".equals(value)?1:0);
                            else ps.setString(n,value);
                        }
                    }
                    st.setQueryTimeout(timeout);
                    st.setFetchSize(Math.max(2, Math.min(127, maxRows) + 1));
                    running = st; // 让 cancel 能找到它
                    boolean hasRs = binds == null ? st.execute(sql) : ((PreparedStatement)st).execute();
                    if (hasRs) {
                        ResultSet rs = st.getResultSet();
                        body = readRows(rs, maxRows);
                        keep = cursor == rs;
                        if (keep) {
                            cursorStmt = st;
                        }
                    } else {
                        int uc = st.getUpdateCount();
                        body = "\"kind\":\"update\",\"updateCount\":" + uc;
                        trackTx(head, uc);
                    }
                }
                if (st != null && FOR_UPDATE.matcher(stripLiterals(sql).toLowerCase()).find()) {
                    trackTx("lock", 0);
                }
                long ms = System.currentTimeMillis() - t0;
                // 必须在 dbmsOutput() 之前取快照：那段 get_line 循环也会产生逻辑读
                long[] statAfter = statBefore == null ? null : statSnapshot();
                return "{" + body + ",\"ms\":" + ms + ",\"stats\":" + statsJson(statBefore, statAfter)
                        + ",\"output\":" + (deferOutput ? "[]" : dbmsOutput()) + ",\"tx\":" + txJson() + "}";
            } finally {
                running = null;
                if (!keep && st != null) {
                    try {
                        st.close();
                    } catch (SQLException ignore) {
                        // 忽略
                    }
                }
            }
        }

        /**
         * 找出这条语句里「游标 OUT 参数」的位置（1 起，与 `:N` 的 N 一致）。
         *
         * 空数组 = 照常走普通 Statement。认不出就返回空：宁可让它在老路径上报
         * `ORA-01008`，也不要把普通绑定参数误当游标注册（那样报的是更难懂的类型错）。
         */
        static int[] cursorOutBinds(String sql) {
            java.util.regex.Matcher m = CURSOR_OPEN.matcher(stripLiterals(sql));
            java.util.List<Integer> found = new java.util.ArrayList<Integer>();
            while (m.find()) {
                int idx = Integer.parseInt(m.group(1));
                if (!found.contains(Integer.valueOf(idx))) {
                    found.add(Integer.valueOf(idx));
                }
            }
            int[] out = new int[found.size()];
            for (int i = 0; i < out.length; i++) {
                out[i] = found.get(i).intValue();
            }
            return out;
        }

        /** 把 `:N` 改写成 JDBC 的 `?`（字符串常量与注释里的不动）。 */
        static String toQuestionMarks(String sql) {
            StringBuilder b = new StringBuilder(sql.length());
            int i = 0;
            int n = sql.length();
            while (i < n) {
                char c = sql.charAt(i);
                int quoted = qQuoteEnd(sql, i);
                if (quoted > i) {
                    b.append(sql, i, quoted);
                    i = quoted;
                } else if (c == '\'' || c == '"') {
                    int j = i++;
                    while (i < n) {
                        if (sql.charAt(i) == c) {
                            if (i + 1 < n && sql.charAt(i + 1) == c) {
                                i += 2;
                                continue;
                            }
                            i++;
                            break;
                        }
                        i++;
                    }
                    b.append(sql, j, Math.min(i, n));
                } else if (c == '-' && i + 1 < n && sql.charAt(i + 1) == '-') {
                    int j = i;
                    while (i < n && sql.charAt(i) != '\n') {
                        i++;
                    }
                    b.append(sql, j, i);
                } else if (c == '/' && i + 1 < n && sql.charAt(i + 1) == '*') {
                    int j = i;
                    i += 2;
                    while (i + 1 < n && !(sql.charAt(i) == '*' && sql.charAt(i + 1) == '/')) {
                        i++;
                    }
                    i = Math.min(i + 2, n);
                    b.append(sql, j, i);
                } else if (c == ':' && i + 1 < n && Character.isDigit(sql.charAt(i + 1))) {
                    int j = i + 1;
                    while (j < n && Character.isDigit(sql.charAt(j))) {
                        j++;
                    }
                    b.append('?');
                    i = j;
                } else {
                    b.append(c);
                    i++;
                }
            }
            return b.toString();
        }

        /**
         * 准备游标 OUT 参数的调用。
         *
         * **不能去掉结尾的 `;`**：这是 PL/SQL 匿名块自己的 `end;`（不是语句结束符），
         * 去掉就变成 `begin … end`，真库报 `PLS-00103 出现符号 end-of-file`（实测踩过）。
         * 普通 SQL 的尾分号由 {@code normalize} 处理，那条路不走这里。
         */
        private CallableStatement prepareCursorCall(String sql, int[] binds) throws SQLException {
            CallableStatement cs = conn.prepareCall(toQuestionMarks(sql));
            for (int idx : binds) {
                cs.registerOutParameter(idx, CURSOR_TYPE);
            }
            return cs;
        }

        /** 取第 idx 个参数上的游标；万一不是游标（比如用户写了 INTO 别的类型）返回 null。 */
        private static ResultSet cursorResult(CallableStatement cs, int idx) throws SQLException {
            Object v = cs.getObject(idx);
            return v instanceof ResultSet ? (ResultSet) v : null;
        }

        /**
         * 第 2 个及以后的游标，按 Rust 引擎 `implicit_sets` 的形状拼成 `sets` 数组。
         * 第一个游标已经在顶层（`kind:"rows"`），这里不重复放。
         */
        private String cursorSets(CallableStatement cs, int[] binds, int maxRows) throws SQLException {
            StringBuilder b = new StringBuilder("[");
            boolean any = false;
            for (int k = 1; k < binds.length; k++) {
                ResultSet rs = cursorResult(cs, binds[k]);
                if (rs == null) {
                    continue;
                }
                if (any) {
                    b.append(',');
                }
                b.append(setJson(rs, maxRows));
                any = true;
                try {
                    rs.close();
                } catch (SQLException ignore) {
                    // 忽略
                }
            }
            b.append(']');
            return any ? b.toString() : "";
        }

        /** 一段结果集：`{columns, rows, rowCount, hasMore}`，与 Rust 侧 `implicit_sets` 同形。 */
        private String setJson(ResultSet rs, int maxRows) throws SQLException {
            ResultSetMetaData md = rs.getMetaData();
            // 同上：先取列信息再取行，顺序反了会撞「关闭的语句」
            String cols = columnsJson(md);
            Page p = pageOf(rs, md.getColumnCount(), maxRows, fullLob);
            return "{\"columns\":" + cols + ",\"rows\":" + p.rows
                    + ",\"rowCount\":" + p.count + ",\"hasMore\":" + p.hasMore + "}";
        }

        /**
         * 读一次会话统计，顺序：[db block gets, consistent gets, physical reads, execute count]。
         *
         * <p>读不到就返回 null —— 「没有权限读统计」是能力降级，不是错误，也**不是 0**。
         * 四项的名字必须与 Rust 引擎（{@code db_rust.rs} 的 STAT_NAMES）逐字一致，
         * 否则同一条 SQL 换引擎会给出两种逻辑读。
         */
        private long[] statSnapshot() {
            Statement st = null;
            ResultSet rs = null;
            try {
                st = conn.createStatement();
                rs = st.executeQuery("select n.name, m.value from v$mystat m, v$statname n "
                        + "where n.statistic# = m.statistic# and n.name in ("
                        + "'db block gets','consistent gets','physical reads','execute count')");
                long[] v = new long[4];
                int found = 0;
                while (rs.next()) {
                    String name = rs.getString(1);
                    long val = rs.getLong(2);
                    if (name == null) {
                        continue;
                    }
                    name = name.trim().toLowerCase();
                    if ("db block gets".equals(name)) {
                        v[0] = val;
                        found++;
                    } else if ("consistent gets".equals(name)) {
                        v[1] = val;
                        found++;
                    } else if ("physical reads".equals(name)) {
                        v[2] = val;
                        found++;
                    } else if ("execute count".equals(name)) {
                        v[3] = val;
                        found++;
                    }
                }
                return found > 0 ? v : null;
            } catch (SQLException e) {
                return null;
            } finally {
                try {
                    if (rs != null) {
                        rs.close();
                    }
                } catch (SQLException ignore) {
                    // 忽略
                }
                try {
                    if (st != null) {
                        st.close();
                    }
                } catch (SQLException ignore) {
                    // 忽略
                }
            }
        }

        /** 差值 → JSON。与 Rust 侧同一组字段，`logicalReads` 都在服务端算好，前端不重复推导。 */
        private String statsJson(long[] before, long[] after) {
            if (before == null || after == null) {
                return "null";
            }
            long[] d = new long[4];
            for (int i = 0; i < 4; i++) {
                d[i] = Math.max(0, after[i] - before[i]);
            }
            return "{\"dbBlockGets\":" + d[0] + ",\"consistentGets\":" + d[1]
                    + ",\"logicalReads\":" + (d[0] + d[1]) + ",\"physicalReads\":" + d[2]
                    + ",\"executeCount\":" + d[3] + "}";
        }

        private void trackTx(String head, int updateCount) throws SQLException {
            if (conn.getAutoCommit()) {
                return;
            }
            if (DDL.matcher(head).find()) {
                resetTx(); // Oracle 的 DDL 前后各隐式提交一次
                return;
            }
            // 手写 commit/rollback 也是真的结束了事务。不认它，计数永远清不掉，
            // 之后 setReadOnly 会被「有未提交写入」永久挡住，而库里其实早提交完了。
            if (TX_END.matcher(head).find()) {
                resetTx();
                return;
            }
            // `for update`（head 传 "lock"）与 PL/SQL 块里的 DML，首关键字都不是 DML，
            // 只按 WRITES 判会漏计：界面一直显示「0 条未提交」，随后 setReadOnly、
            // 切 schema、关标签触发的 rollback 会静默丢掉行锁与写入。
            // 宁可多计一次（用户点一下提交即可），也不能少计。
            boolean opensTx = WRITES.matcher(head).find()
                    || PLSQL.matcher(head).find()
                    || "lock".equals(head);
            if (opensTx) {
                if (txStatements == 0) {
                    txSince = System.currentTimeMillis();
                }
                txStatements++;
                if (updateCount > 0) {
                    txRows += updateCount;
                }
            }
        }

        private String readRows(ResultSet rs, int maxRows) throws SQLException {
            ResultSetMetaData md = rs.getMetaData();
            // **列信息必须在 page() 之前取**：page 取完（没更多行）会 closeCursor()，
            // 之后再读元数据就是「ORA-17009 关闭的语句」（2026-10-31 实测踩过，堆栈指到 columnsJson）。
            String cols = columnsJson(md);
            cursor = rs;
            cursorCols = md.getColumnCount();
            String page = page(maxRows);
            return "\"kind\":\"rows\",\"columns\":" + cols + "," + page;
        }

        /** 列信息（`[{name,type,precision,scale}]`）。总览表与 `sets` 共用同一份形状。 */
        static String columnsJson(ResultSetMetaData md) throws SQLException {
            int n = md.getColumnCount();
            StringBuilder cols = new StringBuilder("[");
            for (int i = 1; i <= n; i++) {
                if (i > 1) {
                    cols.append(',');
                }
                cols.append("{\"name\":\"").append(esc(md.getColumnLabel(i)))
                        .append("\",\"type\":\"").append(esc(typeName(md, i)))
                        .append("\",\"precision\":").append(safeInt(md.getPrecision(i)))
                        .append(",\"scale\":").append(safeInt(md.getScale(i)))
                        .append('}');
            }
            cols.append(']');
            return cols.toString();
        }

        /** 一页行（纯函数：不动 `cursor` / `cursorStmt`，供多结果集复用）。 */
        static final class Page {
            final String rows;
            final int count;
            final boolean hasMore;

            Page(String rows, int count, boolean hasMore) {
                this.rows = rows;
                this.count = count;
                this.hasMore = hasMore;
            }
        }

        static Page pageOf(ResultSet rs, int cols, int maxRows, boolean fullLob) throws SQLException {
            StringBuilder rows = new StringBuilder("[");
            int count = 0;
            boolean hasMore = false;
            while (true) {
                if (!rs.next()) {
                    break;
                }
                if (count > 0) {
                    rows.append(',');
                }
                rows.append('[');
                for (int i = 1; i <= cols; i++) {
                    if (i > 1) {
                        rows.append(',');
                    }
                    rows.append(value(rs, i, fullLob));
                }
                rows.append(']');
                count++;
                if (count >= maxRows) {
                    // 不预读下一行：Oracle 游标不能回退，预读会把一行吞掉
                    hasMore = true;
                    break;
                }
            }
            rows.append(']');
            return new Page(rows.toString(), count, hasMore);
        }

        /** 从当前游标再取最多 maxRows 行；取完就关游标。 */
        private String page(int maxRows) throws SQLException {
            Page p = pageOf(cursor, cursorCols, maxRows, fullLob);
            if (!p.hasMore) {
                closeCursor();
            }
            return "\"rows\":" + p.rows + ",\"rowCount\":" + p.count + ",\"hasMore\":" + p.hasMore;
        }

        private String more(int maxRows) throws SQLException {
            requireConn();
            if (cursor == null) {
                throw new SQLException("没有可以继续读取的结果（游标已关闭，重新执行一次）");
            }
            long t0 = System.currentTimeMillis();
            try {
                String page = page(maxRows);
                return "{" + page + ",\"ms\":" + (System.currentTimeMillis() - t0) + "}";
            } catch (SQLException e) {
                closeCursor();
                throw e;
            }
        }

        /**
         * 按需取一格大文本的完整值（结果集里只有 {@link #CLOB_PREVIEW} 的预览）。
         *
         * 与 Rust 侧 `lob_value` 同一套写法：外面套一层「编号 + 取第 N 行」，
         * 服务端只回一行一列，也不碰「加载更多」那条游标。
         *
         * `maxChars` 的单位**随列类型**：文本是字符、二进制（RAW / LONG RAW / BLOB）是字节
         * （hex 回传会把长度翻倍，字符预算用在这里等于白扔一半）——与 Rust 侧
         * {@link #LOB_VIEW_MAX} 口径必须一致，否则同一个格子换引擎长度就变。
         */
        private String lobValue(String raw, int rowIndex, String column, int maxChars, boolean direct) throws Exception {
            requireConn();
            String sql = normalize(raw);
            if (sql.isEmpty()) {
                throw new SQLException("SQL 是空的");
            }
            int max = Math.max(1, Math.min(LOB_VIEW_MAX, maxChars));
            String ident = "\"" + column.replace("\"", "\"\"") + "\"";
            String probe = direct ? sql : "select " + ident + " as \"__nc_lob\" from "
                    + "(select t.*, rownum as \"__ncforge_rn\" from (" + sql + ") t) "
                    + "where \"__ncforge_rn\" = " + (rowIndex + 1);
            long t0 = System.currentTimeMillis();
            try (Statement st = conn.createStatement()) {
                st.setQueryTimeout(120);
                try (ResultSet rs = st.executeQuery(probe)) {
                    if (!rs.next()) {
                        throw new SQLException("第 " + (rowIndex + 1)
                                + " 行已经不存在（结果可能已变化，请重新执行查询）");
                    }
                    int type = rs.getMetaData().getColumnType(1);
                    if (type == Types.BINARY || type == Types.VARBINARY || type == Types.LONGVARBINARY || type == Types.BLOB) {
                        // 二进制按**字节**算预算：4 MiB 的值 hex 出来 8M 字符，这是上限本身。
                        int cap = max;
                        try (java.io.InputStream stream = rs.getBinaryStream(1)) {
                            java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
                            if (stream != null) {
                                byte[] buffer = new byte[8192];
                                while (bytes.size() <= cap) {
                                    int n = stream.read(buffer, 0, Math.min(buffer.length, cap + 1 - bytes.size()));
                                    if (n < 0) break;
                                    bytes.write(buffer, 0, n);
                                }
                            }
                            int size = Math.min(bytes.size(), cap);
                            byte[] body = bytes.toByteArray();
                            return "{\"value\":\"" + hex(Arrays.copyOf(body, size), cap) + "\",\"chars\":" + size * 2
                                    + ",\"size\":" + size
                                    + ",\"truncated\":" + (bytes.size() > cap) + ",\"ms\":" + (System.currentTimeMillis() - t0) + "}";
                        }
                    }
                    Object o = rs.getObject(1);
                    String text;
                    if (o instanceof Clob) {
                        // 多读一个字符才能把「刚好等于上限」与「真的还有」分开；
                        // 详情页不要尾注（尾注会混进解码 / JSON 解析），截断靠回包字段说。
                        text = clobText((Clob) o, max + 1, false);
                    } else if (o == null || rs.wasNull()) {
                        text = cutBody(rs.getString(1), max + 1);
                    } else {
                        text = cutBody(String.valueOf(o), max + 1);
                    }
                    text = text == null ? "" : text;
                    boolean truncated = text.codePointCount(0, text.length()) > max;
                    if (truncated) {
                        text = cutBody(text, max);
                    }
                    int chars = text.codePointCount(0, text.length());
                    return "{\"value\":\"" + esc(text) + "\",\"chars\":" + chars
                            + ",\"size\":" + chars
                            + ",\"truncated\":" + truncated
                            + ",\"ms\":" + (System.currentTimeMillis() - t0) + "}";
                }
            }
        }

        private void closeCursor() {
            if (cursor != null) {
                try {
                    cursor.close();
                } catch (SQLException ignore) {
                    // 忽略
                }
                cursor = null;
            }
            if (cursorStmt != null) {
                try {
                    cursorStmt.close();
                } catch (SQLException ignore) {
                    // 忽略
                }
                cursorStmt = null;
            }
        }

        private void closeAllCursors() {
            closeCursor();
            for (CursorState state : resultCursors.values()) state.close();
            resultCursors.clear();
        }

        /** 取出 DBMS_OUTPUT 缓冲（没开或没有权限就是空数组）。 */
        private String dbmsOutput() {
            // 断线时 `conn` 已被 closeQuietly 置空；这里再 prepareCall 会抛 NPE，
            // 而本方法只 catch SQLException ⇒ 整条批量命令会被当成桥内部错误丢掉。
            // 没有连接就没有输出可取，直接回空数组。
            if (conn == null) {
                return "[]";
            }
            StringBuilder sb = new StringBuilder("[");
            CallableStatement cs = null;
            try {
                cs = conn.prepareCall("begin dbms_output.get_line(?, ?); end;");
                cs.registerOutParameter(1, Types.VARCHAR);
                cs.registerOutParameter(2, Types.INTEGER);
                int n = 0;
                while (n < 5000) {
                    cs.execute();
                    if (cs.getInt(2) != 0) {
                        break;
                    }
                    if (n++ > 0) {
                        sb.append(',');
                    }
                    String l = cs.getString(1);
                    sb.append('"').append(esc(l == null ? "" : l)).append('"');
                }
            } catch (SQLException ignore) {
                // 忽略
            } finally {
                if (cs != null) {
                    try {
                        cs.close();
                    } catch (SQLException ignore) {
                        // 忽略
                    }
                }
            }
            return sb.append(']').toString();
        }

        // ───────────────────── 元数据 ─────────────────────

        private String tables() throws SQLException {
            requireConn();
            // 按**当前默认 schema** 过滤，不是登录账号：切了 schema 之后树里列的必须和
            // 「不带前缀能解析到的表」一致，否则会出现「树上有、SQL 报 ORA-00942」。
            // 用 all_* 而不是 user_*：user_* 永远只有登录账号自己的表，切过去就是空的。
            // 代价是没授权的表不显示 —— 那正是「能查什么」的真实边界，不是缺陷。
            String q = "select table_name, 'TABLE' from all_tables"
                    + " where owner = sys_context('userenv','current_schema')"
                    + " and table_name not like 'BIN$%'"
                    + " union all select view_name, 'VIEW' from all_views"
                    + " where owner = sys_context('userenv','current_schema') order by 1";
            Statement st = conn.createStatement();
            st.setFetchSize(512);
            StringBuilder sb = new StringBuilder("[");
            int n = 0;
            try {
                ResultSet rs = st.executeQuery(q);
                while (rs.next()) {
                    if (n++ > 0) {
                        sb.append(',');
                    }
                    sb.append("{\"name\":\"").append(esc(rs.getString(1)))
                            .append("\",\"kind\":\"").append(rs.getString(2)).append("\"}");
                }
                rs.close();
            } finally {
                st.close();
            }
            return "{\"tables\":" + sb.append(']') + ",\"count\":" + n + "}";
        }

        /**
         * 会话与锁：谁在跑、谁在等、谁锁了哪张表。**只读**，不生成也不执行 kill。
         *
         * <p>权限边界：{@code v$session} 普通账号可读；{@code v$locked_object} 多数客户库只给 DBA，
         * 读不到时回 {@code granted:false}，前端显示黄条与授权语句——<b>不能当成「没有锁」</b>
         * （那是把事故说成正常）。
         *
         * <p>JSON 形状必须与 {@code db_rust.rs::sessions()} 完全一致：字段名、null 语义、
         * {@code granted} 含义都对齐。不一致会变成「换个引擎面板就空白」这种只在个别人机器上
         * 复现的 bug。
         */
        private String sessions() throws SQLException {
            requireConn();
            String q = "select s.sid, s.serial#, s.username, s.machine, s.program, s.status,"
                    + " s.blocking_session, s.event, s.wait_class, s.seconds_in_wait,"
                    + " s.last_call_et, s.sql_id from v$session s"
                    + " where s.type = 'USER'"
                    + " and (s.status = 'ACTIVE' or s.blocking_session is not null)"
                    + " order by nvl(s.blocking_session, s.sid), s.sid";
            List<String[]> raw = new ArrayList<String[]>();
            Statement st = conn.createStatement();
            try {
                ResultSet rs = st.executeQuery(q);
                while (rs.next()) {
                    long sid = rs.getLong(1);
                    long serial = rs.getLong(2);
                    String user = nz(rs.getString(3));
                    String machine = nz(rs.getString(4));
                    String program = nz(rs.getString(5));
                    String status = nz(rs.getString(6));
                    long blocker = rs.getLong(7);
                    boolean blockerNull = rs.wasNull();
                    String event = nz(rs.getString(8));
                    String waitClass = nz(rs.getString(9));
                    long waitSec = rs.getLong(10);
                    if (rs.wasNull()) {
                        waitSec = 0;
                    }
                    long elapsed = rs.getLong(11);
                    if (rs.wasNull()) {
                        elapsed = 0;
                    }
                    String sqlId = nz(rs.getString(12));
                    raw.add(new String[]{
                        String.valueOf(sid), String.valueOf(serial), user, machine, program,
                        status, blockerNull ? null : String.valueOf(blocker), event, waitClass,
                        String.valueOf(waitSec), String.valueOf(elapsed), sqlId
                    });
                }
                rs.close();
            } finally {
                st.close();
            }

            // 锁：读不到权限就记 granted=false，绝不返回「空锁列表」冒充「没有锁」
            boolean granted = true;
            Map<Long, List<String>> locks = new LinkedHashMap<Long, List<String>>();
            try {
                Statement ls = conn.createStatement();
                try {
                    ResultSet rs = ls.executeQuery(
                            "select l.session_id, o.owner, o.object_name, o.object_type, l.locked_mode"
                                    + " from v$locked_object l join all_objects o"
                                    + " on o.object_id = l.object_id");
                    while (rs.next()) {
                        long sid = rs.getLong(1);
                        String text = nz(rs.getString(2)) + "." + nz(rs.getString(3))
                                + "(" + nz(rs.getString(4)) + ",L" + rs.getLong(5) + ")";
                        List<String> v = locks.get(Long.valueOf(sid));
                        if (v == null) {
                            v = new ArrayList<String>();
                            locks.put(Long.valueOf(sid), v);
                        }
                        v.add(text);
                    }
                    rs.close();
                } finally {
                    ls.close();
                }
            } catch (SQLException e) {
                granted = false;
            }

            // SQL 文本：v$sql 在低权限账号下常常只返回自己的语句，读不到就留空（前端只显示 sqlId）
            Map<String, String> texts = new LinkedHashMap<String, String>();
            try {
                Statement qs = conn.createStatement();
                try {
                    ResultSet rs = qs.executeQuery(
                            "select sql_id, sql_text from v$sql"
                                    + " where sql_id is not null and rownum <= 500");
                    while (rs.next()) {
                        texts.put(nz(rs.getString(1)), cut(rs.getString(2), 300));
                    }
                    rs.close();
                } finally {
                    qs.close();
                }
            } catch (SQLException e) {
                // 读不到就没有 SQL 文本，其余照常
            }

            StringBuilder sb = new StringBuilder("{\"rows\":[");
            for (int i = 0; i < raw.size(); i++) {
                String[] r = raw.get(i);
                if (i > 0) {
                    sb.append(',');
                }
                sb.append("{\"sid\":").append(r[0])
                        .append(",\"serial\":").append(r[1])
                        .append(",\"user\":\"").append(esc(r[2]))
                        .append("\",\"machine\":\"").append(esc(r[3]))
                        .append("\",\"program\":\"").append(esc(r[4]))
                        .append("\",\"status\":\"").append(esc(r[5]))
                        .append("\",\"blocker\":").append(r[6] == null ? "null" : r[6])
                        .append(",\"event\":\"").append(esc(r[7]))
                        .append("\",\"waitClass\":\"").append(esc(r[8]))
                        .append("\",\"waitSec\":").append(r[9])
                        .append(",\"elapsedSec\":").append(r[10])
                        .append(",\"sqlId\":\"").append(esc(r[11]))
                        .append("\",\"locked\":[");
                List<String> lk = locks.get(Long.valueOf(Long.parseLong(r[0])));
                if (lk != null) {
                    for (int j = 0; j < lk.size(); j++) {
                        if (j > 0) {
                            sb.append(',');
                        }
                        sb.append('"').append(esc(lk.get(j))).append('"');
                    }
                }
                sb.append(']');
                String text = texts.get(r[11]);
                sb.append(",\"sql\":\"").append(text == null ? "" : esc(text)).append("\"}");
            }
            return sb.append("],\"granted\":").append(granted).append('}').toString();
        }

        /** NC 元数据里的表中文名（md_table.displayname）。不是 NC 库就返回空。 */
        private String ncNames() throws SQLException {
            requireConn();
            StringBuilder sb = new StringBuilder("{");
            int n = 0;
            Statement st = conn.createStatement();
            st.setFetchSize(512);
            try {
                ResultSet rs = st.executeQuery("select lower(name), displayname from md_table where displayname is not null");
                while (rs.next()) {
                    if (n++ > 0) {
                        sb.append(',');
                    }
                    sb.append('"').append(esc(rs.getString(1))).append("\":\"").append(esc(rs.getString(2))).append('"');
                }
                rs.close();
            } catch (SQLException e) {
                // 没有 md_table：普通库
            } finally {
                st.close();
            }
            return "{\"names\":" + sb.append('}') + ",\"count\":" + n + "}";
        }

        /**
         * 只读查询：用**自己的** Statement/ResultSet，取完立刻关。
         *
         * 两条硬约束：
         * ① 绝不碰 `cursor` / `cursorStmt`（那是 `exec` 的「加载更多」槽）——
         *    借来查一句元数据会把用户结果集的游标顶掉，表现为「跑完之后加载更多没了」；
         * ② 不改事务状态（不 commit / 不 rollback / 不碰 autocommit）。
         *
         * 返回形状与 `exec` 的 rows 一致，让 Rust 侧用同一套解析。**不在这里拼业务 JSON**：
         * 2026-11-02 的 `columnsZh` 就是因为手拼多包了一层 `names`，整行 JSON 不合法 ⇒
         * Rust 当「非协议输出」丢弃 ⇒ 命令干等 60 秒超时 ⇒ 前端静默，界面像功能没做。
         */
        private String query(String sql, int maxRows) throws SQLException {
            requireConn();
            Statement st = conn.createStatement();
            try {
                st.setQueryTimeout(30);
                ResultSet rs = st.executeQuery(sql);
                try {
                    ResultSetMetaData md = rs.getMetaData();
                    int n = md.getColumnCount();
                    String cols = columnsJson(md);
                    // 内部元数据 / 探针查询：跟导出通道无关，保持网格的预览口径。
                    Page p = pageOf(rs, n, maxRows, false);
                    return "{\"columns\":" + cols + ",\"rows\":" + p.rows
                            + ",\"rowCount\":" + p.count + ",\"hasMore\":" + p.hasMore + "}";
                } finally {
                    rs.close();
                }
            } finally {
                st.close();
            }
        }

        /**
         * 元数据入参 `schema.table` → {owner, table}，都转大写；不带 schema 时 owner 为 null
         * （退回连接的 current_schema）。
         *
         * 必须拆：整串丢进 `table_name = ?` 查不到任何行，且不报错——上层会把
         * 「表有主键」误判成「没有主键」，SQL 控制台结果页被锁成只读。
         */
        private String[] qualified(String table) {
            String s = table == null ? "" : table.trim();
            int dot = s.indexOf('.');
            if (dot > 0 && dot < s.length() - 1) {
                return new String[] { s.substring(0, dot).trim().toUpperCase(), s.substring(dot + 1).trim().toUpperCase() };
            }
            return new String[] { null, s.toUpperCase() };
        }

        private String columns(String table) throws SQLException {
            requireConn();
            String[] qn = qualified(table);
            String owner = qn[0];
            String t = qn[1];
            Map<String, String> zh = ncColumnNames(t);
            Set<String> pk = new HashSet<String>();
            Map<String, List<String>> keys = columnKeys(t, owner, pk);
            String q = "select c.column_name, c.data_type, c.char_length, c.data_precision, c.data_scale,"
                    + " c.nullable, c.data_default, cc.comments"
                    + " from all_tab_columns c left join all_col_comments cc"
                    + " on cc.owner = c.owner and cc.table_name = c.table_name"
                    + " and cc.column_name = c.column_name"
                    + (owner == null
                            ? " where c.owner = sys_context('userenv','current_schema') and c.table_name = ?"
                            : " where c.owner = ? and c.table_name = ?")
                    + " order by c.column_id";
            PreparedStatement ps = conn.prepareStatement(q);
            StringBuilder sb = new StringBuilder("[");
            int n = 0;
            try {
                if (owner == null) {
                    ps.setString(1, t);
                } else {
                    // owner 在前：`where c.owner = ? and c.table_name = ?`
                    ps.setString(1, owner);
                    ps.setString(2, t);
                }
                ResultSet rs = ps.executeQuery();
                while (rs.next()) {
                    String name = rs.getString(1);
                    String type = rs.getString(2);
                    int len = rs.getInt(3);
                    int prec = rs.getInt(4);
                    boolean precNull = rs.wasNull();
                    int scale = rs.getInt(5);
                    boolean nullable = "Y".equals(rs.getString(6));
                    String def = rs.getString(7); // LONG 列必须按顺序读
                    String comment = rs.getString(8);
                    if (n++ > 0) {
                        sb.append(',');
                    }
                    sb.append("{\"name\":\"").append(esc(name))
                            .append("\",\"type\":\"").append(esc(type))
                            .append("\",\"size\":").append(len > 0 ? len : (precNull ? 0 : prec))
                            .append(",\"full\":\"").append(esc(fullType(type, len, prec, precNull, scale)))
                            .append("\",\"nullable\":").append(nullable)
                            .append(",\"pk\":").append(pk.contains(name))
                            .append(",\"keys\":").append(keys.containsKey(name) ? keys.get(name).toString() : "[]")
                            .append(",\"default\":").append(def == null ? "null" : "\"" + esc(def.trim()) + "\"")
                            .append(",\"comment\":").append(comment == null ? "null" : "\"" + esc(comment) + "\"")
                            .append(",\"zh\":").append(zh.containsKey(name.toLowerCase()) ? "\"" + esc(zh.get(name.toLowerCase())) + "\"" : "null")
                            .append('}');
                }
                rs.close();
            } finally {
                ps.close();
            }
            return "{\"table\":\"" + esc(table) + "\",\"columns\":" + sb.append(']') + "}";
        }

        /**
         * 过程 / 函数的参数清单（SQL 编辑器签名帮助用）。与 Rust 侧 {@code arguments} 同口径：
         * 支持 {@code proc} 与 {@code pkg.proc}；owner 固定取 current_schema。
         *
         * 重载必须按 subprogram_id 分开返回——按过程名合成一个会让参数个数对不上的调用
         * 拿到错误的签名提示。position = 0 是函数返回值，不进 args。
         */
        private String arguments(String name) throws SQLException {
            requireConn();
            String pkg = null;
            String proc = name;
            int dot = name.lastIndexOf('.');
            if (dot > 0) {
                pkg = name.substring(0, dot);
                proc = name.substring(dot + 1);
            }
            String q = "select a.package_name, a.subprogram_id, a.position, a.argument_name, a.data_type,"
                    + " a.in_out, a.defaulted"
                    + " from all_arguments a"
                    + " where a.owner = sys_context('userenv','current_schema')"
                    + " and lower(a.object_name) = lower(?)"
                    + (pkg == null
                            ? " and a.package_name is null"
                            : " and lower(a.package_name) = lower(?)")
                    + " order by a.subprogram_id, a.position";
            PreparedStatement ps = conn.prepareStatement(q);
            LinkedHashMap<Integer, String> pkgs = new LinkedHashMap<Integer, String>();
            LinkedHashMap<Integer, String> rets = new LinkedHashMap<Integer, String>();
            LinkedHashMap<Integer, StringBuilder> args = new LinkedHashMap<Integer, StringBuilder>();
            try {
                ps.setString(1, proc);
                if (pkg != null) {
                    ps.setString(2, pkg);
                }
                ResultSet rs = ps.executeQuery();
                while (rs.next()) {
                    String packageName = rs.getString(1);
                    int sub = rs.getInt(2);
                    int pos = rs.getInt(3);
                    String argName = rs.getString(4);
                    String type = rs.getString(5);
                    String inOut = rs.getString(6);
                    boolean defaulted = "Y".equals(rs.getString(7));
                    if (!args.containsKey(sub)) {
                        pkgs.put(sub, packageName);
                        rets.put(sub, null);
                        args.put(sub, new StringBuilder());
                    }
                    if (pos == 0) {
                        rets.put(sub, type);
                        continue;
                    }
                    StringBuilder sb = args.get(sub);
                    if (sb.length() > 0) {
                        sb.append(',');
                    }
                    sb.append("{\"name\":\"").append(esc(argName == null ? "" : argName))
                            .append("\",\"type\":\"").append(esc(type == null ? "" : type))
                            .append("\",\"inOut\":\"").append(esc(inOut == null ? "IN" : inOut))
                            .append("\",\"defaulted\":").append(defaulted)
                            .append('}');
                }
                rs.close();
            } finally {
                ps.close();
            }
            StringBuilder out = new StringBuilder("{\"name\":\"").append(esc(name))
                    .append("\",\"overloads\":[");
            boolean first = true;
            for (Map.Entry<Integer, StringBuilder> e : args.entrySet()) {
                if (!first) {
                    out.append(',');
                }
                first = false;
                String p = pkgs.get(e.getKey());
                String r = rets.get(e.getKey());
                out.append("{\"package\":").append(p == null ? "null" : "\"" + esc(p) + "\"")
                        .append(",\"subprogramId\":").append(e.getKey())
                        .append(",\"returns\":").append(r == null ? "null" : "\"" + esc(r) + "\"")
                        .append(",\"args\":[").append(e.getValue()).append("]}");
            }
            return out.append("]}").toString();
        }

        private Map<String, String> ncColumnNames(String table) {
            Map<String, String> m = new LinkedHashMap<String, String>();
            PreparedStatement ps = null;
            try {
                ps = conn.prepareStatement("select lower(c.name), c.displayname from md_column c"
                        + " where lower(c.tableid) = lower(?) and c.displayname is not null");
                ps.setString(1, table);
                ResultSet rs = ps.executeQuery();
                while (rs.next()) {
                    m.put(rs.getString(1), rs.getString(2));
                }
                rs.close();
            } catch (SQLException e) {
                // 不是 NC 库
            } finally {
                if (ps != null) {
                    try {
                        ps.close();
                    } catch (SQLException ignore) {
                        // 忽略
                    }
                }
            }
            return m;
        }

        private Map<String, List<String>> columnKeys(String table, String owner, Set<String> pk) throws SQLException {
            Map<String, List<String>> out = new LinkedHashMap<String, List<String>>();
            PreparedStatement ps = conn.prepareStatement("select cc.column_name, c.constraint_type, c.constraint_name,"
                    + " cc.position, count(*) over (partition by c.owner, c.constraint_name), r.owner, r.table_name, rc.column_name"
                    + " from all_constraints c"
                    + " join all_cons_columns cc on cc.owner = c.owner"
                    + " and cc.constraint_name = c.constraint_name"
                    + " left join all_constraints r on c.constraint_type = 'R'"
                    + " and r.owner = c.r_owner and r.constraint_name = c.r_constraint_name"
                    + " left join all_cons_columns rc on rc.owner = r.owner"
                    + " and rc.constraint_name = r.constraint_name and rc.position = cc.position"
                    + (owner == null
                            ? " where c.owner = sys_context('userenv','current_schema')"
                            : " where c.owner = ?")
                    + " and c.table_name = ? and c.constraint_type in ('P','R','U')"
                    + " order by c.constraint_type, c.constraint_name, cc.position");
            try {
                if (owner == null) {
                    ps.setString(1, table);
                } else {
                    ps.setString(1, owner);
                    ps.setString(2, table);
                }
                ResultSet rs = ps.executeQuery();
                while (rs.next()) {
                    String column = rs.getString(1);
                    String kind = rs.getString(2);
                    if ("P".equals(kind)) pk.add(column);
                    List<String> fields = out.get(column);
                    if (fields == null) {
                        fields = new ArrayList<String>();
                        out.put(column, fields);
                    }
                    fields.add("{\"kind\":\"" + esc(kind)
                            + "\",\"name\":\"" + esc(rs.getString(3))
                            + "\",\"position\":" + rs.getInt(4)
                            + ",\"count\":" + rs.getInt(5)
                            + ",\"targetOwner\":" + keyNameJson(rs.getString(6))
                            + ",\"targetTable\":" + keyNameJson(rs.getString(7))
                            + ",\"targetColumn\":" + keyNameJson(rs.getString(8)) + "}");
                }
                rs.close();
            } finally {
                ps.close();
            }
            return out;
        }

        private String keyNameJson(String value) {
            return value == null ? "null" : "\"" + esc(value) + "\"";
        }

        private String indexes(String table) throws SQLException {
            requireConn();
            // 表页把「打开时的 schema」固化在标签里：按它读，别信会话的 current_schema
            // （切过 schema / 换过引擎后两者会不一致，读到的就是另一份同名表的索引）。
            String[] qn = qualified(table);
            String owner = qn[0];
            String t = qn[1];
            // all_ind_columns 没有 owner 列，只有 index_owner / table_owner。
            String q = "select i.index_name, i.uniqueness, i.status, ic.column_name"
                    + " from all_indexes i join all_ind_columns ic"
                    + " on ic.index_owner = i.owner and ic.index_name = i.index_name"
                    + " where i.table_owner = "
                    + (owner == null ? "sys_context('userenv','current_schema')" : "?")
                    + " and i.table_name = ? order by i.index_name, ic.column_position";
            PreparedStatement ps = conn.prepareStatement(q);
            Map<String, String[]> idx = new LinkedHashMap<String, String[]>();
            try {
                int n = 1;
                if (owner != null) {
                    ps.setString(n++, owner);
                }
                ps.setString(n, t);
                ResultSet rs = ps.executeQuery();
                while (rs.next()) {
                    String name = rs.getString(1);
                    String[] v = idx.get(name);
                    if (v == null) {
                        idx.put(name, new String[] { rs.getString(2), rs.getString(3), rs.getString(4) });
                    } else {
                        v[2] = v[2] + ", " + rs.getString(4);
                    }
                }
                rs.close();
            } finally {
                ps.close();
            }
            StringBuilder sb = new StringBuilder("[");
            int n = 0;
            for (Map.Entry<String, String[]> e : idx.entrySet()) {
                if (n++ > 0) {
                    sb.append(',');
                }
                sb.append("{\"name\":\"").append(esc(e.getKey()))
                        .append("\",\"unique\":").append("UNIQUE".equals(e.getValue()[0]))
                        .append(",\"status\":\"").append(esc(e.getValue()[1]))
                        .append("\",\"columns\":\"").append(esc(e.getValue()[2])).append("\"}");
            }
            return "{\"indexes\":" + sb.append(']') + "}";
        }

        /**
         * DDL。`otype` 为空 = 按表处理（TABLE 失败后回落 VIEW）；非空 = 该类型对象。
         *
         * `otype` 会被拼进 SQL（`dbms_metadata.get_ddl` 的类型是字面量、绑不进去），
         * 所以必须过 `OBJECT_TYPES` 白名单，认不出来的一律当表处理。
         *
         * 🔴 `schema.table` 必须拆开交给三参重载：整串当对象名传会 ORA-31603，而只靠
         * 会话的 current_schema 更糟——切过 schema / 换过引擎之后会话里的默认 schema
         * 可能已经不是表页记着的那个，读出来的 DDL 会指向另一份同名对象。
         */
        private String ddl(String table, String otype) throws SQLException {
            requireConn();
            Statement st = conn.createStatement();
            try {
                st.execute("begin"
                        + " dbms_metadata.set_transform_param(dbms_metadata.session_transform, 'SEGMENT_ATTRIBUTES', false);"
                        + " dbms_metadata.set_transform_param(dbms_metadata.session_transform, 'STORAGE', false);"
                        + " dbms_metadata.set_transform_param(dbms_metadata.session_transform, 'SQLTERMINATOR', true);"
                        + " end;");
            } finally {
                st.close();
            }
            String[] qn = qualified(table);
            String owner = qn[0];
            String t = qn[1];
            String ty = otype == null ? null : otype.toUpperCase();
            // INDEX 仅用于索引页的定义查看，不扩展对象树清单。
            if (ty != null && (OBJECT_TYPES.contains(ty) || "INDEX".equals(ty))) {
                // 对象 DDL 没有「依赖索引」那一段；拿到什么给什么
                String d = getDdl(ty, t, owner);
                return "{\"ddl\":\"" + esc(d.trim()) + "\",\"type\":\"" + esc(ty) + "\"}";
            }
            String main = tableOrViewDdl(t, owner);
            String idx = indexDdl(t, owner);
            return "{\"ddl\":\"" + esc((main.trim() + "\n\n" + idx.trim()).trim()) + "\"}";
        }

        /**
         * 表 / 视图 DDL：先按 `all_objects` 的真实类型调一次。
         *
         * 不能直接「TABLE 失败再试 VIEW」：类型写错时 Oracle 的报错文案会变成
         * 「对象 X 属于类型 VIEW, 在方案 Y 中未找到」，把真正的原因（owner 传错）
         * 整个盖住——真库实测一张 TABLE 会被告知「属于类型 VIEW」，用户只会更迷惑。
         * 查不出类型（无权限 / 收回站对象）才退回逐个试，且**保留 TABLE 的报错**。
         */
        private String tableOrViewDdl(String name, String owner) throws SQLException {
            String ty = objectTypeOf(name, owner);
            if (ty != null) {
                String kind = "VIEW".equals(ty) ? "VIEW"
                        : ("MATERIALIZED VIEW".equals(ty) ? "MATERIALIZED_VIEW" : "TABLE");
                return getDdl(kind, name, owner);
            }
            String first;
            String firstState;
            int firstCode;
            try {
                return getDdl("TABLE", name, owner);
            } catch (SQLException e) {
                first = e.getMessage();
                firstState = e.getSQLState();
                firstCode = e.getErrorCode();
            }
            try {
                return getDdl("VIEW", name, owner);
            } catch (SQLException ignore) {
                // 把第一个（TABLE 的）错误原样抛回去：它带的是真实类型
                throw new SQLException(first, firstState, firstCode);
            }
        }

        /** `all_objects.object_type`；查不到（或查询本身失败）返回 null，交给回落。 */
        private String objectTypeOf(String name, String owner) {
            String q = owner == null
                    ? "select object_type from all_objects"
                    + " where owner = sys_context('userenv','current_schema') and object_name = ?"
                    + " and object_type in ('TABLE','VIEW','MATERIALIZED VIEW')"
                    : "select object_type from all_objects where owner = ? and object_name = ?"
                    + " and object_type in ('TABLE','VIEW','MATERIALIZED VIEW')";
            try {
                PreparedStatement ps = conn.prepareStatement(q);
                try {
                    int i = 1;
                    if (owner != null) {
                        ps.setString(i++, owner);
                    }
                    ps.setString(i, name);
                    ResultSet rs = ps.executeQuery();
                    String s = rs.next() ? rs.getString(1) : null;
                    rs.close();
                    return s;
                } finally {
                    ps.close();
                }
            } catch (SQLException e) {
                return null;
            }
        }

        /** `dbms_metadata.get_ddl`：带 schema 用三参重载，不带沿用会话 current_schema。 */
        private String getDdl(String type, String name, String owner) throws SQLException {
            return owner == null
                    ? metadata("select dbms_metadata.get_ddl('" + type + "', ?) from dual", name)
                    : metadata2("select dbms_metadata.get_ddl('" + type + "', ?, ?) from dual", name, owner);
        }

        /** 本地拼一条索引需要的字典信息。 */
        private static final class IdxMeta {
            final String name;
            final boolean unique;
            boolean buildable = true;
            final List<String> cols = new ArrayList<String>();

            IdxMeta(String name, boolean unique) {
                this.name = name;
                this.unique = unique;
            }
        }

        /**
         * 表 DDL 的索引段：本地按字典拼装（与 Rust 侧 `index_ddl` 同一套判据）。
         *
         * 实测 `get_dependent_ddl('INDEX')` 固定耗约 390ms、与索引个数无关（3 个索引的表
         * 也是 390ms），同样的信息用字典查只要约 108ms；它还会把主键索引再输出一遍
         * （主 DDL 的 PRIMARY KEY 约束已经建了索引），整段复制执行会撞 ORA-00955。
         * 所以这里排除约束索引，只拼「能 100% 还原」的普通索引，其余回落 `get_ddl('INDEX')`。
         */
        private String indexDdl(String table, String tableOwner) throws SQLException {
            // 表页固化的 schema 优先；没有才退回会话 current_schema（与 Rust index_ddl 同口径）
            String ownerExpr = tableOwner == null ? "sys_context('userenv','current_schema')" : "?";
            // 约束索引必须单独查一次再做集合差：写成 `not exists` 会让 all_constraints
            // 这个字典视图按索引行反复展开，实测同一张表从 136ms 涨到 15.2 秒。
            String consSql = "select index_name from all_constraints"
                    + " where owner = " + ownerExpr
                    + " and table_name = ? and constraint_type in ('P','U')"
                    + " and index_name is not null";
            String sql = "select i.table_owner, i.index_name, i.uniqueness, i.index_type,"
                    + " i.partitioned, i.compression, ic.column_name, ic.descend"
                    + " from all_indexes i join all_ind_columns ic"
                    + " on ic.index_owner = i.owner and ic.index_name = i.index_name"
                    + " where i.table_owner = " + ownerExpr
                    + " and i.table_name = ? and i.generated = 'N'"
                    + " order by i.index_name, ic.column_position";
            String t = table.toUpperCase();
            Set<String> cons = new HashSet<String>();
            PreparedStatement cps = conn.prepareStatement(consSql);
            try {
                int n = 1;
                if (tableOwner != null) {
                    cps.setString(n++, tableOwner);
                }
                cps.setString(n, t);
                ResultSet crs = cps.executeQuery();
                while (crs.next()) {
                    String name = crs.getString(1);
                    if (name != null) {
                        cons.add(name);
                    }
                }
                crs.close();
            } finally {
                cps.close();
            }
            Map<String, IdxMeta> map = new LinkedHashMap<String, IdxMeta>();
            String idxOwner = "";
            PreparedStatement ps = conn.prepareStatement(sql);
            try {
                int n = 1;
                if (tableOwner != null) {
                    ps.setString(n++, tableOwner);
                }
                ps.setString(n, t);
                ResultSet rs = ps.executeQuery();
                while (rs.next()) {
                    if (idxOwner.length() == 0) {
                        idxOwner = rs.getString(1);
                    }
                    String name = rs.getString(2);
                    // 约束索引已在主 DDL 的 PRIMARY KEY ... USING INDEX 里建过，跳过
                    if (cons.contains(name)) {
                        continue;
                    }
                    IdxMeta m = map.get(name);
                    if (m == null) {
                        m = new IdxMeta(name, "UNIQUE".equals(rs.getString(3)));
                        map.put(name, m);
                    }
                    String type = rs.getString(4);
                    String part = rs.getString(5);
                    String comp = rs.getString(6);
                    String col = rs.getString(7);
                    String desc = rs.getString(8);
                    boolean plain = "NORMAL".equals(type) && !"YES".equals(part)
                            && !"ENABLED".equalsIgnoreCase(comp) && !"DESC".equals(desc)
                            && col != null && col.length() > 0 && !col.startsWith("SYS_NC");
                    if (!plain) {
                        m.buildable = false;
                    }
                    if (col != null) {
                        m.cols.add(col);
                    }
                }
                rs.close();
            } finally {
                ps.close();
            }
            StringBuilder out = new StringBuilder();
            // 先按字典查到的 table_owner 建限定名；查不到行时退回表页记的 schema
            String schema = idxOwner.length() > 0 ? idxOwner : (tableOwner == null ? "" : tableOwner);
            for (IdxMeta m : map.values()) {
                if (!m.buildable || m.cols.isEmpty()) {
                    try {
                        out.append(getDdl("INDEX", m.name, tableOwner).trim()).append('\n');
                    } catch (SQLException ignore) {
                        // 单条索引取不到就不出这一段
                    }
                    continue;
                }
                out.append("CREATE ").append(m.unique ? "UNIQUE " : "").append("INDEX \"")
                        .append(schema).append("\".\"").append(m.name).append("\" ON \"")
                        .append(schema).append("\".\"").append(t).append("\" (");
                for (int i = 0; i < m.cols.size(); i++) {
                    if (i > 0) {
                        out.append(", ");
                    }
                    out.append('"').append(m.cols.get(i)).append('"');
                }
                out.append(") ;\n");
            }
            return out.toString();
        }

        /**
         * 非表对象：包 / 包体 / 过程 / 函数 / 序列 / 同义词 / 触发器 / 类型。
         *
         * 过滤在 **owner = 当前默认 schema** 上（不是登录账号）：切了 schema 之后对象树跟着换，
         * 与「不带前缀能解析到的对象」一致。用 `all_objects` 而不是 `user_objects`——
         * `user_objects` 永远只含登录账号自己的对象，切过去就是空的。
         * `generated = 'N'` 排掉系统生成的（回收站对象、LOB 索引之类）。
         */
        private String objects() throws SQLException {
            requireConn();
            PreparedStatement ps = conn.prepareStatement(
                    "select object_name, object_type, status, to_char(created, 'YYYY-MM-DD')"
                    + " from all_objects where owner = sys_context('userenv','current_schema')"
                    + " and object_type in (" + OBJECT_TYPES_IN + ")"
                    + " and generated = 'N' order by object_type, object_name");
            try {
                ResultSet rs = ps.executeQuery();
                StringBuilder sb = new StringBuilder("[");
                int n = 0;
                while (rs.next()) {
                    if (n++ > 0) {
                        sb.append(',');
                    }
                    String created = rs.getString(4);
                    sb.append("{\"name\":\"").append(esc(rs.getString(1)))
                            .append("\",\"type\":\"").append(esc(rs.getString(2)))
                            .append("\",\"status\":\"").append(esc(rs.getString(3)))
                            .append("\",\"created\":")
                            .append(created == null ? "null" : "\"" + esc(created) + "\"")
                            .append("}");
                }
                rs.close();
                return "{\"objects\":" + sb.append(']') + ",\"count\":" + n + "}";
            } finally {
                ps.close();
            }
        }

        /**
         * 库内源码（`all_source`，按当前默认 schema 过滤）。序列、同义词这类没有源码的对象
         * 返回空 `lines`。
         *
         * `order by type, line`：字典序里 PACKAGE 排在 PACKAGE BODY 之前，正好是
         * 「规范在前、实现在后」的阅读顺序（TYPE / TYPE BODY 同理）。
         */
        private String source(String name) throws SQLException {
            requireConn();
            PreparedStatement ps = conn.prepareStatement(
                    "select type, line, text from all_source"
                    + " where owner = sys_context('userenv','current_schema') and name = ?"
                    + " order by type, line");
            try {
                ps.setString(1, name.toUpperCase());
                ResultSet rs = ps.executeQuery();
                StringBuilder sb = new StringBuilder("[");
                StringBuilder all = new StringBuilder();
                int n = 0;
                while (rs.next()) {
                    if (n++ > 0) {
                        sb.append(',');
                    }
                    String text = rs.getString(3);
                    if (text == null) {
                        text = "";
                    }
                    all.append(text);
                    sb.append("{\"type\":\"").append(esc(rs.getString(1)))
                            .append("\",\"line\":").append(rs.getInt(2))
                            .append(",\"text\":\"").append(esc(text)).append("\"}");
                }
                rs.close();
                return "{\"name\":\"" + esc(name.toUpperCase()) + "\",\"lines\":"
                        + sb.append(']') + ",\"text\":\"" + esc(all.toString())
                        + "\",\"count\":" + n + "}";
            } finally {
                ps.close();
            }
        }

        private String metadata(String q, String name) throws SQLException {
            PreparedStatement ps = conn.prepareStatement(q);
            try {
                ps.setString(1, name);
                ResultSet rs = ps.executeQuery();
                String s = rs.next() ? clobText(rs.getClob(1), CLOB_MAX) : "";
                rs.close();
                return s == null ? "" : s;
            } finally {
                ps.close();
            }
        }

        /** 同上，显式带 schema（`get_ddl(kind, ?name, ?schema)` 三参重载）。 */
        private String metadata2(String q, String name, String owner) throws SQLException {
            PreparedStatement ps = conn.prepareStatement(q);
            try {
                ps.setString(1, name);
                ps.setString(2, owner);
                ResultSet rs = ps.executeQuery();
                String s = rs.next() ? clobText(rs.getClob(1), CLOB_MAX) : "";
                rs.close();
                return s == null ? "" : s;
            } finally {
                ps.close();
            }
        }

        /**
         * 执行计划：EXPLAIN PLAN 只解析不执行。PLAN_TABLE 在 11g 是会话级临时表，
         * 用完删掉自己那几行，不影响当前事务里的其它改动。
         */
        private String explain(String raw) throws SQLException {
            requireConn();
            String mark = "NCF" + System.nanoTime() % 100000000L;
            Statement st = conn.createStatement();
            try {
                st.execute("explain plan set statement_id = '" + mark + "' for " + normalize(raw));
            } finally {
                st.close();
            }
            String q = "select level - 1, operation || nvl2(options, ' ' || options, ''), object_name,"
                    + " access_predicates, filter_predicates, cost, cardinality from plan_table"
                    + " start with id = 0 and statement_id = ?"
                    + " connect by prior id = parent_id and statement_id = ? order siblings by position";
            PreparedStatement ps = conn.prepareStatement(q);
            StringBuilder sb = new StringBuilder("[");
            int n = 0;
            try {
                ps.setString(1, mark);
                ps.setString(2, mark);
                ResultSet rs = ps.executeQuery();
                while (rs.next()) {
                    if (n++ > 0) {
                        sb.append(',');
                    }
                    long cost = rs.getLong(6);
                    boolean costNull = rs.wasNull();
                    long card = rs.getLong(7);
                    boolean cardNull = rs.wasNull();
                    sb.append("{\"depth\":").append(rs.getInt(1))
                            .append(",\"operation\":\"").append(esc(rs.getString(2)))
                            .append("\",\"object\":\"").append(esc(rs.getString(3)))
                            .append("\",\"access\":\"").append(esc(rs.getString(4)))
                            .append("\",\"filter\":\"").append(esc(rs.getString(5)))
                            .append("\",\"cost\":").append(costNull ? "null" : String.valueOf(cost))
                            .append(",\"rows\":").append(cardNull ? "null" : String.valueOf(card))
                            .append('}');
                }
                rs.close();
            } finally {
                ps.close();
            }
            PreparedStatement del = conn.prepareStatement("delete from plan_table where statement_id = ?");
            try {
                del.setString(1, mark);
                del.executeUpdate();
            } finally {
                del.close();
            }
            return "{\"plan\":" + sb.append(']') + "}";
        }

        /** 批量导出表结构（工作台缓存到本地，出包前核对字段与补全用）。 */
        private String schema(int offset, int limit) throws SQLException {
            requireConn();
            DatabaseMetaData md = conn.getMetaData();
            StringBuilder sb = new StringBuilder("[");
            int n = 0;
            int skipped = 0;
            ResultSet rs = md.getColumns(null, md.getUserName(), "%", "%");
            try {
                while (rs.next() && n < limit) {
                    if (skipped < offset) {
                        skipped++;
                        continue;
                    }
                    if (n > 0) {
                        sb.append(',');
                    }
                    sb.append("{\"table\":\"").append(esc(rs.getString("TABLE_NAME")))
                            .append("\",\"column\":\"").append(esc(rs.getString("COLUMN_NAME")))
                            .append("\",\"type\":\"").append(esc(rs.getString("TYPE_NAME")))
                            .append("\",\"size\":").append(rs.getInt("COLUMN_SIZE"))
                            .append(",\"nullable\":").append(rs.getInt("NULLABLE") != DatabaseMetaData.columnNoNulls)
                            .append('}');
                    n++;
                }
            } finally {
                rs.close();
            }
            sb.append(']');
            return "{\"rows\":" + sb + ",\"count\":" + n + ",\"nextOffset\":" + (offset + n) + "}";
        }

        private void requireConn() throws SQLException {
            if (conn == null || conn.isClosed()) {
                closeAllCursors();
                throw new SQLException("还没连数据库");
            }
        }

        private boolean connectionLost(SQLException error) {
            String state = error.getSQLState();
            if (state != null && state.startsWith("08")) return true;
            try { return conn == null || conn.isClosed(); } catch (SQLException ignore) { return true; }
        }

        /**
         * 断开：未提交的改动一律回滚。界面在有未提交事务时会先问用户（提交 / 回滚 / 取消），
         * 走到这里时用户已经选过了；进程被直接杀掉时 Oracle 也会回滚。
         */
        private void closeQuietly() {
            closeAllCursors();
            if (conn != null) {
                try {
                    if (!conn.getAutoCommit()) {
                        conn.rollback();
                    }
                } catch (Exception ignore) {
                    // 已断
                }
                try {
                    conn.close();
                } catch (Exception ignore) {
                    // 已断
                }
                conn = null;
            }
            resetTx();
        }
    }

    /** 一条待执行的命令。`cmd` 为 null 表示「退出循环」。 */
    private static final class Job {
        final String id;
        final String cmd;
        final List<String> args;

        Job(String id, String cmd, List<String> args) {
            this.id = id;
            this.cmd = cmd;
            this.args = args;
        }
    }

    // ───────────────────── prop.xml（与连接无关，静态） ─────────────────────

    /** 列出 prop.xml 里的数据源（不含口令）。 */
    private static String propList(String home) throws Exception {
        File prop = new File(home, "ierp/bin/prop.xml");
        if (!prop.isFile()) {
            throw new IllegalStateException("找不到 " + prop.getPath());
        }
        StringBuilder sb = new StringBuilder("[");
        int n = 0;
        for (String name : dataSourceNames(prop)) {
            Hashtable<?, ?> h = readDataSource(home, name);
            if (n++ > 0) {
                sb.append(',');
            }
            sb.append("{\"name\":\"").append(esc(name))
                    .append("\",\"url\":\"").append(esc(str(h.get("databaseUrl"))))
                    .append("\",\"user\":\"").append(esc(str(h.get("user"))))
                    .append("\",\"type\":\"").append(esc(str(h.get("databaseType"))))
                    .append("\",\"isBase\":").append("true".equalsIgnoreCase(str(h.get("isBase"))))
                    .append(",\"hasPassword\":").append(str(h.get("password")) != null)
                    .append('}');
        }
        sb.append(']');
        return "{\"source\":\"" + esc(prop.getPath()) + "\",\"sources\":" + sb + "}";
    }

    /**
     * 取某个数据源的连接三要素（**含明文口令**）。
     *
     * <p>给纯 Rust 驱动用：那边没有 classpath，解不了 prop.xml 的口令。做法是这里解一次，
     * Rust 侧立刻 DPAPI 加密存起来，之后这个连接就等同普通手动连接，不必每次再叫 JVM。
     * 口令只在 stdin/stdout 这条管道上走一次，不落日志、不回前端。
     */
    private static String propCred(String home, String dsName) throws Exception {
        Hashtable<?, ?> ds = readDataSource(home, dsName);
        String url = str(ds.get("databaseUrl"));
        if (url == null || url.isEmpty()) {
            throw new SQLException("prop.xml 里没有数据源 " + dsName);
        }
        return "{\"url\":\"" + esc(url)
                + "\",\"user\":\"" + esc(str(ds.get("user")))
                + "\",\"password\":\"" + esc(str(ds.get("password"))) + "\"}";
    }

    /**
     * 构造参数是 NC home 目录（不是 prop.xml 路径），构造器包级私有要 setAccessible。
     * 必须走 parseDataSource()：单独调 decode() 拿到的口令连不上（nc-db 工具踩过）。
     */
    private static Hashtable<?, ?> readDataSource(String home, String dsName) throws Exception {
        Class<?> c;
        try {
            c = Class.forName("nc.bs.framework.datatool.PropXMLReader");
        } catch (ClassNotFoundException e) {
            throw new IllegalStateException("解不了 prop.xml 口令：NC home 下缺 external/lib/basic.jar 或 lib/fwcheck.jar");
        }
        Constructor<?> ct = c.getDeclaredConstructor(String.class);
        ct.setAccessible(true);
        Object reader = ct.newInstance(home);
        Hashtable<?, ?>[] hs = (Hashtable<?, ?>[]) c.getMethod("parseDataSource", String.class).invoke(reader, dsName);
        if (hs == null || hs.length == 0) {
            return new Hashtable<Object, Object>();
        }
        return hs[0];
    }

    /** 数据源名都是 ASCII：按 ISO-8859-1 读，避开 gb2312 解码问题。 */
    private static List<String> dataSourceNames(File prop) throws Exception {
        byte[] buf = java.nio.file.Files.readAllBytes(prop.toPath());
        String xml = new String(buf, "ISO-8859-1");
        List<String> names = new ArrayList<String>();
        Matcher m = Pattern.compile("<dataSourceName>\\s*([^<\\s]+)\\s*</dataSourceName>").matcher(xml);
        while (m.find()) {
            if (!names.contains(m.group(1))) {
                names.add(m.group(1));
            }
        }
        return names;
    }

    // ───────────────────── 取值与 JSON（无连接状态，静态） ─────────────────────

    /**
     * 一个 Session 一个 worker 线程，而 {@link #value} 是 static —— 多个会话会并发调它。
     * {@code SimpleDateFormat} 内部共享 {@code Calendar}，并发 format 会产出年月日错位的
     * 字符串，或者直接抛 {@code ArrayIndexOutOfBoundsException} 让整页查询失败。
     * 所以每线程一份。
     *
     * 用 ThreadLocal 而不是 java.time：桥要能在 NC 自带的 Java 7 上跑。
     */
    private static final ThreadLocal<SimpleDateFormat> DATE_FMT =
            new ThreadLocal<SimpleDateFormat>() {
                @Override
                protected SimpleDateFormat initialValue() {
                    return new SimpleDateFormat("yyyy-MM-dd HH:mm:ss");
                }
            };

    private static String value(ResultSet rs, int i, boolean fullLob) throws SQLException {
        int type = rs.getMetaData().getColumnType(i);
        // -101 / -102 = TIMESTAMP WITH TIME ZONE / WITH LOCAL TIME ZONE。
        // `getTimestamp` 会静默换算成 JVM 默认时区并丢掉偏移量：库里 `09:00 +00:00`
        // 在 +08:00 的客户机上显示成 `17:00`，用户复制这段文本回写就是错的数据。
        // 这两种一律取驱动的原文（自带 +08:00），与 Rust 引擎取字符串的口径一致。
        if (type == -101 || type == -102) {
            String s = rs.getString(i);
            return s == null ? "null" : "\"" + esc(s) + "\"";
        }
        if (type == Types.DATE || type == Types.TIMESTAMP) {
            Timestamp ts = rs.getTimestamp(i);
            if (ts == null) {
                return "null";
            }
            String s = DATE_FMT.get().format(ts);
            if (type != Types.DATE && ts.getNanos() != 0) {
                s += "." + String.format("%09d", ts.getNanos()).replaceAll("0+$", "");
            }
            return "\"" + s + "\"";
        }
        Object o = rs.getObject(i);
        boolean wasNull = o == null || rs.wasNull();
        if (wasNull) {
            // 有驱动对 LOB / 长文本列 `getObject` 给 null：再用 LOB 通道确认一次。
            // 少了这一步，库里有值也会显示成 NULL，而详情面板同样看不到（值真的是 null）。
            //
            // 🔴 这里**不能**直接拿 `rs.getString(i)` 当值用：对 CLOB/LONG 它返回整段
            // 文本，既不受 CLOB_PREVIEW / CLOB_MAX 约束，也不挂截断文案。网格里一行就
            // 可能带进几 MB，把前端 16MB 结果预算一次吃光，用户还以为看到的是完整值。
            if (isLongText(type)) {
                Clob c = null;
                try {
                    c = rs.getClob(i);
                } catch (SQLException ignore) {
                    // 驱动不支持 getClob：退回字符串，但同样按上限裁剪
                }
                if (c != null) {
                    return "\"" + esc(clobText(c, fullLob ? CLOB_MAX : CLOB_PREVIEW)) + "\"";
                }
                String t = rs.getString(i);
                return t == null
                        ? "null"
                        : "\"" + esc(cap(t, fullLob ? CLOB_MAX : CLOB_PREVIEW)) + "\"";
            }
            String s = rs.getString(i);
            return s == null ? "null" : "\"" + esc(s) + "\"";
        }
        if (o instanceof BigDecimal) {
            // 金额字段转 double 会掉精度：一律给字符串
            return "\"" + ((BigDecimal) o).toPlainString() + "\"";
        }
        if (o instanceof Number) {
            // NaN / Infinity 会拼出 `NaN`、`Infinity` 这种非法 JSON 字面量，读取端
            // 按「非协议输出」整行丢弃，命令就干等到超时（与 columnsZh 那次同型）。
            boolean notFinite = (o instanceof Double && (((Double) o).isNaN() || ((Double) o).isInfinite()))
                    || (o instanceof Float && (((Float) o).isNaN() || ((Float) o).isInfinite()));
            if (notFinite) {
                return "\"" + String.valueOf(o) + "\"";
            }
            return String.valueOf(o);
        }
        if (o instanceof Clob) {
            // 网格只带 8K 预览：整段 1MB 会让 500 行 × 2 个 CLOB 撑爆前端的 16MB 结果预算。
            // 导出 / 搬运（execFull）改走 CLOB_MAX，超过仍由 clobText 挂「只取前 1M」标记，
            // 与 Rust 的 full_lob_text / is_lob_preview 同一套措辞。
            return "\"" + esc(clobText((Clob) o, fullLob ? CLOB_MAX : CLOB_PREVIEW)) + "\"";
        }
        if (o instanceof byte[]) {
            byte[] b = (byte[]) o;
            if (type == Types.VARBINARY || type == Types.BINARY || type == Types.LONGVARBINARY) {
                // 网格里 64 字节够认 GUID 主键；导出 / 搬运走全量通道时按 CLOB_MAX/2 给足，
                // 否则一条 2.78 MB 的 LONG RAW 导出去只剩 64 字节（Rust 侧同口径）。
                return "\"" + hex(b, fullLob ? CLOB_MAX / 2 : 64) + "\"";
            }
            return "\"<BLOB " + b.length + "B>\"";
        }
        if (o instanceof java.sql.Blob) {
            return "\"<BLOB " + ((java.sql.Blob) o).length() + "B>\"";
        }
        return "\"" + esc(String.valueOf(o)) + "\"";
    }

    /**
     * 这列是不是「读出来可能很长、必须过截断」的类型。
     *
     * 与 {@link #value} 里 `o instanceof Clob` 的分支配套：那条路正常走，只有驱动
     * `getObject` 给 null 的兜底路才需要先按类型判断（否则拿到的是一整段文本）。
     */
    private static boolean isLongText(int type) {
        return type == Types.CLOB
                || type == Types.NCLOB
                || type == Types.LONGVARCHAR
                || type == Types.LONGNVARCHAR;
    }

    /**
     * 按字符上限裁剪，并挂与 {@link #clobText} 同一套截断文案。
     *
     * 只给「拿不到 Clob、只能取字符串」的兜底路径用；正常路径一律走 {@link #clobText}。
     * 文案必须和 Rust 的 `preview_text` / 前端 `isLobPreview` 一字不差，否则网格上
     * 那个「加载完整值」按钮会认不出来。
     */
    private static String cap(String s, int max) {
        if (s == null || s.length() <= max) {
            return s;
        }
        int n = max;
        // 别切半个代理对：截断位置落在高位代理上就往前退一格
        if (n > 0 && Character.isHighSurrogate(s.charAt(n - 1))) {
            n--;
        }
        String body = s.substring(0, n);
        int len = s.length();
        return max < CLOB_MAX
                ? body + " …（共 " + len + " 个字符，只显示前 " + max + "，点「加载完整值」查看）"
                : body + " …（共 " + len + " 个字符，只取前 1M）";
    }

    private static String clobText(Clob c, int max) throws SQLException {
        return clobText(c, max, true);
    }

    /**
     * @param withTail 截断时是否追加中文尾注。网格预览必须带（`is_lob_preview` 靠它认值），
     *                 详情页「加载完整值」不能带——那里由回包的 `truncated` 表达，正文里
     *                 混进一句中文会把解码 / JSON 解析全弄坏（Rust 侧的 `clob_full_at` 同样不带）。
     */
    private static String clobText(Clob c, int max, boolean withTail) throws SQLException {
        if (c == null) {
            return null;
        }
        long len = c.length();
        Reader r = null;
        try {
            r = c.getCharacterStream();
            // 详情预算按 Unicode 码点，与 Rust chars() 一致；最多需要两倍 UTF-16 单元。
            int limit = withTail ? max : max * 2;
            StringBuilder sb = new StringBuilder((int) Math.min(len, limit));
            char[] buf = new char[8192];
            int k;
            while (sb.length() < limit && (k = r.read(buf, 0, Math.min(buf.length, limit - sb.length()))) > 0) {
                sb.append(buf, 0, k);
            }
            if (!withTail) {
                return cutBody(sb.toString(), max);
            }
            if (len > max) {
                sb.setLength(max);
                if (max < CLOB_MAX) {
                    // 文案与 Rust 的 `preview_text` / 前端 `isLobPreview` 对齐。
                    sb.append(" …（共 ").append(len).append(" 个字符，只显示前 ").append(max)
                      .append("，点「加载完整值」查看）");
                } else {
                    sb.append(" …（共 ").append(len).append(" 个字符，只取前 1M）");
                }
            }
            return sb.toString();
        } catch (java.io.IOException e) {
            throw new SQLException("读 CLOB 失败：" + e.getMessage());
        } finally {
            // 中途断网 / ORA-22920 / 追加时 OOM 都会跳过 close()，Reader 持有 LOB 定位符，
            // 反复触发会累积到 ORA-01000（maximum open cursors），整条连接就废了。
            if (r != null) {
                try {
                    r.close();
                } catch (java.io.IOException ignore) {
                    // 关闭失败没有补救手段，不覆盖上面真正的错误
                }
            }
        }
    }

    /** 按 Unicode 码点裁到 `max`，与 Rust chars() 同口径，不切开 emoji、不挂尾注。 */
    private static String cutBody(String s, int max) {
        if (s == null) {
            return "";
        }
        int count = s.codePointCount(0, s.length());
        return count <= max ? s : s.substring(0, s.offsetByCodePoints(0, Math.max(0, max)));
    }

    private static String hex(byte[] b, int max) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < b.length && i < max; i++) {
            sb.append(String.format("%02X", b[i]));
        }
        if (b.length > max) {
            sb.append("…");
        }
        return sb.toString();
    }

    private static String typeName(ResultSetMetaData md, int i) throws SQLException {
        String t = md.getColumnTypeName(i);
        int size = md.getPrecision(i);
        if (size > 0 && ("VARCHAR2".equals(t) || "CHAR".equals(t) || "NVARCHAR2".equals(t) || "NCHAR".equals(t))) {
            return t + "(" + size + ")";
        }
        if ("NUMBER".equals(t) && size > 0) {
            int scale = md.getScale(i);
            return scale > 0 ? t + "(" + size + "," + scale + ")" : t + "(" + size + ")";
        }
        return t;
    }

    static String fullType(String type, int len, int prec, boolean precNull, int scale) {
        if (type == null) {
            return "";
        }
        if (type.endsWith("CHAR") || type.endsWith("CHAR2") || "RAW".equals(type)) {
            return len > 0 ? type + "(" + len + ")" : type;
        }
        if ("NUMBER".equals(type) && !precNull) {
            return scale > 0 ? type + "(" + prec + "," + scale + ")" : type + "(" + prec + ")";
        }
        return type;
    }

    /** 去掉首尾空白；非 PL/SQL 去掉末尾分号（Oracle JDBC 遇到会报 ORA-00911）。 */
    static String normalize(String raw) {
        String s = raw.trim();
        if (s.endsWith("/")) {
            s = s.substring(0, s.length() - 1).trim();
        }
        if (!PLSQL.matcher(leadingKeywords(s)).find()) {
            while (s.endsWith(";")) {
                s = s.substring(0, s.length() - 1).trim();
            }
        }
        return s;
    }

    /** 去掉开头注释后的小写文本（只用于判断语句类别）。 */
    static String leadingKeywords(String sql) {
        String s = stripLiterals(sql).trim().toLowerCase();
        return s.length() > 200 ? s.substring(0, 200) : s;
    }

    /** Oracle 标识符里可以出现的字符（与 `db_engine.rs::word_boundary` 同一套判据）。 */
    private static boolean identChar(char c) {
        return Character.isLetterOrDigit(c) || c == '_' || c == '$' || c == '#';
    }

    /**
     * `at` 处是不是 Oracle 的 q-quote（`q'[...]'` / `Q'{...}'` / `q'!...!'` / `nq'[...]'`）
     * 起点；是就返回**闭合之后**的下标，不是返回 `at`（调用方据此走普通字符串分支）。
     *
     * 🔴 三条守卫缺一不可，`toQuestionMarks` 与 `stripLiterals` **必须共用这一份**：
     * 1. **前一字符不能是标识符字符**。`freq'abc'` 里的 `q` 是列名 `freq` 的尾巴，
     *    不是 q-quote 前缀。少了这条，定界符取成 `a`、找不到 `a'` 就一路吃到结尾，
     *    后面的 `:1` 不再转 `?` ⇒ 真库 `ORA-01008 并非所有变量都已绑定`。
     * 2. **例外：前缀 `n`/`N` 要放行**。`nq'[it's :99]'` 是合法的 NCHAR q-quote，
     *    整体从 `n` 起算。不放行就会把串内的 `:99` 转成 `?`、串外的 `:1` 反而不转
     *    （2026-11-16 探针实测，比不加守卫更糟）。
     * 3. **找不到闭合符就不认**（返回 `at`），交给普通字符串分支按 `''` 规则收尾。
     *    以前 `end = n` 会**吞掉整条 SQL 的剩余部分**。未闭合本来就是非法字面量，
     *    让 Oracle 报 `ORA-01756` 才是对的，不该由我们改写成语义不同的另一条语句。
     */
    static int qQuoteEnd(String sql, int at) {
        int n = sql.length();
        if (at + 2 >= n) return at;
        char c = sql.charAt(at);
        if (c != 'q' && c != 'Q') return at;
        if (sql.charAt(at + 1) != '\'') return at;
        if (at > 0 && identChar(sql.charAt(at - 1))) {
            // NCHAR 前缀：`nq'…'` 从 n 起算，再往前一个字符仍不能是标识符字符。
            char prev = sql.charAt(at - 1);
            boolean nchar = (prev == 'n' || prev == 'N')
                    && (at < 2 || !identChar(sql.charAt(at - 2)));
            if (!nchar) return at;
        }
        char open = sql.charAt(at + 2);
        // 括号类定界符配对闭合，其余字符自配对；空白不能当定界符（Oracle 也不允许）。
        if (Character.isWhitespace(open)) return at;
        char close = open == '[' ? ']' : open == '{' ? '}' : open == '(' ? ')' : open == '<' ? '>' : open;
        int end = sql.indexOf(String.valueOf(close) + "'", at + 3);
        return end < 0 ? at : end + 2;
    }

    /** 去掉字符串常量与注释，避免注释或字面量里的关键字被误判。 */
    static String stripLiterals(String sql) {
        StringBuilder b = new StringBuilder(sql.length());
        int i = 0;
        int n = sql.length();
        while (i < n) {
            char c = sql.charAt(i);
            // 🔴 q-quote 必须在这里也认：它内部的单引号**不是**字符串结束符。
            // 漏了这条，`q'[it's open :7 for select 1]'` 会被切成 `q''s open :7 for …]''`，
            // 于是 cursorOutBinds 认出 [7] ⇒ 普通 SELECT 被当游标调用去 registerOutParameter；
            // 同理 `q'[it's for update]'` 会被 FOR_UPDATE 命中，把只读查询记成持锁事务。
            int quoted = qQuoteEnd(sql, i);
            if (quoted > i) {
                b.append("''");
                i = quoted;
                continue;
            }
            if (c == '\'') {
                i++;
                while (i < n) {
                    char d = sql.charAt(i);
                    if (d == '\'') {
                        if (i + 1 < n && sql.charAt(i + 1) == '\'') {
                            i += 2;
                            continue;
                        }
                        i++;
                        break;
                    }
                    i++;
                }
                b.append("''");
                continue;
            }
            if (c == '-' && i + 1 < n && sql.charAt(i + 1) == '-') {
                while (i < n && sql.charAt(i) != '\n') {
                    i++;
                }
                b.append(' ');
                continue;
            }
            if (c == '/' && i + 1 < n && sql.charAt(i + 1) == '*') {
                i += 2;
                while (i + 1 < n && !(sql.charAt(i) == '*' && sql.charAt(i + 1) == '/')) {
                    i++;
                }
                i = Math.min(i + 2, n);
                b.append(' ');
                continue;
            }
            b.append(c);
            i++;
        }
        return b.toString();
    }

    private static boolean flag(List<String> a, int i) {
        return a.size() > i && "true".equalsIgnoreCase(a.get(i));
    }

    private static int intArg(List<String> a, int i, int def) {
        try {
            return a.size() > i ? Integer.parseInt(a.get(i).trim()) : def;
        } catch (NumberFormatException e) {
            return def;
        }
    }

    private static String str(Object o) {
        return o == null ? null : String.valueOf(o);
    }

    private static int safeInt(int v) {
        return v < 0 ? 0 : v;
    }

    private static String sqlMessage(SQLException e) {
        String m = e.getMessage();
        if (m == null) {
            m = e.getClass().getSimpleName();
        }
        return "ORA " + e.getErrorCode() + "：" + m.trim();
    }

    /** null → 空串。JSON 里统一写 ""，前端不用区分 null 与空。 */
    private static String nz(String s) {
        return s == null ? "" : s;
    }

    /** 截断到 n 个字符：SQL 文本只用来认「是哪条」，完整语句用户点开再复制。 */
    private static String cut(String s, int n) {
        if (s == null) {
            return "";
        }
        return s.length() <= n ? s : s.substring(0, n);
    }

    private static String esc(String s) {
        if (s == null) {
            return "";
        }
        StringBuilder b = new StringBuilder(s.length() + 8);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"':
                    b.append("\\\"");
                    break;
                case '\\':
                    b.append("\\\\");
                    break;
                case '\n':
                    b.append("\\n");
                    break;
                case '\r':
                    b.append("\\r");
                    break;
                case '\t':
                    b.append("\\t");
                    break;
                default:
                    if (c < 0x20) {
                        b.append(String.format("\\u%04x", (int) c));
                    } else {
                        b.append(c);
                    }
            }
        }
        return b.toString();
    }

    private static void ok(String id, String dataJson) {
        out.println("{\"id\":\"" + esc(id) + "\",\"ok\":true,\"data\":" + dataJson + "}");
        out.flush();
    }

    private static void err(String id, String code, String msg) {
        out.println("{\"id\":\"" + esc(id) + "\",\"ok\":false,\"code\":\"" + esc(code)
                + "\",\"error\":\"" + esc(msg) + "\"}");
        out.flush();
    }

    /** 与 Rust 侧 `escape` 互逆：`\\` `\t` `\n` `\r`。 */
    private static String unescape(String s) {
        if (s.indexOf('\\') < 0) {
            return s;
        }
        StringBuilder b = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c != '\\' || i + 1 >= s.length()) {
                b.append(c);
                continue;
            }
            i++;
            char d = s.charAt(i);
            switch (d) {
                case 't':
                    b.append('\t');
                    break;
                case 'n':
                    b.append('\n');
                    break;
                case 'r':
                    b.append('\r');
                    break;
                case '\\':
                    b.append('\\');
                    break;
                default:
                    b.append(d);
            }
        }
        return b.toString();
    }
}
