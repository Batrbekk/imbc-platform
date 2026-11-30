import type { ReactNode } from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Icon } from "./icon";

/**
 * Раскрывающийся блок портала на shadcn Collapsible (Base UI) вместо нативного `<details>`: карточка с рамкой,
 * кнопка во всю ширину со стрелкой, которая поворачивается при открытии. Содержимое монтируется при открытии,
 * поэтому ленивые запросы внутри (история файлов, решения IMBC) уходят только после раскрытия.
 */
export function Disclosure({
  title,
  children,
  open,
  defaultOpen,
  onOpenChange,
  keepMounted,
  className,
}: {
  title: ReactNode;
  children: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Оставить закрытое содержимое в DOM (скрытым), например ссылки-счётчики обзора. */
  keepMounted?: boolean;
  className?: string;
}) {
  return (
    <Collapsible
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}
      className={`portal-disclosure rounded-lg border border-border bg-white${className ? ` ${className}` : ""}`}
    >
      <CollapsibleTrigger className="group/disclosure flex w-full min-h-11 items-center justify-between gap-3 rounded-[inherit] px-4 py-3 text-start text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
        <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
        <Icon
          name="caret-down"
          className="shrink-0 text-[16px] text-slate-500 transition-transform group-data-[panel-open]/disclosure:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent keepMounted={keepMounted} className="border-t border-border px-4 pt-3 pb-4">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
