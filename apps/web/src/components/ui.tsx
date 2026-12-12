import { AlertCircle, Eye, EyeOff, LoaderCircle } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { cn } from "../lib/utils";

export function Button({
  className,
  variant = "secondary",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "quiet";
}) {
  return (
    <button
      type="button"
      className={cn("button", "button-" + variant, className)}
      {...props}
    />
  );
}
export function Feedback({
  children,
  tone = "error",
}: {
  children: ReactNode;
  tone?: "error" | "info" | "success";
}) {
  return (
    <div
      className={"feedback feedback-" + tone}
      role={tone === "error" ? "alert" : "status"}
    >
      {tone === "error" && <AlertCircle size={16} aria-hidden="true" />}
      <div>{children}</div>
    </div>
  );
}
export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <LoaderCircle className="spinner" size={18} aria-hidden="true" />
      {label}
    </div>
  );
}
export function Field({
  label,
  hint,
  error,
  className,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: string;
  error?: string;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const isPassword = input.type === "password";
  return (
    <div className={cn("field", className)}>
      <label htmlFor={id}>{label}</label>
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
              <EyeOff size={17} aria-hidden="true" />
            ) : (
              <Eye size={17} aria-hidden="true" />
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
}: {
  name: string;
  large?: boolean;
}) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => [...part][0])
    .join("")
    .toLocaleUpperCase();
  return (
    <span aria-hidden="true" className={cn("avatar", large && "avatar-large")}>
      {initials}
    </span>
  );
}
export function PageHeader({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <header className="page-heading">
      <h1>{title}</h1>
      <p>{description}</p>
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
