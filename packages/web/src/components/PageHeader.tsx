import type { ReactNode } from "react";

/** The one header every page uses: its name, and a short count or action on the right. */
export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="mb-4 flex min-h-8 items-center justify-between gap-3">
      <h1 className="font-heading text-xl leading-tight font-semibold tracking-tight">{title}</h1>
      {children && <div className="flex items-center gap-2 text-sm text-muted-foreground">{children}</div>}
    </header>
  );
}
