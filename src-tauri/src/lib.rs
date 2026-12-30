#[cfg(desktop)]
use std::path::PathBuf;
use std::sync::Arc;
use tauri::Manager;

mod editor;
mod editor_debug;
mod editor_run;
mod file_document;
mod logging;
mod run_debug_diagnostics;
mod sample_files;
mod settings;
mod shortcuts;
mod storage;
mod windowing;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        file_document::queue_open_paths(
            app,
            args.into_iter().skip(1).map(PathBuf::from),
            std::path::Path::new(&cwd),
        );
        windowing::focus_main_window(app);
    }));
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init());

    builder
        .manage(editor::python::PythonDiagnostics::default())
        .manage(editor::cpp::CppDiagnostics::default())
        .manage(editor_debug::EditorDebugState::default())
        .manage(Arc::new(editor_run::InteractiveRunState::default()))
        .manage(file_document::FileState::default())
        .manage(file_document::FolderState::default())
        .manage(file_document::PendingOpenPaths::default())
        .setup(|app| {
            #[cfg(desktop)]
            if let Ok(cwd) = std::env::current_dir() {
                file_document::queue_open_paths(
                    app.handle(),
                    std::env::args_os().skip(1).map(PathBuf::from),
                    &cwd,
                );
            }
            storage::setup(app)?;
            if let Ok(root) = app.path().app_local_data_dir() {
                let _ = editor::toolchain::LOCAL_PYRIGHT.set(root.join("tools").join("pyright"));
            }
            let log_limit = settings::startup_log_limit(app);
            if let Err(error) = logging::setup(
                app,
                log_limit
                    .as_ref()
                    .copied()
                    .unwrap_or(settings::DEFAULT_LOG_MAX_SIZE_MIB),
            ) {
                eprintln!("Could not initialize local logs: {error}");
            }
            if let Err(error) = log_limit {
                log::warn!(
                    "Could not read the saved log size limit ({:?})",
                    error.kind()
                );
            }
            windowing::setup(app)
                .inspect_err(|error| log::error!("Could not open the main window: {error}"))?;
            #[cfg(desktop)]
            {
                let debugger = app
                    .state::<editor_debug::EditorDebugState>()
                    .inner()
                    .clone();
                tauri::async_runtime::spawn_blocking(move || debugger.warm_cpp_debugger());
            }
            log::info!("Application started");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            file_document::new_file,
            file_document::current_folder,
            file_document::workspace::load_workspace,
            file_document::workspace::save_workspace,
            file_document::open_folder,
            file_document::close_folder,
            file_document::read_directory,
            file_document::edit_folder_file,
            file_document::can_paste_files,
            file_document::file_shell_action,
            file_document::open_file_path,
            file_document::watch::watch_open_files,
            file_document::read_changed_files,
            file_document::open_file,
            file_document::open_external_path,
            file_document::take_pending_open_paths,
            file_document::save_file,
            sample_files::load_sample_file,
            sample_files::save_sample_file,
            settings::get_system_languages,
            settings::get_settings,
            settings::update_settings,
            editor::python::python_diagnostics,
            editor::cpp::cpp_diagnostics,
            editor::cpp::cpp_assist,
            editor::format::format_document,
            editor::templates::load_code_templates,
            editor::templates::template_directory,
            editor::templates::open_code_template,
            editor::templates::update_code_template,
            editor::templates::delete_code_template,
            editor::templates::open_template_folder,
            editor_run::run_samples,
            editor_run::stop_samples,
            editor_run::interactive_run_start,
            editor_run::interactive_run_input,
            editor_run::interactive_run_close_input,
            editor_run::interactive_run_stop,
            editor_debug::warm_cpp_debugger,
            editor_debug::debug_start,
            editor_debug::debug_step,
            editor_debug::debug_input,
            editor_debug::debug_inspect,
            editor_debug::debug_watch,
            editor_debug::debug_variables,
            editor_debug::debug_stop,
            run_debug_diagnostics::check_run_debug_environment,
            run_debug_diagnostics::open_cpp_download,
            run_debug_diagnostics::install_pyright,
            windowing::open_window,
            windowing::configure_main_window
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Algorithm Code")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<editor_debug::EditorDebugState>().cancel_all();
                app.state::<Arc<editor_run::InteractiveRunState>>()
                    .cancel_all();
            }
        });
}
