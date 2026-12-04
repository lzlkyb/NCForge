use nc_forge::{content_pack, prewarm_budget, workspace_types};
use std::time::{Duration, Instant};

// Both indexes have process-wide workers/caches. Keep this regression isolated
// from other search fixtures and exercise the real queue rather than the mutex alone.
#[test]
fn actual_pack_and_type_workers_wait_for_background_io_admission() {
    let root = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let types = cache.path().join("type-index");
    std::fs::create_dir(root.path().join("src")).unwrap();
    std::fs::write(
        root.path().join(".classpath"),
        r#"<classpath><classpathentry kind="src" path="src"/></classpath>"#,
    )
    .unwrap();
    let java = root.path().join("src/Before.java");
    std::fs::write(&java, b"public class Before {}").unwrap();

    let slot = prewarm_budget::acquire();
    content_pack::ensure_primary(root.path(), cache.path());
    assert!(workspace_types::shared_opt(root.path(), &types).is_none());
    // Admission has a 750ms startup grace. Give the workers time to reach it:
    // checking only immediately after enqueue would pass even without admission.
    std::thread::sleep(Duration::from_millis(900));
    assert!(content_pack::current_for(root.path()).is_none());
    assert!(workspace_types::shared_opt(root.path(), &types).is_none());
    drop(slot);

    wait_until(|| {
        content_pack::current_for(root.path()).is_some()
            && workspace_types::shared_opt(root.path(), &types)
                .is_some_and(|index| !index.search("Before", 10).is_empty())
    });

    // Cached/SWR verification must obey the same budget, while foreground queries
    // keep returning the old snapshot rather than waiting for the worker's slot.
    let slot = prewarm_budget::acquire();
    std::fs::write(&java, b"public class ChangedAfterWarmup {}").unwrap();
    workspace_types::mark_dirty();
    let until = Instant::now() + Duration::from_millis(900);
    while Instant::now() < until {
        let stale = workspace_types::shared_opt(root.path(), &types).unwrap();
        assert!(!stale.search("Before", 10).is_empty());
        assert!(stale.search("ChangedAfterWarmup", 10).is_empty());
        std::thread::sleep(Duration::from_millis(10));
    }
    drop(slot);
    wait_until(|| {
        workspace_types::shared_opt(root.path(), &types)
            .is_some_and(|index| !index.search("ChangedAfterWarmup", 10).is_empty())
    });
}

fn wait_until(mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !ready() {
        assert!(Instant::now() < deadline, "background index queue stalled");
        std::thread::sleep(Duration::from_millis(10));
    }
}
