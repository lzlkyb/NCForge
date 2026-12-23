use super::*;
use std::fs::{self, FileTimes};
use tempfile::{Builder, TempDir};

const JAVA: &str = "ic/src/private/nc/bs/Demo.java";
const CLASS: &str = "out/ic/nc/bs/Demo.class";
const ZIP_DIR: &str = "replacement/modules/ic/META-INF/hyext/classes/nc/bs";

fn source(root: &Path, path: &str, contents: &[u8]) -> PathBuf {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, contents).unwrap();
    path
}

fn request() -> (TempDir, BuildRequest) {
    let tmp = Builder::new()
        .prefix("ncf-patch-review-")
        .tempdir()
        .unwrap();
    let root = tmp.path();
    let java = source(root, JAVA, b"class Demo { int n = 1; }");
    let req = BuildRequest {
        options: BuildOptions {
            root: root.to_string_lossy().into_owned(),
            out_root: None,
            nc_home: None,
            cache_file: root.join("jar-index.tsv").to_string_lossy().into_owned(),
            force_hyext: vec![],
            force_std: vec![],
        },
        files: vec![java.to_string_lossy().into_owned()],
        out_dir: root.join("packages").to_string_lossy().into_owned(),
        desc: "review".to_owned(),
        note: String::new(),
        sqls: vec![],
        date: Some("20261210".to_owned()),
    };
    (tmp, req)
}

fn review_for(req: &BuildRequest) -> PatchOutputReview {
    PatchOutputReview {
        files: req.files.clone(),
        revision: scan(&req.options, &req.files)
            .unwrap()
            .output_plan
            .unwrap()
            .revision,
    }
}

fn put_old_zip(req: &BuildRequest) -> PathBuf {
    source(Path::new(&req.out_dir), "review_20261210.zip", b"old patch")
}

#[test]
fn review_distinguishes_prediction_and_preserves_archive_layout() {
    let (tmp, mut req) = request();
    let predicted = scan(&req.options, &req.files).unwrap();
    let output = &predicted.output_plan.unwrap().outputs[0];
    assert!(predicted.items[0].blocked);
    assert!(output.predicted);
    assert_eq!(output.target, format!("{ZIP_DIR}/Demo.class"));

    source(tmp.path(), CLASS, b"compiled");
    source(tmp.path(), "out/ic/nc/bs/Demo$Inner.class", b"inner");
    let sql = source(tmp.path(), "ddl/update.sql", b"-- test");
    req.sqls.push(sql.to_string_lossy().into_owned());
    let scan = scan(&req.options, &req.files).unwrap();
    let plan = scan.output_plan.unwrap();
    assert!(!scan.items[0].blocked);
    assert!(!plan.outputs[0].predicted);
    let expected: BTreeSet<_> = plan.outputs[0]
        .entries
        .iter()
        .map(String::as_str)
        .chain(["CHANGES.md", "update.sql"])
        .collect();

    let result = build_reviewed(
        &req,
        &PatchOutputReview {
            files: req.files.clone(),
            revision: plan.revision.clone(),
        },
        &AtomicBool::new(false),
        &|_, _| {},
    )
    .unwrap();
    assert_eq!((result.java_count, result.class_count), (1, 2));
    let mut zip = zip::ZipArchive::new(fs::File::open(result.zip_path).unwrap()).unwrap();
    let mut files = Vec::new();
    for i in 0..zip.len() {
        let entry = zip.by_index(i).unwrap();
        if entry.is_file() {
            files.push(entry.name().to_owned());
        }
    }
    assert_eq!(files.len(), expected.len());
    assert_eq!(
        files.iter().map(String::as_str).collect::<BTreeSet<_>>(),
        expected
    );
}

#[test]
fn review_rejects_same_size_source_and_class_changes_with_mtime_preserved() {
    let (tmp, req) = request();
    let artifact = source(tmp.path(), CLASS, b"class-v1");
    let zip = put_old_zip(&req);
    for (path, bytes) in [
        (
            tmp.path().join(JAVA),
            b"class Demo { int n = 2; }".as_slice(),
        ),
        (artifact, b"class-v2".as_slice()),
    ] {
        let review = review_for(&req);
        let mtime = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, bytes).unwrap();
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_times(FileTimes::new().set_modified(mtime))
            .unwrap();

        let error = build_reviewed(&req, &review, &AtomicBool::new(false), &|_, _| {}).unwrap_err();
        assert!(error.starts_with(RESCAN_REQUIRED), "{error}");
        assert_eq!(fs::read(&zip).unwrap(), b"old patch");
    }
    assert_eq!(fs::read_dir(&req.out_dir).unwrap().count(), 1);
}

#[test]
fn review_rejects_layer_changes_and_new_class_added_during_archive_write() {
    let (tmp, mut req) = request();
    source(tmp.path(), CLASS, b"compiled");
    let review = review_for(&req);
    let zip = put_old_zip(&req);
    req.options.force_std = req.files.clone();
    let error = build_reviewed(&req, &review, &AtomicBool::new(false), &|_, _| {}).unwrap_err();
    assert!(error.starts_with(RESCAN_REQUIRED), "{error}");
    req.options.force_std.clear();

    let error = build_reviewed(&req, &review, &AtomicBool::new(false), &|done, total| {
        if done == total {
            source(
                tmp.path(),
                "out/ic/nc/bs/Demo$New.class",
                b"new inner class",
            );
        }
    })
    .unwrap_err();
    assert!(error.starts_with(RESCAN_REQUIRED), "{error}");
    assert_eq!(fs::read(&zip).unwrap(), b"old patch");
    assert_eq!(fs::read_dir(&req.out_dir).unwrap().count(), 1);
}

#[test]
fn competing_outputs_require_one_source_even_for_legacy_builds() {
    let (tmp, mut req) = request();
    let first = source(tmp.path(), "site1/hotwebs/app/index.jsp", b"first");
    let second = source(tmp.path(), "site2/hotwebs/app/index.jsp", b"second");
    req.files = [&first, &second]
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let review = review_for(&req);
    let canceled = AtomicBool::new(false);
    let quiet = |_, _| {};
    assert!(build(&req, &canceled, &quiet)
        .unwrap_err()
        .contains("落位冲突"));
    assert!(build_reviewed(&req, &review, &canceled, &quiet)
        .unwrap_err()
        .contains("落位冲突"));
    assert!(!Path::new(&req.out_dir).exists());

    req.files.remove(0);
    let result = build_reviewed(&req, &review, &canceled, &quiet).unwrap();
    let mut zip = zip::ZipArchive::new(fs::File::open(result.zip_path).unwrap()).unwrap();
    let mut bytes = Vec::new();
    zip.by_name("replacement/hotwebs/app/index.jsp")
        .unwrap()
        .read_to_end(&mut bytes)
        .unwrap();
    assert_eq!(bytes, b"second");
}
