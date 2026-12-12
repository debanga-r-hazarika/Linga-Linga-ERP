import type { ReactNode } from "react";
import { Brand } from "../components/brand";
import { institution } from "../institution";

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-layout">
      <aside className="auth-brand">
        <Brand />
        <div className="arch-grid" aria-hidden="true">
          <div />
          <div />
          <div />
          <div />
          <div />
        </div>
        <div className="brand-message">
          <span className="brand-rule" />
          <p>
            University
            <br />
            management
          </p>
        </div>
      </aside>
      <main className="auth-main">
        <div className="auth-mobile-brand">
          <Brand />
        </div>
        <div className="auth-form-panel">{children}</div>
        <footer className="auth-footer">
          <span>{institution.name}</span>
          <span>The Great ERP</span>
        </footer>
      </main>
    </div>
  );
}
