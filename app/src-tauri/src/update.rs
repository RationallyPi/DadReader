//! Getting the newest version from the project's GitHub releases.

use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_updater::UpdaterExt;

use crate::{Shared, text};

/// Installs the newest version and restarts into it. Returns false if this is
/// already the newest. `progress` gets the percentage downloaded.
#[tauri::command]
pub async fn update(
    app: AppHandle,
    shared: State<'_, Shared>,
    progress: Channel<u64>,
) -> Result<bool, String> {
    if !cfg!(target_os = "macos") {
        return Err("Only the Mac app can update itself. Build this one from source.".into());
    }
    let found = app.updater().map_err(text)?.check().await;
    let Some(update) = found.map_err(|e| format!("Could not look for updates: {e}"))? else {
        return Ok(false);
    };
    let mut received = 0;
    let bytes = update
        .download(
            |chunk, total| {
                received += chunk as u64;
                if let Some(total) = total.filter(|t| *t > 0) {
                    let _ = progress.send((received * 100 / total).min(100));
                }
            },
            || {},
        )
        .await
        .map_err(|e| format!("Could not download the update: {e}"))?;

    let shared = Shared::clone(&shared);
    tauri::async_runtime::spawn_blocking(move || {
        // Never restart in the middle of an import.
        let _importing = shared.importing();
        update
            .install(bytes)
            .map_err(|e| format!("Could not install the update: {e}"))?;
        app.restart()
    })
    .await
    .map_err(text)?
}
