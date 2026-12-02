import { useI18n } from "../i18n/I18nContext";
import { GLOBAL_PRESETS, type GlobalPreset } from "../util/globalRegions";

interface Props {
  activeId?: string | null;
  onSelect: (preset: GlobalPreset) => void;
  resolution?: number;
  visibleCount?: number;
}

export function GlobalNavigator({ activeId, onSelect, resolution, visibleCount }: Props) {
  const { lang } = useI18n();

  return (
    <div className="global-nav" role="region" aria-label={lang === "es" ? "Navegación global" : "Global navigation"}>
      <div className="global-nav__presets">
        {GLOBAL_PRESETS.map((preset) => {
          const active = activeId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              className={active ? "global-nav__pill is-active" : "global-nav__pill"}
              aria-pressed={active}
              onClick={() => onSelect(preset)}
            >
              {lang === "es" ? preset.labelEs : preset.labelEn}
              {preset.harmonized && <span className="global-nav__badge" title={lang === "es" ? "Archivo armonizado" : "Harmonized archive"} />}
            </button>
          );
        })}
      </div>
      {resolution !== undefined && visibleCount !== undefined && (
        <span className="global-nav__meta">
          H3 r{resolution} · {visibleCount} {lang === "es" ? "celdas" : "cells"}
        </span>
      )}
    </div>
  );
}
