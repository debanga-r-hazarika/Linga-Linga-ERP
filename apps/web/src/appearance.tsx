import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { institution } from "./institution";

export type Appearance = "light" | "dark" | "system";
const storageKey = "great-erp.appearance";

function initial(): Appearance {
  try {
    const value = localStorage.getItem(storageKey);
    if (value === "light" || value === "dark" || value === "system")
      return value;
  } catch {
    /* Preferences may be unavailable in private browsing. */
  }
  return institution.appearance;
}

const Theme = createContext({
  appearance: "light" as Appearance,
  setAppearance: (_value: Appearance) => {
    void _value;
  },
});

export const useAppearance = () => useContext(Theme);

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [appearance, update] = useState(initial);

  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const root = document.documentElement;
    const appliedKeys: string[] = [];

    function applyOverrides(isDark: boolean) {
      for (const key of appliedKeys.splice(0)) {
        root.style.removeProperty(key);
      }
      const overrides = isDark
        ? institution.themeOverrides.dark
        : institution.themeOverrides.light;
      if (!overrides) return;
      for (const [key, value] of Object.entries(overrides)) {
        if (typeof value === "string" && value) {
          root.style.setProperty(key, value);
          appliedKeys.push(key);
        }
      }
    }

    function apply() {
      const isDark =
        appearance === "dark" || (appearance === "system" && media.matches);
      root.classList.toggle("dark", isDark);
      applyOverrides(isDark);
    }

    apply();
    media.addEventListener("change", apply);
    return () => {
      media.removeEventListener("change", apply);
      for (const key of appliedKeys) {
        root.style.removeProperty(key);
      }
    };
  }, [appearance]);

  useEffect(() => {
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon && institution.favicon) {
      icon.href = institution.favicon;
    }
  }, []);

  const setAppearance = useCallback((value: Appearance) => {
    try {
      localStorage.setItem(storageKey, value);
    } catch {
      /* The in-memory preference is still usable. */
    }
    update(value);
  }, []);

  const contextValue = useMemo(
    () => ({ appearance, setAppearance }),
    [appearance, setAppearance],
  );

  return <Theme.Provider value={contextValue}>{children}</Theme.Provider>;
}
