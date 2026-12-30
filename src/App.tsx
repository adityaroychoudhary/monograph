import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./App.css";

const UsageChart = lazy(() => import("./UsageChart"));

type Group = "personal" | "work" | "unassigned";
type FontScale = "small" | "default" | "large";
interface AppRow { name: string; grp: Group; tracked: boolean; total_secs: number }
interface ImportSummary { apps: number; sessions: number }
const fmt = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m` : `${s % 60}s`;
};
const initials = (name: string) => name.replace(/\.desktop$/i, "").split(/[\s._-]+/).filter(Boolean).slice(0, 2).map(x => x[0]).join("").toUpperCase() || "A";

export default function App() {
  const [apps, setApps] = useState<AppRow[]>([]);
  const [autostart, setAutostart] = useState(false);
  const [fontScale, setFontScale] = useState<FontScale>(() => (localStorage.getItem("monograph-font-scale") as FontScale) || "default");
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupNotice, setBackupNotice] = useState("");
  const backupInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "tracked" | Group>("all");
  const load = () => invoke<AppRow[]>("list_apps").then(setApps);
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, []);
  useEffect(() => { invoke<boolean>("get_autostart").then(setAutostart); }, []);
  const assign = async (name: string, grp: Group) => { await invoke("set_group", { name, grp }); load(); };
  const toggleTracked = async (name: string, tracked: boolean) => { await invoke("set_tracked", { name, tracked }); load(); };
  const toggleAutostart = async (enabled: boolean) => { await invoke("set_autostart", { enabled }); setAutostart(enabled); };
  const updateFontScale = (scale: FontScale) => { setFontScale(scale); localStorage.setItem("monograph-font-scale", scale); };
  const exportBackup = async () => {
    setBackupBusy(true);
    setBackupNotice("");
    try {
      const path = await invoke<string>("export_database");
      setBackupNotice(`Saved ${path.split(/[\\/]/).pop()}`);
    } catch (error) {
      setBackupNotice(`Export failed: ${String(error)}`);
    } finally {
      setBackupBusy(false);
    }
  };
  const importBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.name === "tracker.db") {
      setBackupNotice("Export a Monograph backup first, then import that backup here.");
      return;
    }
    setBackupBusy(true);
    setBackupNotice("");
    try {
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      const summary = await invoke<ImportSummary>("import_database", { data: bytes });
      await load();
      setBackupNotice(`Imported ${summary.sessions} sessions from ${summary.apps} apps.`);
    } catch (error) {
      setBackupNotice(`Import failed: ${String(error)}`);
    } finally {
      setBackupBusy(false);
    }
  };
  const totals = useMemo(() => apps.reduce((acc, app) => {
    if (app.tracked) { acc.tracked++; acc.seconds += app.total_secs; if (app.grp === "work") acc.work += app.total_secs; if (app.grp === "personal") acc.personal += app.total_secs; }
    return acc;
  }, { tracked: 0, seconds: 0, work: 0, personal: 0 }), [apps]);
  const visible = apps.filter(a => a.name.toLowerCase().includes(query.toLowerCase()) &&
    (filter === "all" || (filter === "tracked" ? a.tracked : a.grp === filter)));
  return <div className="dashboard-layout" data-font-scale={fontScale}>
    <aside className="sidebar">
      <a className="brand" href="#top"><span className="brand-mark">m</span><span>monograph<small>TIME, WELL SPENT</small></span></a>
      <div className="side-label">WORKSPACE</div>
      <a className="nav-item current" href="#top"><span className="nav-icon">◫</span>Overview</a>
      <a className="nav-item" href="#apps"><span className="nav-icon">▦</span>Applications<span className="nav-count">{apps.length}</span></a>
      <div className="side-label side-label-spaced">YOUR GROUPS</div>
      <div className="nav-item group-nav"><i className="nav-group-dot work-dot"/>Work<span>{fmt(totals.work)}</span></div>
      <div className="nav-item group-nav"><i className="nav-group-dot personal-dot"/>Personal<span>{fmt(totals.personal)}</span></div>
      <div className="sidebar-bottom"><div className="sidebar-status"><span className="live-dot"/><span><strong>Tracking is on</strong><small>Activity stays on device</small></span></div><div className="sidebar-version">MONOGRAPH <span>·</span> PERSONAL TIME INSIGHTS</div></div>
    </aside>
    <main className="dashboard-content">
    <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <strong>Overview</strong></div><div className="status"><span className="live-dot"/>Live tracking</div></header>
    <section className="welcome" id="top"><div><p className="eyebrow">{new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }).toUpperCase()}</p><h1>Your time, <em>in focus.</em></h1></div><div className="welcome-actions"><div className="today-chip"><span className="today-icon">◷</span><span><strong>{fmt(totals.seconds)}</strong><small>tracked today</small></span></div></div></section>
    <section className="stats-grid" aria-label="Usage summary">
      <article className="stat-card stat-total"><span className="stat-icon">◷</span><span className="stat-label">TOTAL TRACKED</span><strong>{fmt(totals.seconds)}</strong><small>Across all tracked apps</small></article>
      <article className="stat-card"><span className="stat-icon work-icon">▰</span><span className="stat-label">WORK</span><strong>{fmt(totals.work)}</strong><small>Focused on work</small></article>
      <article className="stat-card"><span className="stat-icon personal-icon">✳</span><span className="stat-label">PERSONAL</span><strong>{fmt(totals.personal)}</strong><small>Time for yourself</small></article>
      <article className="stat-card"><span className="stat-icon apps-icon">▦</span><span className="stat-label">TRACKED APPS</span><strong>{totals.tracked}<small className="stat-unit"> / {apps.length}</small></strong><small>Apps in your overview</small></article>
    </section>
    <section className="panel chart-panel"><div className="panel-heading"><div><p className="eyebrow">ACTIVITY REPORT</p><h2>Your usage, over time</h2></div><div className="chart-legend"><span><i className="legend-dot work-dot"/>Work</span><span><i className="legend-dot personal-dot"/>Personal</span></div></div><Suspense fallback={<div className="chart-loading" aria-label="Loading usage chart"/>}><UsageChart/></Suspense></section>
    <section className="panel apps-panel" id="apps"><div className="panel-heading app-heading"><div><p className="eyebrow">APP LIBRARY</p><h2>Applications <span className="count-pill">{apps.length}</span></h2></div><label className="search-box"><span>⌕</span><input aria-label="Search apps" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search applications"/></label></div>
      <div className="app-toolbar"><div className="filter-tabs">{(["all", "tracked", "work", "personal", "unassigned"] as const).map(f => <button key={f} className={filter === f ? "filter-tab selected" : "filter-tab"} onClick={() => setFilter(f)}>{f === "all" ? "All apps" : f === "tracked" ? "Tracked" : f === "unassigned" ? "Unassigned" : f[0].toUpperCase() + f.slice(1)}</button>)}</div><span className="result-count">{visible.length} {visible.length === 1 ? "app" : "apps"}</span></div>
      <div className="table-wrap"><table><thead><tr><th className="track-column">TRACK</th><th>APPLICATION</th><th>TIME USED</th><th>GROUP</th></tr></thead><tbody>{visible.map(a => <tr key={a.name} className={!a.tracked ? "row-muted" : ""}><td><label className="switch" aria-label={`Track ${a.name}`}><input type="checkbox" checked={a.tracked} onChange={e => toggleTracked(a.name, e.target.checked)}/><span className="switch-track"/></label></td><td><div className="app-name-cell"><span className="app-avatar">{initials(a.name)}</span><span><strong>{a.name.replace(/\.desktop$/i, "")}</strong><small>{a.grp === "unassigned" ? "Not grouped yet" : `${a.grp[0].toUpperCase()}${a.grp.slice(1)} app`}</small></span></div></td><td><span className="time-value">{fmt(a.total_secs)}</span></td><td><div className="group-picker">{(["work", "personal"] as const).map(g => <button key={g} className={`group-button ${g} ${a.grp === g ? "chosen" : ""}`} onClick={() => assign(a.name, a.grp === g ? "unassigned" : g)}><i/>{g[0].toUpperCase() + g.slice(1)}</button>)}</div></td></tr>)}</tbody></table>{visible.length === 0 && <div className="empty-state"><span>⌕</span><strong>No apps found</strong><p>Try another search or filter.</p></div>}</div>
      <footer className="settings-row"><div className="settings-icon">Aa</div><div className="settings-copy"><strong>Text size</strong></div><div className="scale-picker" role="group" aria-label="Text size">{(["small", "default", "large"] as const).map(size => <button key={size} className={fontScale === size ? "scale-option selected" : "scale-option"} aria-pressed={fontScale === size} onClick={() => updateFontScale(size)}>{size === "small" ? "Small" : size === "default" ? "Default" : "Large"}</button>)}</div></footer>
      <footer className="settings-row backup-row"><div className="settings-icon">DB</div><div className="settings-copy"><strong>Database</strong>{backupNotice && <span className="backup-notice" role="status">{backupNotice}</span>}</div><div className="backup-actions"><button className="backup-button" disabled={backupBusy} onClick={() => backupInput.current?.click()}>Import backup</button><button className="backup-button primary" disabled={backupBusy} onClick={exportBackup}>Export backup</button><input ref={backupInput} className="backup-input" type="file" accept=".sqlite,.sqlite3,.db,application/vnd.sqlite3" onChange={importBackup}/></div></footer>
      <footer className="settings-row"><div className="settings-icon">⚙</div><div className="settings-copy"><strong>Launch at login</strong></div><label className="switch" aria-label="Start Monograph at login"><input type="checkbox" checked={autostart} onChange={e => toggleAutostart(e.target.checked)}/><span className="switch-track"/></label></footer>
    </section>
    <footer className="page-footer"><span><span className="footer-mark">m</span> Monograph</span><span>Your activity stays on this device.</span></footer>
    </main>
  </div>;
}
