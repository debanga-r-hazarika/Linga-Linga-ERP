import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  LoaderCircle,
} from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { cn } from "../lib/utils";

export function Button({
  className,
  variant = "secondary",
  size = "md",
  fullWidth = false,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "quiet";
  size?: "sm" | "md" | "lg";
  fullWidth?: boolean;
}) {
  return (
    <button
      type="button"
      className={cn(
        "button",
        "button-" + variant,
        size !== "md" && "button-" + size,
        fullWidth && "w-full",
        className,
      )}
      {...props}
    />
  );
}

export function IconButton({
  className,
  variant = "secondary",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  "aria-label": string;
  variant?: "secondary" | "quiet";
}) {
  return (
    <button
      type="button"
      className={cn("icon-button", "icon-button-" + variant, className)}
      {...props}
    />
  );
}

export function Badge({
  children,
  variant = "neutral",
  dot = false,
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & {
  variant?: "status" | "neutral" | "danger" | "warning" | "info" | "numeric";
  dot?: boolean;
}) {
  const styles: Record<NonNullable<typeof variant>, string> = {
    status: "bg-secondary-container text-on-secondary-container",
    neutral:
      "bg-surface-container-low text-on-surface-variant border border-border",
    danger: "bg-danger-surface text-danger-text",
    warning: "bg-warning-surface text-warning-text",
    info: "bg-info-surface text-info-text",
    numeric: "bg-primary-container text-on-primary-container tabular-nums",
  };
  const dotColors: Record<NonNullable<typeof variant>, string> = {
    status: "bg-secondary-brand",
    neutral: "bg-on-surface-variant",
    danger: "bg-danger-text",
    warning: "bg-warning-text",
    info: "bg-info-text",
    numeric: "bg-on-primary-container",
  };
  return (
    <span
      className={cn(
        "inline-flex items-center justify-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] leading-4 font-semibold tracking-[0.02em] whitespace-nowrap",
        styles[variant],
        className,
      )}
      {...props}
    >
      {dot && (
        <span
          className={cn(
            "w-1.5 h-1.5 rounded-full shrink-0",
            dotColors[variant],
          )}
          aria-hidden="true"
        />
      )}
      {children}
    </span>
  );
}

export function Card({
  children,
  variant = "elevated",
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  variant?: "elevated" | "interactive" | "inset";
}) {
  const variants = {
    elevated: "bg-card border border-border rounded-md",
    interactive:
      "bg-card border border-border rounded-md transition-colors duration-120 ease-out hover:border-primary",
    inset: "bg-surface-container-low border border-border rounded-DEFAULT",
  };
  return (
    <div className={cn(variants[variant], className)} {...props}>
      {children}
    </div>
  );
}

export function Feedback({
  children,
  tone = "error",
  className,
}: {
  children: ReactNode;
  tone?: "error" | "info" | "success" | "warning";
  className?: string;
}) {
  const Icon =
    tone === "error"
      ? AlertCircle
      : tone === "success"
        ? CheckCircle2
        : tone === "warning"
          ? AlertTriangle
          : Info;
  return (
    <div
      className={cn("feedback", "feedback-" + tone, className)}
      role={tone === "error" ? "alert" : "status"}
    >
      <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <LoaderCircle className="spinner" size={18} aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "rounded-DEFAULT bg-surface-container animate-pulse",
        className,
      )}
    />
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "bg-surface-container-low border border-border rounded-md p-6 flex flex-col items-center text-center gap-2",
        className,
      )}
    >
      {icon && (
        <div className="w-10 h-10 rounded-DEFAULT bg-card border border-border text-primary flex items-center justify-center mb-1">
          {icon}
        </div>
      )}
      <h3 className="text-[16px] leading-6 font-semibold text-foreground">
        {title}
      </h3>
      {description && (
        <p className="text-[13px] leading-[19px] text-muted-foreground max-w-prose">
          {description}
        </p>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function Field({
  label,
  hint,
  error,
  labelAction,
  className,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: string;
  error?: string;
  labelAction?: ReactNode;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const isPassword = input.type === "password";
  return (
    <div className={cn("field", className)}>
      <div className="field-label-row">
        <label htmlFor={id}>{label}</label>
        {labelAction}
      </div>
      <div className={cn("input-wrap", isPassword && "with-toggle")}>
        <input
          {...input}
          id={id}
          type={isPassword && visible ? "text" : input.type}
          aria-invalid={error ? true : undefined}
          aria-describedby={
            error ? id + "-error" : hint ? id + "-hint" : undefined
          }
        />
        {isPassword && (
          <button
            type="button"
            className="icon-button reveal"
            aria-label={(visible ? "Hide " : "Show ") + label.toLowerCase()}
            onClick={() => setVisible(!visible)}
          >
            {visible ? (
              <EyeOff size={15} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Eye size={15} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        )}
      </div>
      {error ? (
        <small className="field-error" id={id + "-error"}>
          {error}
        </small>
      ) : (
        hint && <small id={id + "-hint"}>{hint}</small>
      )}
    </div>
  );
}

export function Avatar({
  name,
  large = false,
  size,
  className,
}: {
  name: string;
  large?: boolean;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => [...part][0])
    .join("")
    .toLocaleUpperCase();
  const resolved = size ?? (large ? "lg" : "md");
  return (
    <span
      aria-hidden="true"
      data-initials={initials}
      className={cn(
        "avatar",
        resolved === "sm" && "avatar-sm",
        resolved === "lg" && "avatar-large",
        className,
      )}
    />
  );
}

export function PageHeader({
  title,
  description,
  eyebrow,
  actions,
}: {
  title: string;
  description: string;
  eyebrow?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="page-heading flex flex-wrap items-end justify-between gap-4">
      <div>
        {eyebrow && (
          <p className="text-[11px] leading-4 font-semibold uppercase tracking-[0.06em] text-primary mb-1">
            {eyebrow}
          </p>
        )}
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      )}
    </header>
  );
}

export function Dialog({
  title,
  children,
  onClose,
  className,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          const box = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < box.left ||
            event.clientX > box.right ||
            event.clientY < box.top ||
            event.clientY > box.bottom
          )
            onClose();
        }
      }}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
  );
}
