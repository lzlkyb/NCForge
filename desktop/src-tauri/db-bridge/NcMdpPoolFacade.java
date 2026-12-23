import com.yonyou.uap.studio.connection.PoolFacade;
import java.sql.Connection;

public final class NcMdpPoolFacade extends PoolFacade {
    private final Connection preview;

    public NcMdpPoolFacade(Connection preview) {
        this.preview = preview;
    }

    @Override public String getDefaultDataSourceName() {
        return "ncforge-mdp-preview";
    }

    @Override public Connection getConnection(String name) {
        if (!getDefaultDataSourceName().equals(name)) {
            throw new IllegalArgumentException("Studio 请求了预演范围以外的数据源");
        }
        return preview;
    }
}
