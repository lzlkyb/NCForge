//! `TypeCatalog` 的磁盘缓存：每个 jar 的「大小 + 修改时间 + 类名清单」。
//!
//! 与 `nc_index` 的 `NCIX1` 分开两份：那边存的是**哈希**（跳转只要按名字查，不需要
//! 还原字符串），这边必须存**类名字符串**（补全要把名字显示出来）。
//!
//! 格式从 JSON 换成 `NCTX1` 二进制的原因只有一个：热启动要解析几十万个类名字符串，
//! JSON 的转义 / UTF-8 校验 / `String` 分配占了大部分时间。二进制只是长度前缀 +
//! 原始字节，读出来直接 `from_utf8`。
//!
//! 名字本身也不一个个 `String` 存：一个 jar 的类名放进同一段 `String`（[`JarNames`]），
//! 58 万个类名从 58 万次分配降到 7000 次。
//!
//! 旧 JSON 缓存**仍能读**（`read` 见不到 magic 就按 JSON 解），升级后第一次启动不会
//! 因为格式不认而重扫 7000 个 jar；下次写入自动换成新格式。

use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

/// 一个 jar 的类名清单：名字连续存放在 `bytes`，`spans` 记录每条的 `(off, len)`。
#[derive(Default)]
pub struct JarNames {
    bytes: String,
    spans: Vec<(u32, u32)>,
}

impl JarNames {
    pub fn push(&mut self, name: &str) {
        self.spans
            .push((self.bytes.len() as u32, name.len() as u32));
        self.bytes.push_str(name);
    }
    pub fn collect_names<I: IntoIterator<Item = String>>(items: I) -> Self {
        let mut out = Self::default();
        for item in items {
            out.push(&item);
        }
        out
    }
    pub fn len(&self) -> usize {
        self.spans.len()
    }
    pub fn is_empty(&self) -> bool {
        self.spans.is_empty()
    }
    pub fn get(&self, index: usize) -> &str {
        let (off, len) = self.spans[index];
        &self.bytes[off as usize..(off + len) as usize]
    }
    pub fn iter(&self) -> impl Iterator<Item = &str> + '_ {
        self.spans
            .iter()
            .map(move |&(off, len)| &self.bytes[off as usize..(off + len) as usize])
    }
}

pub struct CachedJar {
    pub path: PathBuf,
    pub len: u64,
    pub modified: u128,
    pub names: JarNames,
}

/// 旧 JSON 缓存的结构（只读兼容，新格式不再写它）。
#[derive(Deserialize, Serialize)]
struct LegacyCachedJar {
    path: PathBuf,
    len: u64,
    modified: u128,
    names: Vec<String>,
}

const MAGIC: &[u8; 5] = b"NCTX1";
/// 缓存文件上限：损坏 / 被篡改时不能无界分配。
const MAX_BYTES: u64 = 128 * 1024 * 1024;
/// jar 条数上限（真机 7000+，10 万很宽松）。**count 来自文件头**，不校验就会
/// `with_capacity(40 亿)` 当场 OOM。
const MAX_JARS: u32 = 100_000;
/// 单个 jar 的类数上限。最大的 JDK rt.jar 也只有两万出头。
const MAX_NAMES: u32 = 200_000;
const MAX_PATH: u32 = 32 * 1024;
const MAX_NAME: u32 = 4 * 1024;

fn u32_at(s: &[u8]) -> Option<u32> {
    Some(u32::from_le_bytes(s.try_into().ok()?))
}
fn u64_at(s: &[u8]) -> Option<u64> {
    Some(u64::from_le_bytes(s.try_into().ok()?))
}
fn u128_at(s: &[u8]) -> Option<u128> {
    Some(u128::from_le_bytes(s.try_into().ok()?))
}

/// 读缓存。**任何异常都返回 `None`**（调用方据此当作「没有缓存」重新扫 jar），
/// 但绝不 panic、绝不为一个损坏的头部大块分配。
pub fn read(path: &Path) -> Option<Vec<CachedJar>> {
    let file = File::open(path).ok()?;
    let mut buf = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut buf).ok()?;
    if buf.len() as u64 > MAX_BYTES {
        return None;
    }
    if buf.get(..5) == Some(&MAGIC[..]) {
        read_binary(&buf)
    } else {
        read_legacy(&buf)
    }
}

fn read_legacy(buf: &[u8]) -> Option<Vec<CachedJar>> {
    let rows: Vec<LegacyCachedJar> = serde_json::from_slice(buf).ok()?;
    Some(
        rows.into_iter()
            .map(|row| CachedJar {
                path: row.path,
                len: row.len,
                modified: row.modified,
                names: JarNames::collect_names(row.names),
            })
            .collect(),
    )
}

fn read_binary(buf: &[u8]) -> Option<Vec<CachedJar>> {
    let mut pos = 5usize;
    let take = |pos: &mut usize, n: usize| -> Option<&[u8]> {
        let s = buf.get(*pos..*pos + n)?;
        *pos += n;
        Some(s)
    };
    let count = u32_at(take(&mut pos, 4)?)?;
    if count > MAX_JARS {
        return None;
    }
    let mut out = Vec::with_capacity(count as usize);
    for _ in 0..count {
        let path_len = u32_at(take(&mut pos, 4)?)?;
        if path_len > MAX_PATH {
            return None;
        }
        let path = PathBuf::from(std::str::from_utf8(take(&mut pos, path_len as usize)?).ok()?);
        let len = u64_at(take(&mut pos, 8)?)?;
        let modified = u128_at(take(&mut pos, 16)?)?;
        let names_len = u32_at(take(&mut pos, 4)?)?;
        if names_len > MAX_NAMES {
            return None;
        }
        // 不按声明的条数预分配：头部可以随便写，循环里每次都还要真读出一段字节，
        // 越界就会提前返回。容量只按一个保守下限给，避免「声明 20 万条」直接要几 MB。
        let mut names = JarNames::default();
        for _ in 0..names_len {
            let name_len = u32_at(take(&mut pos, 4)?)?;
            if name_len > MAX_NAME {
                return None;
            }
            let name = std::str::from_utf8(take(&mut pos, name_len as usize)?).ok()?;
            names.push(name);
        }
        out.push(CachedJar {
            path,
            len,
            modified,
            names,
        });
    }
    Some(out)
}

/// 写缓存。先写临时文件再 rename：半截缓存被下次启动读到，会让整份目录失效。
pub fn write(path: &Path, jars: &[CachedJar]) -> std::io::Result<()> {
    let mut out = Vec::with_capacity(8 << 20);
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&(jars.len() as u32).to_le_bytes());
    for jar in jars {
        let p = jar.path.to_string_lossy();
        out.extend_from_slice(&(p.len() as u32).to_le_bytes());
        out.extend_from_slice(p.as_bytes());
        out.extend_from_slice(&jar.len.to_le_bytes());
        out.extend_from_slice(&jar.modified.to_le_bytes());
        out.extend_from_slice(&(jar.names.len() as u32).to_le_bytes());
        for name in jar.names.iter() {
            out.extend_from_slice(&(name.len() as u32).to_le_bytes());
            out.extend_from_slice(name.as_bytes());
        }
    }
    let temp = path.with_extension("types.tmp");
    File::create(&temp)?.write_all(&out)?;
    std::fs::rename(&temp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Vec<CachedJar> {
        vec![
            CachedJar {
                path: PathBuf::from("C:\\nchome\\lib\\pub\\nc_pub.jar"),
                len: 123_456,
                modified: 1_700_000_000_123_456_789,
                names: JarNames::collect_names([
                    "nc.vo.pub.lang.UFDouble".to_string(),
                    "nc.vo.pub.AggregatedValueObject".to_string(),
                ]),
            },
            CachedJar {
                path: PathBuf::from("C:\\工作区\\lib\\定制.jar"),
                len: 7,
                modified: 0,
                names: JarNames::collect_names(["a.b.Outer$Inner".to_string()]),
            },
        ]
    }

    #[test]
    fn round_trip_keeps_every_field() {
        let dir = crate::test_support::tmp("java-type-cache");
        let path = dir.join("types.bin");
        let jars = sample();
        write(&path, &jars).expect("写缓存");
        let back = read(&path).expect("读缓存");
        assert_eq!(back.len(), 2);
        assert_eq!(back[0].path, jars[0].path);
        assert_eq!(back[0].len, jars[0].len);
        assert_eq!(back[0].modified, jars[0].modified);
        assert_eq!(
            back[0].names.iter().collect::<Vec<_>>(),
            jars[0].names.iter().collect::<Vec<_>>()
        );
        // 中文路径与内部类名都要原样回来
        assert_eq!(back[1].path, jars[1].path);
        assert_eq!(back[1].names.get(0), "a.b.Outer$Inner");
    }

    #[test]
    fn legacy_json_cache_is_still_readable() {
        let dir = crate::test_support::tmp("java-type-cache-json");
        let path = dir.join("types.json");
        std::fs::write(
            &path,
            br#"[{"path":"C:\\nchome\\a.jar","len":9,"modified":11,"names":["a.b.C","a.b.D"]}]"#,
        )
        .unwrap();
        let back = read(&path).expect("旧 JSON 缓存要能读");
        assert_eq!(
            back[0].names.iter().collect::<Vec<_>>(),
            vec!["a.b.C", "a.b.D"]
        );
        assert_eq!(back[0].path, PathBuf::from("C:\\nchome\\a.jar"));
    }

    #[test]
    fn corrupt_or_truncated_cache_is_rejected_without_panic() {
        let dir = crate::test_support::tmp("java-type-cache-bad");
        let path = dir.join("types.bin");

        // 头部声明 40 亿个 jar：必须直接拒绝，不能 with_capacity
        let mut huge = MAGIC.to_vec();
        huge.extend_from_slice(&u32::MAX.to_le_bytes());
        std::fs::write(&path, &huge).unwrap();
        assert!(read(&path).is_none());

        // magic 之后直接截断
        std::fs::write(&path, MAGIC).unwrap();
        assert!(read(&path).is_none());

        // 正常写入后砍掉尾巴
        write(&path, &sample()).unwrap();
        let full = std::fs::read(&path).unwrap();
        std::fs::write(&path, &full[..full.len() - 3]).unwrap();
        assert!(read(&path).is_none());
    }

    #[test]
    fn write_is_atomic_and_leaves_no_temp_file() {
        let dir = crate::test_support::tmp("java-type-cache-atomic");
        let path = dir.join("types.bin");
        write(&path, &sample()).unwrap();
        assert!(path.exists());
        assert!(!path.with_extension("types.tmp").exists());
    }

    /// 量测用（不跑在门禁里）：58 万类名的缓存，二进制解码 vs 旧 JSON。
    ///
    /// `cargo test --lib java_type_cache::tests::bench -- --ignored --nocapture`
    #[test]
    #[ignore = "量测用，手动跑"]
    fn bench_binary_vs_json_read() {
        let dir = crate::test_support::tmp("java-type-cache-bench");
        let jars: Vec<CachedJar> = (0..7000u32)
            .map(|i| CachedJar {
                path: PathBuf::from(format!("C:\\nchome\\lib\\pkg{i}.jar")),
                len: i as u64,
                modified: i as u128,
                names: JarNames::collect_names(
                    (0..83u32)
                        .map(|j| format!("nc.biz.module{i}.pkg.ClassName{j}Impl"))
                        .collect::<Vec<_>>(),
                ),
            })
            .collect();
        let bin = dir.join("types.bin");
        let json = dir.join("types.json");
        write(&bin, &jars).unwrap();
        // 旧格式：用与线上完全相同的 serde 序列化，避免手写 JSON 改变转义量
        let legacy: Vec<LegacyCachedJar> = jars
            .iter()
            .map(|j| LegacyCachedJar {
                path: j.path.clone(),
                len: j.len,
                modified: j.modified,
                names: j.names.iter().map(str::to_string).collect(),
            })
            .collect();
        std::fs::write(&json, serde_json::to_vec(&legacy).unwrap()).unwrap();

        let median = |path: &Path| {
            let mut samples: Vec<f64> = (0..3)
                .map(|_| {
                    let at = std::time::Instant::now();
                    let got = read(path).expect("读缓存");
                    assert_eq!(got.len(), jars.len());
                    assert_eq!(got[0].names.len(), 83);
                    at.elapsed().as_secs_f64() * 1000.0
                })
                .collect();
            samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
            samples[1]
        };
        let j = median(&json);
        let b = median(&bin);
        println!(
            "58 万类名缓存：JSON {j:.1}ms → NCTX1 {b:.1}ms（{:.0}%）",
            (1.0 - b / j) * 100.0
        );
        assert!(b < j, "二进制至少要快于 JSON");
    }
}
