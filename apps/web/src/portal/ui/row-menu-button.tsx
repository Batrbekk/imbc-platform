import type { ButtonHTMLAttributes, Ref } from "react";
import { useTranslations } from "use-intl";

import { Icon } from "./icon";

/** `F.rowMenuButton`: кнопка «⋯» меню строки; само меню — отдельный компонент. Остальные атрибуты (в т. ч. `ref`) — на кнопку. */
export function RowMenuButton({
  name,
  expanded = false,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children" | "aria-expanded"> & {
  name: string;
  expanded?: boolean;
  ref?: Ref<HTMLButtonElement>;
}) {
  const t = useTranslations("portal.ui.rowActions");
  const label = t("forRow", { name });
  return (
    <button
      type="button"
      {...rest}
      className="button button--ghost row-menu-trigger"
      data-row-menu=""
      aria-haspopup="menu"
      aria-expanded={expanded}
      aria-label={label}
      title={label}
    >
      <Icon name="dots-three" />
    </button>
  );
}
