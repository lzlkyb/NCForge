/** Metadata identifiers are quoted individually; dots and mixed case remain part of the name. */
export function qualifiedDbName(...parts: string[]): string {
  return parts.map(part => `"${part.replace(/"/g, '""')}"`).join(".");
}
