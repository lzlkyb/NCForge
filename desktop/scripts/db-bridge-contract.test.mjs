import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
const root=fileURLToPath(new URL("../",import.meta.url));
const jdk=[process.env.JAVA_HOME,"D:/ncc/1909home/ufjdk","C:/ncc/1909home/ufjdk"].filter(Boolean).find(p=>existsSync(join(p,"bin/javac.exe")));
test("Rust / JVM 桥共用同一条事务真源 SQL 与同一套 LOB 截断文案",()=>{
 const rust=readFileSync(join(root,"src-tauri/src/db_rust.rs"),"utf8");
 const java=readFileSync(join(root,"src-tauri/db-bridge/NcDbBridge.java"),"utf8");
 const front=readFileSync(join(root,"src/lib/db.ts"),"utf8");
 const rs=rust.match(/pub\(crate\) const TX_ACTIVE_SQL: &str = "([^"]+)"/);
 const jv=java.match(/private static final String TX_ACTIVE_SQL = "([^"]+)"/);
 assert.ok(rs && jv,"两个引擎都要定义 TX_ACTIVE_SQL");
 assert.equal(rs[1],jv[1],"两个引擎必须问同一条字典视图");
 // 全量通道的 1M 截断尾巴：Rust 生成 / Rust 判定 / Java 生成 / 前端契约注释
 assert.match(rust,/只取前 1M/);
 assert.match(java,/只取前 1M/);
 assert.match(front,/只取前 1M/);
});
test("JDBC read-only, bound parameters and independent cursors without a real database",()=>{
 const base=join(root,"src-tauri/target/test-tmp");
 mkdirSync(base,{recursive:true});
 const dir=mkdtempSync(join(base,"ncforge-db-contract-"));
 try {
  // Compile the current source: the bundled jar may precede this change and would hide regressions.
  execFileSync(jdk?join(jdk,"bin/javac.exe"):"javac",["-encoding","UTF-8","-d",dir,join(root,"src-tauri/db-bridge/NcDbBridge.java"),join(root,"src-tauri/db-bridge/NcDbBridgeContractTest.java")],{stdio:"pipe"});
  const out=execFileSync(jdk?join(jdk,"bin/java.exe"):"java",["-cp",dir,"NcDbBridgeContractTest"],{encoding:"utf8"});
  assert.match(out,/JDBC contracts passed/);
 }finally {const absolute=resolve(dir);assert.ok(absolute.startsWith(resolve(base)+sep) && absolute.split(sep).at(-1).startsWith("ncforge-db-contract-"));rmSync(absolute,{recursive:true});}
});

test("official MDP bridge captures statements and rejects stale metadata reads before replay", () => {
 const base = join(root, "src-tauri/.bridge-build");
 mkdirSync(base, { recursive: true });
 const scratch = mkdtempSync(join(base, "mdp-contract-"));
 try {
  const ncdb = join(root, "src-tauri/resources/ncdb/ncdb.jar");
  execFileSync(jdk ? join(jdk, "bin/javac.exe") : "javac", [
   "-encoding", "UTF-8", "-cp", ncdb, "-d", scratch,
   join(root, "src-tauri/db-bridge/NcMdpBridgeContractTest.java"),
  ], { stdio: "pipe" });
  const studio = process.env.NCFORGE_TEST_MDP_STUDIO;
  const args = studio ? [studio, join(root, "src-tauri/tests/fixtures/bmf/uap-real/exsystem.bmf"), scratch] : [];
  const out = execFileSync(jdk ? join(jdk, "bin/java.exe") : "java",
   ["-Dfile.encoding=UTF-8", "-cp", [scratch, ncdb].join(process.platform === "win32" ? ";" : ":"),
    "NcMdpBridgeContractTest", ...args],
   { encoding: "utf8", timeout: 30_000 });
  assert.match(out, /MDP JDBC contracts passed/);
  if (studio) assert.match(out, /Installed Studio captured [1-9]\d* statements/);
 } finally {
  assert.ok(resolve(scratch).startsWith(resolve(base) + sep) && scratch.split(sep).at(-1).startsWith("mdp-contract-"));
  rmSync(scratch, { recursive: true });
 }
});
/**
 * 接线守卫：dispatch 认得的每个命令都必须登记进 CMDS。
 *
 * CMDS 用来区分输入行的两种格式（第二段是会话名 / 第二段就是命令）。漏登记时
 * 新格式（Rust 一直在用）照常工作，手工调试与旧格式却会把命令名当会话名，
 * 报「会话不存在或已断开」——编译、javac 契约测试、真库测试全绿也看不出来。
 * 分组执行 execScript 就这么漏过一次，顺带查出另外 7 个历史漏项。
 */
test("dispatch 的命令都登记在 CMDS 里（新旧协议格式判据）",()=>{
 const java=readFileSync(join(root,"src-tauri/db-bridge/NcDbBridge.java"),"utf8");
 const block=java.match(/CMDS\s*=.*?Arrays\.asList\(([\s\S]*?)\)\);/);
 assert.ok(block,"要能从源码里取出 CMDS 声明");
 const known=new Set([...block[1].matchAll(/"([A-Za-z]+)"/g)].map(m=>m[1]));
 const dispatched=new Set([...java.matchAll(/"(\w+)"\.equals\(cmd\)/g)].map(m=>m[1]));
 // 防空转：路径写错 / 正则失效时两个集合都空，断言会「零样本通过」
 assert.ok(known.size>=30,`CMDS 只扫到 ${known.size} 条，判据可能失效`);
 assert.ok(dispatched.size>=30,`dispatch 只扫到 ${dispatched.size} 条，判据可能失效`);
 const missing=[...dispatched].filter(c=>!known.has(c)).sort();
 assert.deepEqual(missing,[],`这些命令 dispatch 能处理却没登记进 CMDS：${missing.join(", ")}`);
});
/** 分组执行提前收手（停止 / 出错即停）时，攒着的输出必须由 finally 兜一次。 */
test("execScript 提前收手仍取空输出缓冲，且断线后取输出不炸",()=>{
 const java=readFileSync(join(root,"src-tauri/db-bridge/NcDbBridge.java"),"utf8");
 const body=java.match(/private String execScript[\s\S]*?finally \{([\s\S]*?)\n {12}\}/);
 assert.ok(body,"要能从源码里取出 execScript 的 finally 块");
 assert.match(body[1],/done > 0 && done < /,"要按「实际跑了几条」判，不能只看计划里的最后一条");
 assert.match(body[1],/dbmsOutput\(\)/,"判完必须真的取空缓冲");
 assert.match(java,/private String dbmsOutput\(\)\s*\{[\s\S]{0,300}?if \(conn == null\)\s*\{\s*return "\[\]";/,
  "closeQuietly 之后 conn 为空，prepareCall 会抛 NPE（本方法只 catch SQLException）");
});
