import { DB_PAGE_SIZES } from "../../lib/dbPageSize";

export function ResultPageSize({ size, label, disabled, onChange }: {
  size: number; label: string; disabled?: boolean; onChange: (size: number) => void;
}) {
  const sizes = DB_PAGE_SIZES.includes(size) ? DB_PAGE_SIZES : [...DB_PAGE_SIZES, size].sort((a, b) => a - b);
  return <label className="dbx-page-size">
    {label}
    <select aria-label={`${label}行数`} value={size} disabled={disabled} onChange={event => onChange(Number(event.target.value))}>
      {sizes.map(value => <option key={value} value={value}>{value} 行</option>)}
    </select>
  </label>;
}
