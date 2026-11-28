import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const rule = (source: string, selector: string) => source.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]+)\\}`))?.[1];

it("紧凑控件白名单使用密度几何令牌，不写死 16–20px 命中区", () => {
  const workspace = css("workspace.css");
  for (const selector of [".wb-nav-btn", ".wb-outline-btn", ".wb-status-svc"]) {
    expect(rule(workspace, selector)).toMatch(/(?:width|height):\s*var\(--h-(?:icon|control)\)/);
  }
  expect(rule(css("operation-feedback.css"), ".wb-read-feedback .ui-button")).toContain("var(--h-icon)");
  expect(rule(css("changed-lines.css"), ".ncf-chg-nav")).toContain("var(--h-icon)");
  const db = css("db-execution.css");
  for (const selector of [".dbx-execution-bar .dbx-btn", ".dbx-execution-primary .dbx-run-action", ".dbx-execution-aux > .dbx-format-menu", ".dbx-connection-detail > summary"]) {
    expect(rule(db, selector)).toMatch(/var\(--h-(?:icon|control)\)/);
  }
});

it("密度令牌满足最小命中区且不放大虚拟行", () => {
  const index = css("index.css");
  const compact = rule(index, 'html[data-ui-density="compact"]')!;
  const comfortable = rule(index, 'html[data-ui-density="comfortable"]')!;
  const root = [...index.matchAll(/:root\s*\{([^}]+)\}/g)].map(match => match[1]).find(body => body.includes("--h-control"))!;
  expect(compact).toContain("--h-icon: 24px");
  expect(compact).toContain("--row-h: 22px");
  expect(root).toContain("--h-icon: 28px");
  expect(root).toContain("--row-h: 26px");
  expect(comfortable).toContain("--h-icon: 32px");
  expect(comfortable).toContain("--row-h: 30px");
});
