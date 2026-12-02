import { useEffect, useRef } from "react";

export function useHeightVariable<T extends HTMLElement>(variable: string) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const element = ref.current;
    const host = element?.parentElement;
    if (!element || !host) return;
    const observer = new ResizeObserver(() => {
      host.style.setProperty(variable, `${Math.round(element.getBoundingClientRect().height)}px`);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      host.style.removeProperty(variable);
    };
  }, [variable]);
  return ref;
}
