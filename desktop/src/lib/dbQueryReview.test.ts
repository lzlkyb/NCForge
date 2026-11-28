// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("./tauri", () => ({ invoke }));
vi.mock("./sqlModels", () => ({ disposeSqlModel: vi.fn() }));
vi.mock("./dbConfirm", () => ({ ensureConnected: vi.fn(async () => true), ask: vi.fn(async () => true) }));

import type { DbConn } from "./dbApi";
import { openQueryReview, runStatements } from "./dbActions";
import { queryReviewTarget } from "./dbQueryReview";
import { clearCompletedOperations } from "./operations";
import { __resetDbForTest, changeSchema, closeTab, connect, restoreClosedTab, setConns, sqlTabOf } from "./dbStore";

const conn: DbConn = {
  id: "review", name: "测试", env: "test", source: "manual", url: "jdbc:oracle:thin:@review.invalid/test",
  user: "APP", engine: "java", propDs: null, autoCommit: false, note: "", hasPassword: true,
};
const sql = "select id from po_arriveorder";
const statement = { text: sql, startLine: 1 };
const readStatements = () => invoke.mock.calls.filter(([command]) => command === "db_exec_result" || command === "db_exec_bound");

beforeEach(async () => {
  __resetDbForTest();
  clearCompletedOperations();
  setConns([conn]);
  invoke.mockReset().mockImplementation(async (command, args) => {
    if (command === "db_connect") return { url: conn.url, user: "APP", schema: "APP", autoCommit: false };
    if (command === "db_meta" && args.kind === "schemas") return { current: "APP", schemas: ["APP", "OTHER"] };
    if (command === "db_meta" && args.kind === "tables") return { tables: [] };
    if (command === "db_meta" && args.kind === "ncNames") return { names: {} };
    if (command === "db_slot_acquire") return { slot: "1" };
    return {};
  });
  await connect(conn.id);
});

it("keeps the reviewed target on a restored draft and blocks a changed connection", async () => {
  const target = queryReviewTarget(conn, "APP");
  const id = (await openQueryReview({ target, sql }))!;
  expect(readStatements()).toHaveLength(0);
  closeTab(id);
  expect(restoreClosedTab()).toBe(id);
  expect(sqlTabOf(id)?.review?.target).toEqual(target);
  setConns([{ ...conn, url: "jdbc:oracle:thin:@different.invalid/test" }]);
  await runStatements(id, [statement]);
  expect(readStatements()).toHaveLength(0);
  await expect(openQueryReview({ target, sql })).rejects.toThrow("连接或 schema 已变化");
});

it("does not dispatch a reviewed statement if a schema change starts while its session is being acquired", async () => {
  const id = (await openQueryReview({ target: queryReviewTarget(conn, "APP"), sql }))!;
  const previous = invoke.getMockImplementation()!;
  let slotReady!: () => void;
  let schemaReady!: () => void;
  let signalSlot!: () => void;
  let signalSchema!: () => void;
  const waitingForSlot = new Promise<void>(resolve => { signalSlot = resolve; });
  const switchingSchema = new Promise<void>(resolve => { signalSchema = resolve; });
  invoke.mockImplementation((command, args) => {
    if (command === "db_slot_acquire") return new Promise(resolve => { slotReady = () => resolve({ slot: "1" }); signalSlot(); });
    if (command === "db_set_schema") return new Promise(resolve => { schemaReady = () => resolve({ schema: "OTHER" }); signalSchema(); });
    return previous(command, args);
  });
  const run = runStatements(id, [statement]);
  await waitingForSlot;
  const schema = changeSchema(conn.id, "OTHER");
  await switchingSchema;
  slotReady();
  await run;
  expect(readStatements()).toHaveLength(0);
  schemaReady();
  await schema;
});
