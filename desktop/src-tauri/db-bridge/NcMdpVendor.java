import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;

final class NcMdpVendor implements AutoCloseable {
    private static final String MDP = "com.yonyou.studio.mdp.";
    private static final String SPI = "com.yonyou.uap.studio.connection.";

    private final URLClassLoader loader;
    private final Method installPool;
    private final Class<?> adapter;
    private final Class<?> publisher;
    private final Method publish;
    private final Class<?> context;
    private final Method parse;
    private final Method component;
    private final Class<?> registration;
    final String provider;

    static NcMdpVendor open(Path root, Path scratch) throws Exception {
        Path mdp = root.resolve("MDP/plugins");
        Path publish = plugin(mdp, MDP + "service.publish_");
        Path database = plugin(mdp, MDP + "database_");
        List<URL> urls = new ArrayList<>();
        // The bridge's headless logger resolves before the workbench logger in the vendor bundle.
        urls.add(NcMdpVendor.class.getProtectionDomain().getCodeSource().getLocation());
        add(urls, publish, database, plugin(mdp, MDP + "services_"), plugin(mdp, MDP + "bean_"),
                plugin(root.resolve("Common/Core/plugins"), "com.yonyou.studio.common.connection.spi_"),
                plugin(root.resolve("Common/Depend/plugins"), "com.springsource.org.dom4j_"));
        // OSGi normally unpacks Bundle-ClassPath. Load the two supported bean-mapping libraries here.
        try (JarFile jar = new JarFile(database.toFile())) {
            for (String file : new String[] {"commons-beanutils-core.jar", "commons-logging.jar"}) {
                JarEntry entry = jar.getJarEntry("lib/" + file);
                if (entry == null) throw new IOException("MDP 缺少 " + file);
                Path out = scratch.resolve(file);
                try (InputStream in = jar.getInputStream(entry)) {
                    Files.copy(in, out);
                }
                add(urls, out);
            }
        }
        Path platform = root.resolve("Platform/plugins");
        for (String name : new String[] {"org.eclipse.osgi_", "org.eclipse.core.runtime_", "org.eclipse.core.resources_",
                "org.eclipse.equinox.common_", "org.eclipse.equinox.registry_", "org.eclipse.core.jobs_"}) {
            add(urls, plugin(platform, name));
        }
        // The adapter and the Studio classes have to resolve PoolFacade in the same loader.
        URLClassLoader loader = new URLClassLoader(urls.toArray(new URL[0]),
                ClassLoader.getSystemClassLoader().getParent());
        try {
            return new NcMdpVendor(loader, publish.getFileName().toString());
        } catch (Exception | LinkageError error) {
            loader.close();
            throw error;
        }
    }

    private NcMdpVendor(URLClassLoader loader, String provider) throws ReflectiveOperationException {
        this.loader = loader;
        this.provider = provider;
        Class<?> pool = loader.loadClass(SPI + "PoolFacade");
        installPool = loader.loadClass(SPI + "ConnectionService").getMethod("setPoolFacade", pool);
        adapter = loader.loadClass("NcMdpPoolFacade");
        adapter.getConstructor(Connection.class);
        publisher = loader.loadClass(MDP + "service.publish.BasePublishService");
        publish = publisher.getMethod("publishMetaData", List.class, boolean.class);
        context = loader.loadClass(MDP + "service.publish.MetaDataContext");
        parse = context.getMethod("getParser", String.class);
        component = loader.loadClass(MDP + "database.parser.IMetaDataParser").getMethod("getComponentVO");
        registration = loader.loadClass(MDP + "database.model.interfaces.IComponentVO");
        registration.getMethod("getId");
        registration.getMethod("getVersion");
        registration.getMethod("getIndustry");
        registration.getMethod("getVersionType");
    }

    NcMdpOracle.Registration capture(Path bmf, String id, String version, NcMdpCapture preview) throws Exception {
        // The vendor parser also reads these bytes. Reject external XML declarations before it opens the file.
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
        factory.newDocumentBuilder().parse(bmf.toFile());

        Thread thread = Thread.currentThread();
        ClassLoader previous = thread.getContextClassLoader();
        thread.setContextClassLoader(loader);
        try {
            installPool.invoke(null, adapter.getConstructor(Connection.class).newInstance(preview.connection()));
            Object parser = parse.invoke(context.getMethod("getInstance").invoke(null), bmf.toString());
            Object target = component.invoke(parser);
            if (!id.equals(registration.getMethod("getId").invoke(target))
                    || Integer.parseInt(version) != Integer.parseInt((String) registration.getMethod("getVersion").invoke(target))) {
                throw new IOException("Studio 识别的组件 ID 或版本与 BMF 不一致");
            }
            String industry = (String) registration.getMethod("getIndustry").invoke(target);
            Integer versionType = (Integer) registration.getMethod("getVersionType").invoke(target);
            NcMdpOracle.Registration key = new NcMdpOracle.Registration(id, version, industry, versionType);
            publish.invoke(publisher.getConstructor().newInstance(), Collections.singletonList(bmf.toString()), false);
            preview.ensureComplete();
            return key;
        } catch (InvocationTargetException error) {
            Throwable cause = error.getCause();
            if (cause instanceof Exception) throw (Exception) cause;
            if (cause instanceof Error) throw (Error) cause;
            throw error;
        } finally {
            thread.setContextClassLoader(previous);
        }
    }

    private static Path plugin(Path directory, String prefix) throws IOException {
        Path match = null;
        if (!Files.isDirectory(directory)) throw new IOException("Studio 缺少目录 " + directory);
        try (DirectoryStream<Path> entries = Files.newDirectoryStream(directory, prefix + "*.jar")) {
            for (Path entry : entries) {
                if (!Files.isRegularFile(entry)) continue;
                if (match != null) throw new IOException("Studio 插件有多个版本 " + prefix);
                match = entry;
            }
        }
        if (match == null) throw new IOException("Studio 缺少插件 " + prefix);
        return match;
    }

    private static void add(List<URL> urls, Path... paths) throws IOException {
        for (Path path : paths) urls.add(path.toUri().toURL());
    }

    @Override public void close() throws IOException {
        loader.close();
    }
}
