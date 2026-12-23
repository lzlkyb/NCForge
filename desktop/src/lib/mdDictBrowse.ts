import { invoke } from "./tauri";
import type { ExportOut } from "./mdDict";
import type { MdLookupExportDoc, MdLookupPage, MdLookupTable } from "./bindings.generated";

export type { MdLookupField, MdLookupReference, MdLookupTable } from "./bindings.generated";
export type DictMode = "lookup" | "offline" | "document";
export type LookupExportFormat = "csv" | "html";

export const LOOKUP_KEYWORD_LIMIT = 128;
export const LOOKUP_CAPTURE_LIMIT = 100;

export function lookupTables(id: string, schema: string | null, keyword: string, offset: number) {
  return invoke<MdLookupPage>("nc_md_lookup", { id, schema, keyword, offset });
}

export function lookupTable(id: string, schema: string | null, name: string) {
  return invoke<MdLookupTable>("nc_md_lookup_table", { id, schema, name });
}

export function exportLookup(doc: MdLookupExportDoc, format: LookupExportFormat) {
  return invoke<ExportOut>("nc_md_lookup_export", { doc, format });
}

export function captureLookupTable(tables: MdLookupTable[], table: MdLookupTable): MdLookupTable[] {
  // A snapshot has one schema. Keep the most recently viewed tables when the limit is reached.
  const sameSchema = tables[0]?.schema === table.schema ? tables : [];
  if (sameSchema[sameSchema.length - 1] === table) return sameSchema;
  return [...sameSchema.filter((row) => row.name !== table.name), table].slice(-LOOKUP_CAPTURE_LIMIT);
}

export function offlineMatches(table: MdLookupTable, keyword: string): boolean {
  if (!keyword) return true;
  const texts = [
    table.name, table.displayName, table.metadataId, table.resid,
    ...table.classes.flatMap((entry) => [entry.id, entry.name, entry.fullName]),
    ...table.fields.flatMap((field) => [field.name, field.displayName, field.type]),
  ];
  return texts.some((text) => text.toLowerCase().includes(keyword));
}
