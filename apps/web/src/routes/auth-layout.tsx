import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { Brand } from "../components/brand";
import { institution } from "../institution";
import { useMediaQuery } from "../lib/use-media-query";

export function AuthLayout({ children }: { children: ReactNode }) {
  const hasWebsite = Boolean(institution.websiteUrl);
  const isDesktop = useMediaQuery("(min-width: 1024px)");

  return (
    <div className="min-h-svh grid grid-cols-1 lg:grid-cols-12 bg-surface text-foreground">
      {/* Desktop Left Institutional Brand Panel */}
      <aside className="hidden lg:flex lg:col-span-5 bg-primary-container text-on-primary-container p-7 flex-col justify-between relative overflow-hidden">
        {isDesktop && institution.emblem && (
          <div
            className="absolute inset-0 flex items-center justify-center pointer-events-none"
            aria-hidden="true"
          >
            <img
              src={institution.emblem}
              alt=""
              decoding="async"
              className="w-64 h-64 object-contain opacity-15 brightness-0 invert select-none"
            />
          </div>
        )}
        <svg
          className="absolute -right-20 -bottom-20 w-80 h-80 text-on-primary-container opacity-10 pointer-events-none"
          viewBox="0 0 400 400"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M80 400V180C80 113.726 133.726 60 200 60C266.274 60 320 113.726 320 180V400"
            stroke="currentColor"
            strokeWidth="2"
          />
          <path
            d="M110 400V190C110 140.294 150.294 100 200 100C249.706 100 290 140.294 290 190V400"
            stroke="currentColor"
            strokeWidth="2"
          />
          <path
            d="M140 400V200C140 166.863 166.863 140 200 140C233.137 140 260 166.863 260 200V400"
            stroke="currentColor"
            strokeWidth="2"
          />
        </svg>

        <div className="relative z-10">
          <Brand variant="on-dark" />
        </div>
      </aside>

      {/* Right / Mobile Authentication Surface */}
      <div className="lg:col-span-7 flex flex-col justify-between min-h-svh min-w-0 bg-surface">
        {/* Mobile Top Brand Header */}
        <header className="lg:hidden bg-primary-container text-on-primary-container px-4 py-4 relative overflow-hidden">
          {!isDesktop && institution.emblem && (
            <div
              className="absolute inset-0 flex items-center justify-center pointer-events-none"
              aria-hidden="true"
            >
              <img
                src={institution.emblem}
                alt=""
                decoding="async"
                className="w-28 h-28 object-contain opacity-15 brightness-0 invert select-none"
              />
            </div>
          )}
          <div className="relative z-10 flex items-center justify-between gap-3">
            <Brand variant="on-dark" compact />
            {hasWebsite && (
              <a
                href={institution.websiteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="button button-secondary button-sm shrink-0"
              >
                <span>Website</span>
                <ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />
              </a>
            )}
          </div>
        </header>

        {/* Desktop Optional Top Action Bar */}
        <div className="hidden lg:flex items-center justify-between px-7 pt-6 min-h-[32px]">
          {hasWebsite ? (
            <a
              href={institution.websiteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="button button-secondary button-sm"
            >
              <span>Visit University Website</span>
              <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
            </a>
          ) : null}
        </div>

        <main className="flex-1 w-full max-w-[408px] mx-auto px-4 py-5 sm:px-5 lg:py-6 flex flex-col justify-center">
          <div className="bg-card border border-border rounded-md p-5 sm:p-6 flex flex-col gap-4">
            {children}
          </div>
        </main>

        <footer className="px-4 py-3.5 lg:px-7 border-t border-border flex items-center justify-between gap-4 text-muted-foreground">
          <span className="text-[12px] leading-4">{institution.name}</span>
          <span className="text-[10.5px] leading-4 font-semibold uppercase tracking-[0.05em]">
            {institution.productName}
          </span>
        </footer>
      </div>
    </div>
  );
}
