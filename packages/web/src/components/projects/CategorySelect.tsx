import { PROJECT_CATEGORIES, type ProjectCategory } from "@ekatools/shared";

export interface CategorySelectProps<T extends ProjectCategory | "all" = ProjectCategory> {
  value: T;
  onChange: (value: T) => void;
  includeAll?: boolean;
  id?: string;
  label?: string;
  disabled?: boolean;
}

export function CategorySelect<T extends ProjectCategory | "all" = ProjectCategory>({
  value,
  onChange,
  includeAll = false,
  id = "project-category",
  label = "Category",
  disabled = false,
}: CategorySelectProps<T>) {
  return (
    <label className="block" htmlFor={id}>
      <span className="eka-label">{label}</span>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as T)}
        className="eka-select mt-1 w-full"
      >
        {includeAll ? <option value="all">All categories</option> : null}
        {PROJECT_CATEGORIES.map((category) => (
          <option key={category.id} value={category.id}>
            {category.label}
          </option>
        ))}
      </select>
    </label>
  );
}
