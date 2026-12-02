import { useEffect } from "react";

const STORAGE_KEY = "aeros-theme";

export function useTheme() {
  useEffect(() => {
    document.documentElement.removeAttribute("data-theme");
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      return;
    }
  }, []);
  return { resolved: "dark" as const };
}
