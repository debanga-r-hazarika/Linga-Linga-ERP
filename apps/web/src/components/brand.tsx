import { GraduationCap } from "lucide-react";
import { institution } from "../institution";
import { cn } from "../lib/utils";

export function Brand({
  variant = "light",
  compact = false,
  className,
}: {
  variant?: "light" | "on-dark";
  compact?: boolean;
  className?: string;
}) {
  const isOnDark = variant === "on-dark";
  const hasCustomLogo =
    Boolean(institution.logo) && institution.logo !== "/favicon.svg";

  return (
    <div
      className={cn(
        "sidebar-brand-wrap flex items-center gap-2.5 min-w-0",
        className,
      )}
    >
      <div
        className={cn(
          "rounded-DEFAULT flex items-center justify-center shrink-0 overflow-hidden",
          compact ? "w-7 h-7" : "w-8 h-8",
          isOnDark
            ? "bg-on-primary-container text-primary-container"
            : "bg-primary-container text-on-primary-container",
        )}
      >
        {hasCustomLogo ? (
          <img
            src={institution.logo}
            alt=""
            className="w-full h-full object-contain p-1"
          />
        ) : (
          <GraduationCap
            size={compact ? 16 : 17}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        )}
      </div>
      <div className="brand-text min-w-0">
        <div
          className={cn(
            "text-[13.5px] leading-tight font-semibold truncate",
            isOnDark ? "text-on-primary-container" : "text-foreground",
          )}
        >
          {institution.name}
        </div>
        <div
          className={cn(
            "text-[10px] leading-3.5 font-semibold uppercase tracking-[0.06em] truncate",
            isOnDark ? "text-on-primary-container/80" : "text-muted-foreground",
          )}
        >
          {institution.productName}
        </div>
      </div>
    </div>
  );
}
