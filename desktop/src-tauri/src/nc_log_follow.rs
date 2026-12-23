//! Bounded windows over active NC logs. A cursor belongs to a file generation, including across renames.
use std::collections::hash_map::DefaultHasher;
use std::fs::{self, File};
use std::hash::{Hash, Hasher};
use std::io;
use std::path::Path;
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use crate::nc_log::{self, LogFile, LogRecord, RawChunk};

const PAGE_BYTES: usize = 64 * 1024;
const SAMPLE_BYTES: u64 = 64;
const MAX_CURSOR_BYTES: usize = 128 * 1024;
const MAX_ARCHIVES: usize = 8;

#[derive(Default, Deserialize, Serialize)]
struct FollowCursor {
    root: String,
    files: Vec<TrackedFile>,
}

#[derive(Clone, Deserialize, Serialize)]
struct TrackedFile {
    path: String,
    logger: String,
    cursor: FileCursor,
}

#[derive(Clone, Deserialize, Serialize)]
struct FileCursor {
    id: String,
    revision: u64,
    // Revisit the last header so continuations arriving in a later write can update its record.
    start: u64,
    line_no: u32,
    skip_line: bool,
    seen: u64,
    size: u64,
    head: u64,
    anchor: u64,
}

struct Source {
    file: File,
    id: String,
    size: u64,
    modified: Option<SystemTime>,
}

impl Source {
    fn open(path: &Path) -> io::Result<Self> {
        if !fs::metadata(path)?.is_file() {
            return Err(io::Error::other("日志来源不是普通文件"));
        }
        let file = File::open(path)?;
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err(io::Error::other("日志来源不是普通文件"));
        }
        Ok(Self {
            id: crate::service_log::identity(&file, &meta).map_err(io::Error::other)?,
            size: meta.len(),
            modified: meta.modified().ok(),
            file,
        })
    }

    fn matches(&mut self, cursor: &FileCursor) -> io::Result<bool> {
        if self.id != cursor.id
            || cursor.start > cursor.seen
            || cursor.seen > cursor.size
            || self.size < cursor.size
        {
            return Ok(false);
        }
        let sample_len = cursor.seen.min(SAMPLE_BYTES);
        Ok(fingerprint(&mut self.file, 0, sample_len)? == cursor.head
            && fingerprint(&mut self.file, cursor.seen - sample_len, sample_len)? == cursor.anchor)
    }
}

struct Page {
    cursor: FileCursor,
    records: Vec<LogRecord>,
    clipped: bool,
}

enum Position<'a> {
    Tail,
    Start(u64),
    Resume(&'a FileCursor),
}

fn fingerprint(file: &mut File, at: u64, len: u64) -> io::Result<u64> {
    let mut hash = DefaultHasher::new();
    nc_log::sample(file, at, len as usize)?.hash(&mut hash);
    Ok(hash.finish())
}

fn line_after(bytes: &[u8], line_no: u32) -> u32 {
    if line_no == 0 {
        return 0;
    }
    line_no.saturating_add(bytes.iter().filter(|&&b| b == b'\n').count() as u32)
}

fn last_header(bytes: &[u8]) -> Option<usize> {
    let mut start = 0;
    let mut last = None;
    for line in bytes.split_inclusive(|&b| b == b'\n') {
        if line
            .strip_prefix(b"\xef\xbb\xbf")
            .unwrap_or(line)
            .starts_with(b"$$")
        {
            last = Some(start);
        }
        start += line.len();
    }
    last
}

fn read_page(
    src: &mut Source,
    path: &Path,
    logger: &str,
    position: Position<'_>,
    prefix_budget: &mut u64,
    page_bytes: usize,
) -> io::Result<Page> {
    let (start, line_no, skip_line, revision) = match position {
        Position::Resume(cursor) if cursor.seen == src.size => {
            return Ok(Page {
                cursor: cursor.clone(),
                records: Vec::new(),
                clipped: false,
            });
        }
        Position::Resume(cursor) => (
            cursor.start,
            cursor.line_no,
            cursor.skip_line,
            cursor.revision,
        ),
        Position::Start(revision) => (0, 1, false, revision),
        Position::Tail => {
            let start = src.size.saturating_sub(page_bytes as u64);
            let skip_line =
                start > 0 && nc_log::sample(&mut src.file, start - 1, 1)?.as_slice() != b"\n";
            let line_no = if start == 0 {
                1
            } else {
                nc_log::prefix_lines(&mut src.file, path, start, prefix_budget)?
                    .map_or(0, |count| (count + 1).min(u32::MAX as u64) as u32)
            };
            (start, line_no, skip_line, 0)
        }
    };

    let size = (src.size - start).min(page_bytes as u64) as usize;
    let bytes = nc_log::sample(&mut src.file, start, size)?;
    let seen = start + size as u64;
    let first_end = bytes.iter().position(|&b| b == b'\n').map(|i| i + 1);
    let from = if skip_line {
        first_end.unwrap_or(size)
    } else {
        0
    };
    let to = bytes[from..]
        .iter()
        .rposition(|&b| b == b'\n')
        .map_or(from, |i| from + i + 1);
    let header = last_header(&bytes[from..to]).map(|i| from + i);
    let full = size == page_bytes;

    // A whole window without a boundary must advance. Otherwise one oversized line or stack
    // would keep the cursor stuck ahead of every later record.
    let next_header_is_partial = bytes[to..].starts_with(b"$$");
    let oversized_record = header == Some(0) && full && !next_header_is_partial;
    let skipping = (skip_line || full) && first_end.is_none();
    let next = if skipping {
        size
    } else if oversized_record || next_header_is_partial {
        to
    } else {
        header.unwrap_or(to)
    };
    let sample_len = seen.min(SAMPLE_BYTES);
    let head = fingerprint(&mut src.file, 0, sample_len)?;
    let anchor = fingerprint(&mut src.file, seen - sample_len, sample_len)?;
    let meta = src.file.metadata()?;
    if meta.len() < src.size || (meta.len() == src.size && meta.modified().ok() != src.modified) {
        return Err(io::Error::new(
            io::ErrorKind::Interrupted,
            "读取期间日志内容已变更",
        ));
    }

    let file_id = if revision == 0 {
        src.id.clone()
    } else {
        format!("{}@{revision}", src.id)
    };
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let mut records = nc_log::parse_chunk(
        logger,
        &name,
        &RawChunk {
            bytes: bytes[from..to].to_vec(),
            first_line_no: line_after(&bytes[..from], line_no),
            offset: start + from as u64,
            file_id: Some(file_id),
            truncated: false,
        },
    );
    if oversized_record {
        if let Some(last) = records.last_mut() {
            last.stack_truncated = true;
        }
    }

    Ok(Page {
        cursor: FileCursor {
            id: src.id.clone(),
            revision,
            start: start + next as u64,
            line_no: line_after(&bytes[..next], line_no),
            skip_line: skipping,
            seen,
            size: src.size,
            head,
            anchor,
        },
        records,
        clipped: oversized_record || (full && skipping),
    })
}

fn find_archive(path: &Path, old_id: &str) -> Option<(std::path::PathBuf, Source)> {
    let base = path.file_name()?.to_str()?;
    let dir = path.parent()?;
    // NC's normal rotation is .1, .2, ... . Probe those names before enumerating dated archives.
    for i in 1..=MAX_ARCHIVES {
        let path = dir.join(format!("{base}.{i}"));
        if let Ok(src) = Source::open(&path) {
            if src.id == old_id {
                return Some((path, src));
            }
        }
    }
    let mut dated: Vec<_> = fs::read_dir(dir)
        .ok()?
        .take(512)
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            (nc_log::rotation_index(name.to_str()?, base) == Some(u32::MAX)).then(|| entry.path())
        })
        .collect();
    dated.sort_unstable();
    for path in dated.into_iter().rev().take(MAX_ARCHIVES) {
        if let Ok(src) = Source::open(&path) {
            if src.id == old_id {
                return Some((path, src));
            }
        }
    }
    None
}

pub(crate) struct Batch {
    pub cursor: String,
    pub records: Vec<LogRecord>,
    pub rotated: bool,
    pub changed_home: bool,
    pub read_failures: usize,
    pub clipped: bool,
}

pub(crate) fn read(
    root: &str,
    sources: &[LogFile],
    cursor: Option<&str>,
    max_files: usize,
) -> Result<Batch, serde_json::Error> {
    read_bounded(
        root,
        sources,
        cursor,
        max_files,
        PAGE_BYTES,
        nc_log::DEFAULT_MAX_BYTES as u64,
    )
}

fn read_bounded(
    root: &str,
    sources: &[LogFile],
    cursor: Option<&str>,
    max_files: usize,
    page_bytes: usize,
    mut prefix_budget: u64,
) -> Result<Batch, serde_json::Error> {
    // The token can resume reads only against paths discovered from the configured NC home.
    let mut previous: FollowCursor = cursor
        .filter(|s| s.len() <= MAX_CURSOR_BYTES)
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();
    let changed_home = !previous.root.is_empty() && previous.root != root;
    if changed_home {
        previous.files.clear();
    }
    previous.files.truncate(max_files);
    let mut next = FollowCursor {
        root: root.into(),
        files: Vec::new(),
    };
    let mut batch = Batch {
        cursor: String::new(),
        records: Vec::new(),
        rotated: false,
        changed_home,
        read_failures: 0,
        clipped: false,
    };
    for source in sources.iter().take(max_files) {
        let prior = previous
            .files
            .iter()
            .position(|f| f.path == source.path && f.logger == source.logger)
            .map(|at| previous.files.remove(at));
        match read_source(
            source,
            prior.as_ref().map(|f| &f.cursor),
            &mut batch,
            &mut prefix_budget,
            page_bytes,
        ) {
            Ok(cursor) => next.files.push(TrackedFile {
                path: source.path.clone(),
                logger: source.logger.clone(),
                cursor,
            }),
            Err(e) => {
                // The active path may be absent between rename and recreate. Keep its old cursor
                // so the next visible file can still recover the unread rotated tail.
                if e.kind() != io::ErrorKind::NotFound {
                    batch.read_failures += 1;
                }
                if let Some(prior) = prior {
                    next.files.push(prior);
                }
            }
        }
    }
    // Keep cursors for recently tracked sources when an active file disappears or drops below the
    // automatic file budget. No path from the token is opened by itself.
    next.files.extend(
        previous
            .files
            .into_iter()
            .take(max_files.saturating_sub(next.files.len())),
    );
    batch.cursor = serde_json::to_string(&next)?;
    Ok(batch)
}

fn read_source(
    source: &LogFile,
    previous: Option<&FileCursor>,
    batch: &mut Batch,
    prefix_budget: &mut u64,
    page_bytes: usize,
) -> io::Result<FileCursor> {
    let path = Path::new(&source.path);
    let mut src = Source::open(path)?;
    let mut drained = None;
    let position = match previous {
        None => Position::Tail,
        Some(cursor) if src.matches(cursor)? => Position::Resume(cursor),
        Some(cursor) if src.id == cursor.id => Position::Start(cursor.revision.wrapping_add(1)),
        Some(cursor) => {
            if let Some((archive, mut old)) = find_archive(path, &cursor.id) {
                match old.matches(cursor).and_then(|matches| {
                    if matches {
                        read_page(
                            &mut old,
                            &archive,
                            &source.logger,
                            Position::Resume(cursor),
                            prefix_budget,
                            page_bytes,
                        )
                        .map(Some)
                    } else {
                        Ok(None)
                    }
                }) {
                    Ok(Some(page)) => {
                        batch.clipped |= page.clipped;
                        batch.records.extend(page.records);
                        if page.cursor.seen < old.size {
                            return Ok(page.cursor);
                        }
                        drained = Some(page.cursor);
                    }
                    Ok(None) => {}
                    Err(_) => batch.read_failures += 1,
                }
            }
            Position::Start(0)
        }
    };
    let reset = matches!(position, Position::Start(_));
    let page = read_page(
        &mut src,
        path,
        &source.logger,
        position,
        prefix_budget,
        page_bytes,
    );
    match page {
        Ok(page) => {
            batch.rotated |= reset;
            batch.clipped |= page.clipped;
            batch.records.extend(page.records);
            Ok(page.cursor)
        }
        Err(e) => match drained {
            Some(cursor) => {
                // Keep the archived progress even when opening the replacement snapshot failed.
                batch.read_failures += 1;
                Ok(cursor)
            }
            None => Err(e),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::PathBuf;

    struct Fixture {
        dir: tempfile::TempDir,
        file: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            fs::create_dir(dir.path().join("nclogs")).unwrap();
            let file = dir.path().join("nclogs/nc.log");
            Self { dir, file }
        }

        fn append(&self, bytes: impl AsRef<[u8]>) {
            File::options()
                .create(true)
                .append(true)
                .open(&self.file)
                .unwrap()
                .write_all(bytes.as_ref())
                .unwrap();
        }

        fn poll(&self, prior: Option<&Batch>, page_bytes: usize, prefix: u64) -> Batch {
            let root = self.dir.path();
            let sources = nc_log::resolve_current_loggers(root, None);
            read_bounded(
                root.to_str().unwrap(),
                &sources,
                prior.map(|b| b.cursor.as_str()),
                24,
                page_bytes,
                prefix,
            )
            .unwrap()
        }
    }

    #[test]
    fn reuses_cursor_and_keeps_crlf_gbk_stack_with_its_original_record() {
        let f = Fixture::new();
        f.append(b"$$callid=old$$msg=select 1|costtime=1600||rownum=1|\r\n");
        let first = f.poll(None, 256, 256);
        let old = &first.records[0];
        assert_eq!(old.cost_ms, Some(1600));
        assert_eq!(old.call_id.as_deref(), Some("old"));
        let historic = nc_log::read_tail(&f.file, 4096).unwrap();
        assert_eq!(
            old.record_id,
            nc_log::parse_chunk("nc", "nc.log", &historic)[0].record_id
        );
        let idle = f.poll(Some(&first), 256, 256);
        assert!(idle.records.is_empty());
        assert_eq!(idle.cursor, first.cursor);

        let (continued, _, had_errors) =
            encoding_rs::GBK.encode("  堆栈续行\r\n$$callid=new$$msg=已完成\r\n");
        assert!(!had_errors);
        f.append(&continued[..3]); // Stop on the first byte of a GBK character.
        let split = f.poll(Some(&idle), 256, 256);
        assert!(split.records.iter().all(|r| r.stack.is_empty()));
        f.append(&continued[3..]);
        let resumed = f.poll(Some(&split), 256, 256);
        assert_eq!(resumed.records.len(), 2);
        assert_eq!(resumed.records[0].record_id, old.record_id);
        assert_eq!(resumed.records[0].stack, ["  堆栈续行"]);
        assert_eq!(resumed.records[1].line_no, 3);
        assert_eq!(resumed.records[1].msg, "已完成");
    }

    #[test]
    fn drains_rotated_tail_after_gap_and_distinguishes_reused_line_numbers() {
        for name in ["nc.log.1", "nc.log.2026-12-10"] {
            let f = Fixture::new();
            f.append("$$callid=old$$msg=first\n");
            let first = f.poll(None, 85, 85);
            f.append("$$callid=old$$msg=unread\n");
            fs::rename(&f.file, f.file.with_file_name(name)).unwrap();
            let gap = f.poll(Some(&first), 85, 85);
            assert!(gap.records.is_empty());
            assert!(!gap.rotated);
            f.append("$$callid=new$$msg=replacement\n$$callid=new$$msg=next\n");
            let rotated = f.poll(Some(&gap), 85, 85);
            assert!(rotated.rotated);
            let old = rotated.records.iter().find(|r| r.msg == "unread").unwrap();
            let new = rotated
                .records
                .iter()
                .find(|r| r.msg == "replacement")
                .unwrap();
            assert_eq!(old.file, name);
            assert_eq!(old.line_no, 2);
            assert_eq!(new.line_no, 1);
            assert_ne!(new.record_id, first.records[0].record_id);
            assert!(f.poll(Some(&rotated), 85, 85).records.is_empty());
        }
    }

    #[test]
    fn detects_copytruncate_with_regrowth_and_advances_bounded_pages() {
        let f = Fixture::new();
        f.append("$$callid=x$$msg=prior\n");
        let first = f.poll(None, 43, 43);
        // Same file object, now longer than the saved cursor: size alone would miss the rewrite.
        fs::write(
            &f.file,
            "$$callid=y$$msg=one\n$$callid=y$$msg=two\n$$callid=y$$msg=three\n",
        )
        .unwrap();
        let reset = f.poll(Some(&first), 43, 43);
        assert!(reset.rotated);
        assert_eq!(reset.records[0].line_no, 1);
        assert_ne!(reset.records[0].record_id, first.records[0].record_id);
        assert!(reset.records.iter().all(|r| r.msg != "three"));
        let next = f.poll(Some(&reset), 43, 43);
        let third = next.records.iter().find(|r| r.msg == "three").unwrap();
        assert_eq!(third.line_no, 3);
        assert!(!next.rotated);
        assert!(f.poll(Some(&next), 43, 43).records.is_empty());
    }

    #[test]
    fn an_oversized_line_does_not_stall_or_create_a_fake_header() {
        let f = Fixture::new();
        f.append("$$msg=old\n");
        let first = f.poll(None, 32, 0);
        f.append("A".repeat(63));
        f.append("$$msg=not-a-header\n$$msg=next\n");
        let mut previous = first;
        let mut found = None;
        let mut clipped = false;
        for _ in 0..5 {
            previous = f.poll(Some(&previous), 32, 0);
            clipped |= previous.clipped;
            for row in &previous.records {
                assert_ne!(row.msg, "not-a-header");
                if row.msg == "next" {
                    found = Some(row.line_no);
                }
            }
        }
        assert!(clipped);
        assert_eq!(found, Some(3));
    }

    #[test]
    fn bounded_bootstrap_uses_a_real_offset_when_prefix_is_out_of_budget() {
        let f = Fixture::new();
        let prefix = "discard\n".repeat(7);
        f.append(format!("{prefix}$$msg=tail\n"));
        let capped = f.poll(None, 24, 1);
        assert_eq!(capped.records[0].line_no, 0);
        assert_eq!(capped.records[0].byte_offset, Some(prefix.len() as u64));
        f.append("$$msg=more\n");
        let next = f.poll(Some(&capped), 24, 1);
        assert_eq!(
            next.records[1].byte_offset,
            Some((prefix.len() + "$$msg=tail\n".len()) as u64)
        );
        let counted = f.poll(None, 24, 100);
        assert_eq!(counted.records[0].record_id, capped.records[0].record_id);
        assert_eq!(counted.records[0].line_no, 8);
    }
}
