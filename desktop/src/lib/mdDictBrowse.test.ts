// @vitest-environment jsdom
import { expect, it } from "vitest";
import offlineScript from "../../src-tauri/src/md_dict/offline_dictionary.js?raw";

it("standalone dictionary filters by class or field and reveals a referenced table", () => {
  document.body.innerHTML = [
    '<input type="search" id="dictionary-search"><p id="dictionary-empty" hidden></p>',
    '<details id="table-1"><summary>采购订单</summary><code>nc.vo.ArrivalVO</code>',
    '<a href="#table-2">查看引用</a></details>',
    '<details id="table-2"><summary>供应商</summary><code>PK_SUPPLIER</code></details>',
  ].join("");
  new Function(offlineScript)();
  const search = document.querySelector<HTMLInputElement>("#dictionary-search")!;
  const first = document.querySelector<HTMLDetailsElement>("#table-1")!;
  const second = document.querySelector<HTMLDetailsElement>("#table-2")!;
  const empty = document.getElementById("dictionary-empty")!;
  const filter = (keyword: string) => {
    search.value = keyword;
    search.dispatchEvent(new Event("input", { bubbles: true }));
  };

  filter("arrivalvo");
  expect(first.open).toBe(true);
  expect(second.hidden).toBe(true);
  first.querySelector("a")!.click();
  expect(search.value).toBe("");
  expect(second.hidden).toBe(false);
  expect(second.open).toBe(true);

  filter("pk_supplier");
  expect(first.hidden).toBe(true);
  expect(second.hidden).toBe(false);
  filter("不存在");
  expect(empty.hidden).toBe(false);
});
