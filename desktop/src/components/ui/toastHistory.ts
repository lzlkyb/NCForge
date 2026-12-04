import { createContext, useContext } from "react";
import type { ToastRecord } from "./toastModel";

export interface ToastHistoryValue {
  records: ToastRecord[];
  overflow: number;
  dismiss: (id: number) => void;
  dismissAll: () => void;
  clearHistory: () => void;
}
export const ToastHistoryContext = createContext<ToastHistoryValue>({
  records: [], overflow: 0, dismiss: () => {}, dismissAll: () => {}, clearHistory: () => {},
});
/** 历史只挂在现有任务入口，收起浮层不丢失唯一的错误信息。 */
export const useToastHistory = () => useContext(ToastHistoryContext);
