// Run against vite:dev. Uses real Monaco with a deterministic Java semantic fixture.
/* global window, document, getComputedStyle, requestAnimationFrame, performance */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const origin = process.env.GLASS_PREVIEW_URL || "http://127.0.0.1:1435";
const output = new URL(process.env.UI_ARTIFACT_DIR || "../../.codex-artifacts/code-highlighting/", import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: "msedge" });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route(origin + "/", async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/<script type="module" src="\/src\/main\.tsx[^"]*"><\/script>/, "");
    await route.fulfill({ response, body });
  });
  await page.goto(origin);
  await page.evaluate(async () => {
    await import("/src/index.css");
    await import("/src/selection-states.css");
    const [{ initMonaco, applyMonacoTheme }, { javaPalette }, { languageOfFormat }, { showSqlPreviewCode }, { sqlLanguageId }] = await Promise.all([
      import("/src/lib/monacoSetup.ts"), import("/src/lib/javaColors.ts"), import("/src/lib/fileFormats.ts"),
      import("/src/lib/sqlPreviewCode.ts"), import("/src/lib/monacoSql.ts"),
    ]);
    const monaco = initMonaco();
    document.body.replaceChildren();
    const panel = (title, height) => {
      const section = document.createElement("section");
      const heading = document.createElement("h2");
      const host = document.createElement("div");
      heading.textContent = title;
      heading.style.margin = "8px 0 4px";
      host.style.height = height + "px";
      section.style.margin = "0 16px";
      section.append(heading, host);
      document.body.append(section);
      return host;
    };
    const options = { "semanticHighlighting.enabled": true, automaticLayout: true, minimap: { enabled: false },
      fontSize: 15, lineHeight: 23, scrollBeyondLastLine: false };
    const java = [
      "public class OrderTotalBO {",
      "    private static final int LIMIT = 10;",
      "    private int total;",
      "    // 统计当前订单",
      "    @Deprecated",
      "    public static int legacyTotal(int amount) { return amount + LIMIT; }",
      "    public int readTotal(int amount) { int total = amount; return this.total + total; }",
      "}",
    ];
    const roles = ["constant-static", "field", "method-static-deprecated", "method", "parameter", "variable"].map(role => "nc-java-" + role);
    const spans = [
      [1, "LIMIT", 0], [2, "total", 1], [5, "legacyTotal", 2], [5, "amount", 4],
      [6, "readTotal", 3], [6, "amount", 4], [6, "total", 5],
      [6, "total", 1, java[6].indexOf("this.total") + 5], [6, "total", 5, java[6].lastIndexOf("total")],
    ];
    let previousLine = 0, previousColumn = 0;
    const data = [];
    for (const [line, name, role, col = java[line].indexOf(name)] of spans) {
      data.push(line - previousLine, line === previousLine ? col - previousColumn : col, name.length, role, 0);
      previousLine = line;
      previousColumn = col;
    }
    const javaHost = panel("Java · 订单合计", 220);
    const javaModel = monaco.editor.createModel(java.join("\r\n"), "java");
    const editor = monaco.editor.create(javaHost, { ...options, model: javaModel });
    const javaProvider = monaco.languages.registerDocumentSemanticTokensProvider("java", {
      getLegend: () => ({ tokenTypes: roles, tokenModifiers: [] }),
      provideDocumentSemanticTokens: model => model === javaModel ? { data: new Uint32Array(data) } : null,
      releaseDocumentSemanticTokens() {},
    });
    const xml = '<component id="order-total">\n  <interface>nc.itf.order.IOrderService</interface>\n  <implementation>nc.impl.order.OrderTotalBO</implementation>\n  <!-- <interface>nc.itf.NotAReference</interface> -->\n</component>';
    const xmlHost = panel("NC UPM · 组件声明", 135);
    monaco.editor.create(xmlHost, { ...options, readOnly: true, value: xml, language: languageOfFormat("order.upm", xml) });
    const query = "WITH open_orders AS (SELECT h.pk_order FROM po_order h WHERE h.dr = :deleted)\nSELECT o.pk_order FROM open_orders o;";
    const sqlHost = panel("Oracle SQL · 编辑器与预览", 90);
    monaco.editor.create(sqlHost, { ...options, value: query, language: sqlLanguageId("plsql") });
    const pre = document.createElement("pre");
    pre.style.margin = "8px 16px";
    document.body.append(pre);
    showSqlPreviewCode(pre, query, [], "plsql");
    const diffHost = panel("Oracle SQL · 差异", 105);
    const diff = monaco.editor.createDiffEditor(diffHost, { ...options, readOnly: true, renderSideBySide: true,
      hideUnchangedRegions: { enabled: false } });
    diff.setModel({
      original: monaco.editor.createModel(query, sqlLanguageId("plsql")),
      modified: monaco.editor.createModel(query.replace(":deleted", ":archived"), sqlLanguageId("plsql")),
    });
    const style = (host, text) => [...host.querySelectorAll(".view-line span[class]")]
      .filter(node => node.textContent.replace(/\s+/g, " ").trim() === text)
      .map(node => {
        const cs = getComputedStyle(node);
        return { color: cs.color, italic: cs.fontStyle === "italic", bold: Number(cs.fontWeight) >= 700, struck: cs.textDecorationLine.includes("line-through") };
      });
    const rgb = hex => "rgb(" + hex.match(/../g).map(value => parseInt(value, 16)).join(", ") + ")";
    window.highlightFixture = {
      theme(theme) {
        document.documentElement.classList.toggle("dark", theme === "dark");
        applyMonacoTheme(theme);
      },
      read(theme) {
        const palette = javaPalette(theme);
        const css = getComputedStyle(document.documentElement);
        return {
          method: style(javaHost, "legacyTotal")[0], regularMethod: style(javaHost, "readTotal")[0],
          totals: style(javaHost, "total"), comment: style(javaHost, "// 统计当前订单")[0],
          constant: style(javaHost, "LIMIT")[0], xml: style(xmlHost, "nc.itf.order.IOrderService")[0],
          ctes: style(sqlHost, "open_orders"), table: style(sqlHost, "po_order")[0],
          diffCtes: style(diffHost, "open_orders"),
          bind: style(sqlHost, ":deleted")[0], preview: getComputedStyle(pre.querySelector('[data-sql-token="cte"]')).color,
          expected: { method: rgb(palette.method), field: rgb(palette.field), variable: rgb(palette.variable), comment: rgb(palette.comment),
            bind: rgb(css.getPropertyValue("--sql-parameter-color").trim().slice(1)) },
        };
      },
      contrast(theme) {
        const variables = getComputedStyle(javaHost.querySelector(".monaco-editor"));
        const root = getComputedStyle(document.documentElement);
        const sample = document.createElement("span");
        document.body.append(sample);
        const channels = color => {
          sample.style.color = color;
          return getComputedStyle(sample).color.match(/[\d.]+/g).map(Number);
        };
        const blend = (front, back) => back.map((value, i) => front[i] * (front[3] ?? 1) + value * (1 - (front[3] ?? 1)));
        const luminance = rgb => rgb.slice(0, 3).reduce((sum, value, index) => {
          const srgb = value / 255;
          return sum + [0.2126, 0.7152, 0.0722][index] * (srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4);
        }, 0);
        const variable = name => variables.getPropertyValue("--vscode-" + name).trim();
        const background = channels(variable("editor-background"));
        const overlays = [
          ["editor", background],
          ["selection", blend(channels(variable("editor-selectionBackground")), background)],
          ["search", blend(channels(variable("editor-findMatchBackground")), background)],
        ];
        for (const kind of ["inserted", "removed"]) {
          const line = blend(channels(variable(`diffEditor-${kind}LineBackground`)), background);
          overlays.push([kind, blend(channels(variable(`diffEditor-${kind}TextBackground`)), line)]);
        }
        const colors = { ...javaPalette(theme) };
        delete colors.bracket;
        for (const kind of ["keyword", "string", "comment", "table", "cte", "column", "alias", "parameter", "function"]) {
          colors["sql-" + kind] = root.getPropertyValue(`--sql-${kind}-color`).trim().slice(1);
        }
        const scores = {};
        for (const [name, bg] of overlays) {
          const b = luminance(bg);
          scores[name] = Object.entries(colors).map(([key, hex]) => {
            const f = luminance(channels("#" + hex));
            return { key, ratio: (Math.max(f, b) + 0.05) / (Math.min(f, b) + 0.05) };
          }).sort((a, b) => a.ratio - b.ratio)[0];
        }
        sample.remove();
        return scores;
      },
      async measure() {
        javaProvider.dispose();
        const rows = [];
        const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const p95 = samples => Math.round(samples.sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]);
        for (const size of [500, 2000, 6000]) {
          const source = Array.from({ length: size }, (_, i) => `int field${i} = ${i}; // 字段`).join("\n");
          const opened = [], edited = [];
          for (let i = 0; i < 20; i++) {
            const start = performance.now();
            javaModel.setValue(source);
            editor.revealLine(1);
            await frame();
            if (!javaHost.querySelector(".view-line")?.textContent.includes("field0")) throw Error("first viewport was not rendered");
            const edit = performance.now();
            opened.push(edit - start);
            javaModel.applyEdits([{ range: new monaco.Range(1, 5, 1, 11), text: "total0" }]);
            await frame();
            if (!javaHost.querySelector(".view-line")?.textContent.includes("total0")) throw Error("the edited line was not rendered");
            edited.push(performance.now() - edit);
          }
          rows.push({ lines: size, firstViewportP95Ms: p95(opened), editP95Ms: p95(edited) });
        }
        return rows;
      },
    };
  });
  for (const theme of ["light", "dark"]) {
    await page.evaluate(theme => window.highlightFixture.theme(theme), theme);
    await page.waitForFunction(theme => {
      const result = window.highlightFixture.read(theme);
      return result.method?.struck && result.constant?.bold && result.xml?.color === result.expected.method
        && result.comment?.color === result.expected.comment
        && result.ctes.length === 2 && result.diffCtes.length === 4
        && [...result.ctes, ...result.diffCtes].every(token => token.color === result.preview);
    }, theme, { timeout: 8000 });
    const rendered = await page.evaluate(theme => window.highlightFixture.read(theme), theme);
    assert.deepEqual(rendered.method, { ...rendered.regularMethod, italic: true, struck: true });
    assert.equal(rendered.method.color, rendered.expected.method);
    const { field, variable } = rendered.expected;
    assert.equal(rendered.constant.color, field);
    assert.deepEqual(rendered.totals.map(token => token.color), [field, variable, field, variable]);
    assert.equal(rendered.comment.color, rendered.expected.comment);
    assert.notEqual(rendered.preview, rendered.table.color);
    assert.equal(rendered.bind.color, rendered.expected.bind);
    const scores = await page.evaluate(theme => window.highlightFixture.contrast(theme), theme);
    for (const [state, score] of Object.entries(scores)) {
      assert.ok(score.ratio >= 4.5, `${theme} ${state} ${score.key}: ${score.ratio.toFixed(2)}:1`);
    }
    await page.screenshot({ path: fileURLToPath(new URL(theme + ".png", output)) });
  }
  console.table(await page.evaluate(() => window.highlightFixture.measure()));
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
