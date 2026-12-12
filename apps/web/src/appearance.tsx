import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { institution } from "./institution";

type Appearance = "light" | "dark" | "system";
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
    function apply() {
      document.documentElement.classList.toggle(
        "dark",
        appearance === "dark" || (appearance === "system" && media.matches),
      );
    }
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [appearance]);
  function setAppearance(value: Appearance) {
    try {
      localStorage.setItem(storageKey, value);
    } catch {
      /* The in-memory preference is still usable. */
    }
    update(value);
  }
  return (
    <Theme.Provider value={{ appearance, setAppearance }}>
      {children}
    </Theme.Provider>
  );
}
