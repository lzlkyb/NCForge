import java.io.BufferedReader;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.List;

/** Single reviewed UAP Studio publish plan per isolated process. No general SQL command is exposed. */
public final class NcMdpBridge {
    private static final int MAX_BMF_BYTES = 8 * 1024 * 1024;
    private final Path config;
    private Plan plan;

    private NcMdpBridge(Path config) {
        this.config = config;
    }

    public static void main(String[] args) throws Exception {
        PrintStream output = new PrintStream(new FileOutputStream(FileDescriptor.out), true, "UTF-8");
        System.setOut(new PrintStream(new FileOutputStream(FileDescriptor.err), true, "UTF-8"));
        Path config = args.length == 2 && args[0].equals("--config") ? Paths.get(args[1]) : null;
        NcMdpBridge bridge = new NcMdpBridge(config);
        try (BufferedReader input = new BufferedReader(new InputStreamReader(System.in, "UTF-8"))) {
            String line;
            while ((line = input.readLine()) != null) {
                String[] request = line.split("\\t", -1);
                if (request.length < 2 || !request[0].matches("[0-9]+")) continue;
                for (int i = 1; i < request.length; i++) request[i] = NcDbBridge.unescape(request[i]);
                String prefix = "{\"id\":" + quote(request[0]);
                try {
                    String result = bridge.dispatch(request);
                    output.println(prefix + ",\"ok\":true,\"data\":" + result + "}");
                } catch (Exception | LinkageError error) {
                    output.println(prefix + ",\"ok\":false,\"code\":\"mdp\",\"error\":" + quote(detail(error)) + "}");
                }
                if (request[1].equals("quit")) break;
            }
        }
    }

    private String dispatch(String[] request) throws Exception {
        switch (request[1]) {
        case "quit": return "{}";
        case "probe":
        case "prepare":
            return inspectStudio(request);
        case "apply":
            Plan reviewed = plan;
            plan = null;
            if (reviewed == null || !reviewed.key.id.equals(request[2]) || reviewed.capture.writes.isEmpty()) {
                throw new IllegalStateException("找不到可执行的官方发布预演");
            }
            return apply(reviewed, request);
        case "readback":
            NcMdpOracle.Registration key = new NcMdpOracle.Registration(
                    request[2], request[3], request[4], Integer.parseInt(request[5]));
            return readback(key, request, 6);
        default: throw new IllegalArgumentException("未知 MDP 命令");
        }
    }

    private String inspectStudio(String[] request) throws Exception {
        Path scratch = config == null ? Files.createTempDirectory("ncforge-mdp-")
                : Files.createTempDirectory(config, "ncforge-mdp-");
        try (NcMdpVendor vendor = NcMdpVendor.open(Paths.get(request[2]), scratch)) {
            if (request[1].equals("probe")) return "{\"provider\":" + quote(vendor.provider) + "}";
            plan = null;
            plan = prepare(scratch, request, vendor);
            return plan.json();
        } finally {
            try (DirectoryStream<Path> entries = Files.newDirectoryStream(scratch)) {
                for (Path entry : entries) Files.deleteIfExists(entry);
            }
            Files.deleteIfExists(scratch);
        }
    }

    private Plan prepare(Path scratch, String[] request, NcMdpVendor vendor) throws Exception {
        String filename = request[3];
        if (filename.contains("/") || filename.contains("\\") || !filename.toLowerCase(java.util.Locale.ROOT).endsWith(".bmf")) {
            throw new IllegalArgumentException("预演只接受单个 BMF 文件");
        }
        byte[] bytes = decode(request[4]);
        if (bytes.length > MAX_BMF_BYTES) throw new IllegalArgumentException("BMF 超出单组件预演上限");
        Path staged = Files.write(scratch.resolve("component.bmf"), bytes);
        try (Connection db = NcMdpOracle.connect(request, 7)) {
            try {
                NcMdpOracle.Target target = NcMdpOracle.begin(db, true);
                NcMdpCapture capture = new NcMdpCapture(db);
                NcMdpOracle.Registration key = vendor.capture(staged, request[5], request[6], capture);
                List<String> versions = NcMdpOracle.versions(db, key);
                if (versions.size() > 1) throw new SQLException("同一组件登记存在多条记录，请先核对目标库");
                if (!versions.isEmpty() && Integer.parseInt(versions.get(0)) > Integer.parseInt(key.version)) {
                    throw new SQLException("目标库登记的版本更新，请先核对组件");
                }
                return new Plan(vendor.provider, target, key, versions, capture);
            } finally {
                db.rollback();
            }
        }
    }

    private static String apply(Plan reviewed, String[] request) throws Exception {
        int total = reviewed.capture.writes.size();
        try (Connection db = NcMdpOracle.connect(request, 3)) {
            boolean committing = false;
            try {
                NcMdpOracle.replay(db, reviewed.target, reviewed.key, reviewed.versions, reviewed.capture);
                committing = true;
                db.commit();
            } catch (SQLException failure) {
                try {
                    db.rollback();
                } catch (SQLException rollbackFailure) {
                    committing = true;
                }
                return receipt(committing ? "unknown" : "rolledBack", 0, total, "null", detail(failure));
            }
        }
        try {
            return receipt("published", total, total, readback(reviewed.key, request, 3), null);
        } catch (Exception error) {
            return receipt("published", total, total, "null", detail(error));
        }
    }

    private static String readback(NcMdpOracle.Registration key, String[] request, int login) throws Exception {
        try (Connection db = NcMdpOracle.connect(request, login)) {
            try {
                NcMdpOracle.Target target = NcMdpOracle.begin(db, true);
                List<String> versions = NcMdpOracle.versions(db, key);
                return "{" + identity(target) + ",\"versions\":" + strings(versions)
                        + ",\"verified\":" + key.matches(versions) + "}";
            } finally {
                db.rollback();
            }
        }
    }

    private static byte[] decode(String base64) throws ReflectiveOperationException {
        // NC's Java 7 supplies JAXB. New Java runtimes supply java.util.Base64.
        try {
            Class<?> base64Class = Class.forName("java.util.Base64");
            Object decoder = base64Class.getMethod("getDecoder").invoke(null);
            return (byte[]) decoder.getClass().getMethod("decode", String.class).invoke(decoder, base64);
        } catch (ClassNotFoundException oldJava) {
            return (byte[]) Class.forName("javax.xml.bind.DatatypeConverter")
                    .getMethod("parseBase64Binary", String.class).invoke(null, base64);
        }
    }

    private static final class Plan {
        final String provider;
        final NcMdpOracle.Target target;
        final NcMdpOracle.Registration key;
        final List<String> versions;
        final NcMdpCapture capture;

        Plan(String provider, NcMdpOracle.Target target, NcMdpOracle.Registration key,
                List<String> versions, NcMdpCapture capture) {
            this.provider = provider;
            this.target = target;
            this.key = key;
            this.versions = versions;
            this.capture = capture;
        }

        String json() {
            StringBuilder result = new StringBuilder("{\"provider\":").append(quote(provider))
                    .append(',').append(identity(target)).append(",\"versions\":").append(strings(versions))
                    .append(",\"industry\":").append(quote(key.industry)).append(",\"versionType\":").append(key.versionType)
                    .append(",\"steps\":[");
            boolean first = true;
            for (NcMdpCapture.Sql step : capture.writes) {
                if (!first) result.append(',');
                first = false;
                result.append("{\"sql\":").append(quote(step.text)).append(",\"bindings\":[");
                for (int i = 0; i < step.binds.size(); i++) {
                    if (i != 0) result.append(',');
                    NcMdpCapture.Bind bind = step.binds.get(i);
                    result.append(quote(bind.index + " · " + bind.display()));
                }
                result.append("]}");
            }
            return result.append("]}").toString();
        }
    }

    private static String identity(NcMdpOracle.Target target) {
        return "\"database\":" + quote(target.database)
                + ",\"schema\":" + quote(target.schema) + ",\"user\":" + quote(target.user);
    }

    private static String receipt(String status, int applied, int total, String readback, String message) {
        return "{\"status\":" + quote(status) + ",\"applied\":" + applied + ",\"total\":" + total
                + ",\"readback\":" + readback + ",\"message\":" + quote(message) + "}";
    }

    private static String strings(List<String> values) {
        StringBuilder result = new StringBuilder("[");
        for (String value : values) {
            if (result.length() > 1) result.append(',');
            result.append(quote(value));
        }
        return result.append(']').toString();
    }

    private static String quote(String text) {
        return text == null ? "null" : "\"" + NcDbBridge.esc(text) + "\"";
    }

    private static String detail(Throwable error) {
        String message = error.getMessage();
        if (message == null || message.isEmpty()) return error.getClass().getSimpleName();
        return message.length() <= 1500 ? message : message.substring(0, 1500);
    }
}
