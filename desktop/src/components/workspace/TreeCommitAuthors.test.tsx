// @vitest-environment jsdom
import { act, memo } from "react";
import { createRoot } from "react-dom/client";
import type { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import type { SvnFileCommit } from "../../lib/svn";
import { TreeSvnContext } from "./TreeSvnContext";
import { TreeCommitAuthors, useTreeCommitAuthor } from "./TreeCommitAuthors";

const query = vi.hoisted(() => ({ data: undefined as Map<string, SvnFileCommit> | undefined, isError: false }));
vi.mock("@tanstack/react-query", () => ({ useQueries: () => [{ ...query }] }));

it("keeps retained rows unchanged across window updates, while refreshing commit data and failures", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  let renders = 0;
  const scope = { root: "C:/work", host: "svn", user: null, client: {} as QueryClient };
  const svn = { files: new Map(), directories: new Map(), summary: null, commitScope: scope };
  const Row = memo(function Row() { renders++; return <span>{useTreeCommitAuthor("C:/work/A.java")?.author}</span>; });
  const render = () => act(() => root.render(<TreeSvnContext.Provider value={svn}>
    <TreeCommitAuthors dirs={new Set(["C:/work"])}><Row /></TreeCommitAuthors>
  </TreeSvnContext.Provider>));
  try {
    query.data = undefined; query.isError = false; render();
    expect(host.textContent).toBe("…"); const initial = renders;
    render(); render(); expect(renders).toBe(initial);
    query.data = new Map([["c:/work/a.java", { path: "C:/work/A.java", repositoryRoot: "svn", host: "svn", author: "dev", revision: 1, date: null }]]);
    render(); expect(host.textContent).toBe("dev"); expect(renders).toBe(initial + 1);
    render(); expect(renders).toBe(initial + 1);
    query.data = undefined; query.isError = true; render();
    expect(host.textContent).toBe("读取失败"); expect(renders).toBe(initial + 2);
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});
