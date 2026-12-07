import { useLayoutEffect, useState, type RefObject } from "react";
import type { ResultGridApi } from "../components/db/gridEdit";
import type { ColumnMeta } from "../lib/dbApi";
import type { GridLayout } from "../lib/dbResultTools";

/** Reveal a reviewed change even when the user has filtered its row or hidden its column. */
export function useResultReviewLocation({ order, visible, columns, layout, pending, clearView, setLayoutOnly, gridApi }: {
  order: number[]; visible: number[]; columns: ColumnMeta[]; layout: GridLayout; pending: boolean;
  clearView: () => void; setLayoutOnly: (layout: GridLayout) => void; gridApi: RefObject<ResultGridApi | null>;
}) {
  const [location, setLocation] = useState<{ r: number; c: number } | null>(null);
  useLayoutEffect(() => {
    if (!location || pending) return;
    const r = order.indexOf(location.r), c = visible.indexOf(location.c);
    if (r < 0 || c < 0) return;
    gridApi.current?.goTo?.(r, c);
    setLocation(null);
  }, [location, order, visible, pending, gridApi]);
  return (r: number, c: number) => {
    if (!order.includes(r)) clearView();
    if (!visible.includes(c)) setLayoutOnly({ ...layout, hidden: layout.hidden.filter(name => name !== columns[c]?.name) });
    setLocation({ r, c });
  };
}
