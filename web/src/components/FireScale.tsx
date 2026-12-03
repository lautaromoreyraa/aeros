import { useI18n } from "../i18n/I18nContext";
import { EMBER, toCss } from "../util/colorRamp";

const GRADIENT = `linear-gradient(to right, ${EMBER.map((stop) => toCss(stop)).join(", ")})`;

export function FireScale() {
  const { t } = useI18n();
  return (
    <span className="fire-scale">
      <span>{t.terrain.lessFire}</span>
      <span className="fire-scale__bar" style={{ background: GRADIENT }} aria-hidden="true" />
      <span>{t.terrain.moreFire}</span>
    </span>
  );
}
