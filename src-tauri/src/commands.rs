use crate::Db;
use rusqlite::Connection;
use serde::Serialize;
use std::{fs::{self, OpenOptions}, io::Write, path::Path, time::{SystemTime, UNIX_EPOCH}};
use tauri::{Manager, State};
use tauri_plugin_autostart::ManagerExt;

#[derive(Serialize)]
pub struct AppRow {
    name: String,
    grp: String,
    tracked: bool,
    total_secs: i64,
}

#[tauri::command]
pub fn list_apps(db: State<Db>) -> Result<Vec<AppRow>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT a.name, a.grp, a.tracked, COALESCE(SUM(s.ended_at - s.started_at), 0) / 1000
             FROM apps a LEFT JOIN sessions s ON s.app = a.name
             GROUP BY a.name
             ORDER BY 4 DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(AppRow { name: r.get(0)?, grp: r.get(1)?, tracked: r.get(2)?, total_secs: r.get(3)? })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub fn set_group(db: State<Db>, name: String, grp: String) -> Result<(), String> {
    if !["personal", "work", "unassigned"].contains(&grp.as_str()) {
        return Err("invalid group".into());
    }
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    conn.execute("UPDATE apps SET grp = ?1 WHERE name = ?2", (&grp, &name))
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn set_tracked(db: State<Db>, name: String, tracked: bool) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    conn.execute("UPDATE apps SET tracked = ?1 WHERE name = ?2", (tracked, &name))
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Serialize)]
pub struct ImportSummary {
    apps: usize,
    sessions: usize,
}

fn database_path(conn: &Connection) -> Result<String, String> {
    conn.query_row("PRAGMA database_list", [], |row| row.get(2))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn export_database(app: tauri::AppHandle, db: State<Db>) -> Result<String, String> {
    let downloads = app.path().download_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&downloads).map_err(|e| e.to_string())?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis();
    let destination = downloads.join(format!("monograph-backup-{stamp}.sqlite"));

    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let active = database_path(&conn)?;
    if Path::new(&active).canonicalize().ok() == destination.canonicalize().ok() {
        return Err("Choose a backup location outside Monograph's active database.".into());
    }
    conn.execute("VACUUM INTO ?1", [destination.to_string_lossy().as_ref()])
        .map_err(|e| format!("Could not export the database: {e}"))?;
    Ok(destination.to_string_lossy().into_owned())
}

fn merge_database(conn: &mut Connection, source: &Path) -> Result<ImportSummary, String> {
    let source_path = source.to_string_lossy();
    conn.execute("ATTACH DATABASE ?1 AS incoming", [source_path.as_ref()])
        .map_err(|e| format!("Could not open this backup: {e}"))?;

    let result = (|| {
        let integrity: String = conn
            .query_row("PRAGMA incoming.quick_check", [], |row| row.get(0))
            .map_err(|e| format!("Could not validate this backup: {e}"))?;
        if integrity != "ok" {
            return Err("This backup failed SQLite's integrity check.".into());
        }

        let has_tables: bool = conn
            .query_row(
                "SELECT COUNT(*) = 2 FROM incoming.sqlite_master
                 WHERE type = 'table' AND name IN ('apps', 'sessions')",
                [],
                |row| row.get(0),
            )
            .map_err(|e| format!("This file is not a Monograph database: {e}"))?;
        if !has_tables {
            return Err("This file is not a Monograph database backup.".into());
        }

        let has_tracked: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM incoming.pragma_table_info('apps') WHERE name = 'tracked')",
                [],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        let app_sql = if has_tracked {
            "INSERT INTO apps(name, grp, tracked)
             SELECT name,
                    CASE WHEN grp IN ('work', 'personal', 'unassigned') THEN grp ELSE 'unassigned' END,
                    CASE WHEN tracked != 0 THEN 1 ELSE 0 END
             FROM incoming.apps WHERE name IS NOT NULL
             ON CONFLICT(name) DO UPDATE SET grp = excluded.grp, tracked = excluded.tracked"
        } else {
            "INSERT INTO apps(name, grp, tracked)
             SELECT name,
                    CASE WHEN grp IN ('work', 'personal', 'unassigned') THEN grp ELSE 'unassigned' END,
                    CASE WHEN grp IN ('work', 'personal') THEN 1 ELSE 0 END
             FROM incoming.apps WHERE name IS NOT NULL
             ON CONFLICT(name) DO UPDATE SET grp = excluded.grp, tracked = excluded.tracked"
        };

        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let apps = tx.execute(app_sql, []).map_err(|e| format!("Could not import apps: {e}"))?;
        let sessions = tx
            .execute(
                "INSERT INTO sessions(app, started_at, ended_at)
                 SELECT DISTINCT s.app, s.started_at, s.ended_at
                 FROM incoming.sessions AS s
                 WHERE EXISTS (SELECT 1 FROM incoming.apps AS a WHERE a.name = s.app)
                   AND NOT EXISTS (
                     SELECT 1 FROM sessions AS current
                     WHERE current.app = s.app
                       AND current.started_at = s.started_at
                       AND current.ended_at = s.ended_at
                   )",
                [],
            )
            .map_err(|e| format!("Could not import usage history: {e}"))?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(ImportSummary { apps, sessions })
    })();

    let detach = conn.execute_batch("DETACH DATABASE incoming");
    match result {
        Err(error) => Err(error),
        Ok(summary) => {
            detach.map_err(|e| format!("Import finished, but the backup could not be closed: {e}"))?;
            Ok(summary)
        }
    }
}

#[tauri::command]
pub fn import_database(data: Vec<u8>, db: State<Db>) -> Result<ImportSummary, String> {
    if !data.starts_with(b"SQLite format 3\0") {
        return Err("Choose a Monograph SQLite backup file.".into());
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let temp_path = std::env::temp_dir().join(format!(
        "monograph-import-{}-{stamp}.sqlite",
        std::process::id()
    ));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp_path)
        .map_err(|e| format!("Could not prepare the backup for import: {e}"))?;
    let write_result = file.write_all(&data).and_then(|_| file.sync_all());
    drop(file);
    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("Could not read the selected backup: {error}"));
    }

    let result = match db.0.lock() {
        Ok(mut conn) => merge_database(&mut conn, &temp_path),
        Err(error) => Err(error.to_string()),
    };
    let _ = fs::remove_file(&temp_path);
    result
}

#[derive(Serialize)]
pub struct Bucket {
    t: i64,        
    work: i64,     
    personal: i64, 
}

#[tauri::command]
pub fn usage_buckets(
    db: State<Db>,
    from_ms: i64,
    to_ms: i64,
    bucket_min: i64,
    tz_offset_min: i64,
) -> Result<Vec<Bucket>, String> {
    let step = bucket_min * 60_000;
    let off = tz_offset_min * 60_000;
    let start = from_ms - (from_ms + off).rem_euclid(step);
    let n = ((to_ms - start) / step + 1) as usize;
    let mut buckets: Vec<Bucket> = (0..n)
        .map(|i| Bucket { t: start + i as i64 * step, work: 0, personal: 0 })
        .collect();

    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT s.started_at, s.ended_at, a.grp
             FROM sessions s JOIN apps a ON a.name = s.app
             WHERE s.ended_at > ?1 AND s.started_at < ?2
               AND a.tracked = 1
               AND a.grp IN ('work', 'personal')",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map((from_ms, to_ms), |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    for (s, e, grp) in rows {
        let first = ((s.max(start) - start) / step) as usize;
        let last = (((e.min(to_ms)) - start) / step) as usize;
        for i in first..=last.min(n - 1) {
            let b_start = start + i as i64 * step;
            let overlap = e.min(b_start + step) - s.max(b_start);
            if overlap > 0 {
                if grp == "work" {
                    buckets[i].work += overlap;
                } else {
                    buckets[i].personal += overlap;
                }
            }
        }
    }
    Ok(buckets)
}

#[tauri::command]
pub fn get_autostart(app: tauri::AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_autostart(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let manager = app.autolaunch();
    let res = if enabled { manager.enable() } else { manager.disable() };
    res.map_err(|e| e.to_string())
}
