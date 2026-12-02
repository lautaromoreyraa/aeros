import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Unit } from "./api/types";
import { useAreaSelection } from "./hooks/useAreaSelection";
import { useEarlyWarning, useForecast } from "./hooks/useOutlook";
import { useRegion } from "./hooks/useRegion";
import { useTheme } from "./hooks/useTheme";
import { AppShell, type Section } from "./layout/AppShell";
import { AlertInboxPage } from "./pages/AlertInboxPage";
import { EarlyWarningPage } from "./pages/EarlyWarningPage";
import { ExplorerPage } from "./pages/ExplorerPage";
import { ForecastPage } from "./pages/ForecastPage";
import { LandingPage } from "./pages/LandingPage";
import { PastFiresPage } from "./pages/PastFiresPage";
import { TerrainPage } from "./pages/TerrainPage";
import { alertDecision } from "./util/earlyWarning";

const DASHBOARD_HASH = "#dashboard";
const onDashboardUrl = () => window.location.hash === DASHBOARD_HASH;
const INBOX_HASH = "#inbox";
const onInboxUrl = () => window.location.hash === INBOX_HASH;

export default function App() {
  const [unit, setUnit] = useState<Unit>("hotspots");
  const { state, retry, showLocality, showAlert } = useRegion(unit);
  const { resolved } = useTheme();
  const [section, setSection] = useState<Section>("calendar");
  const selection = useAreaSelection();
  const warning = useEarlyWarning();
  const forecast = useForecast();
  const report = warning.state.status === "ready" ? warning.state.data : null;
  const placeCell = state.data?.placeCell;
  const placeReport = useMemo(() => {
    if (!report || !placeCell) return report;
    const cells = report.cells.filter((cell) => cell.cell === placeCell);
    return cells.length === report.cells.length && cells.length > 0
      ? report
      : { ...report, region: null, cells };
  }, [report, placeCell]);
  const decision = useMemo(() => alertDecision(placeReport), [placeReport]);
  const [onInbox, setOnInbox] = useState(onInboxUrl);
  const [onLanding, setOnLanding] = useState(() => !onDashboardUrl());
  const alertId = onLanding ? null : (alertDecision(report).cells[0]?.cell ?? null);
  useEffect(() => {
    showAlert(alertId);
  }, [alertId, showAlert]);
  const [dashboardMounted, setDashboardMounted] = useState(onDashboardUrl);

  const landingRef = useRef(onLanding);
  landingRef.current = onLanding;
  useEffect(() => {
    const onPop = () => {
      setOnInbox(onInboxUrl());
      const dashboard = onDashboardUrl();
      if (landingRef.current === !dashboard) return;
      setOnLanding(!dashboard);
      if (dashboard) setDashboardMounted(true);
      window.scrollTo(0, 0);
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("hashchange", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("hashchange", onPop);
    };
  }, []);

  const enterDashboard = useCallback(() => {
    window.history.pushState({ fromLanding: true }, "", DASHBOARD_HASH);
    setOnLanding(false);
    setDashboardMounted(true);
    window.scrollTo(0, 0);
  }, []);

  const showLanding = useCallback(() => {
    if (window.history.state?.fromLanding) window.history.back();
    else {
      window.history.pushState(null, "", window.location.pathname + window.location.search);
      setOnLanding(true);
      window.scrollTo(0, 0);
    }
  }, []);

  const leaveInbox = useCallback((section?: string) => {
    window.history.pushState(null, "", window.location.pathname + window.location.search);
    setOnInbox(false);
    setOnLanding(true);
    window.scrollTo(0, 0);
    if (section) {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => document.getElementById(section)?.scrollIntoView({ block: "start" })),
      );
    }
  }, []);

  if (onInbox) return <AlertInboxPage onBack={leaveInbox} />;

  return (
    <>
      {onLanding && <LandingPage region={state.data} warning={warning.state} onEnter={enterDashboard} />}
      {dashboardMounted && (
        <div hidden={onLanding} inert={onLanding || undefined}>
          <AppShell
            section={section}
            onSectionChange={setSection}
            alerting={decision.active}
            onShowLanding={showLanding}
          >
            {!state.data && state.status === "loading" && <p className="status">Loading the burning calendar…</p>}
            {state.status === "error" && (
              <div className="status" role="alert">
                <p>The data could not be loaded: {state.message}</p>
                <button type="button" className="button" onClick={retry}>
                  Try again
                </button>
              </div>
            )}
            {state.data && (
              <div hidden={section !== "calendar"}>
                <ExplorerPage
                  region={state.data}
                  theme={resolved}
                  unit={unit}
                  onUnitChange={setUnit}
                  selection={selection}
                  onLocality={showLocality}
                />
              </div>
            )}
            {state.data && section === "terrain" && (
              <TerrainPage
                region={state.data}
                unit={unit}
                onUnitChange={setUnit}
                earlyWarning={placeReport}
                alertDecision={decision}
              />
            )}
            {state.data && section === "warning" && (
              <EarlyWarningPage
                state={
                  placeCell && warning.state.status === "ready" && placeReport
                    ? { ...warning.state, data: placeReport }
                    : warning.state
                }
                onRetry={warning.retry}
                region={state.data}
                theme={resolved}
              />
            )}
            {state.data && section === "forecast" && (
              <ForecastPage
                state={forecast.state}
                onRetry={forecast.retry}
                region={state.data}
                theme={resolved}
                selection={selection}
              />
            )}
            {section === "past" && <PastFiresPage />}
          </AppShell>
        </div>
      )}
    </>
  );
}
