// Platform-specific paths expose a few helpers used by packaging integrations.
#[macro_use]
extern crate log;

mod app_version;
#[allow(dead_code)]
mod app_paths;
mod launcher_restart_focus;
mod auth;
mod downloader;
mod handler;
mod http_client;
mod system_proxy;
mod multiplayer;
mod progress_trace_log;
mod themes;
mod updater;
mod version_management;
use auth::littleskinLoader::{useMethod, use_method_with_credentials};
use auth::official::{
    delete_cached_skin, fetch_texture_image_base64, get_skin_base64, ms_activate_skin,
    ms_cancel_login, ms_delete_skin, ms_get_cached_access_token, ms_get_skins_and_capes,
    ms_has_account_in_db, ms_poll_and_login, ms_request_device_code, ms_set_active_cape,
    ms_silent_refresh_account,
    ms_upload_skin, redownload_littleskin_skin, redownload_yggdrasil_skin,
};
use auth::yissadrail::{getAccountList, getPlayerSkin, thirdPartyLogin};
use downloader::decompression::extract_library_paths;
use downloader::download_runtime_config::{
    get_download_prefs, get_download_worker_config, set_custom_download_directory,
    set_download_worker_config,
};
use handler::custom_download::{cancel_custom_download, start_custom_download};
use handler::custom_home::{
    custom_home_default_local_path, custom_home_fetch_help, custom_home_fetch_remote,
    custom_home_read_local, minecraft_news_fetch,
};
use handler::homepage_value::{
    homepage_value_delete, homepage_value_get, homepage_value_get_all, homepage_value_set,
};
use downloader::dwPatch::{cancel_download, download_patcher};
use downloader::version_install::{
    cancel_version_install_session, check_java_for_mc_version, list_active_download_tasks,
    restart_launcher_cmd, resume_pending_version_install_sessions,
    start_version_install_session,
};
use downloader::version_fetcher::classify_minecraft_versions;
use handler::cache_paths::{
    cache_to_instance, get_cache_dir, get_cache_dir_by_version, get_cache_root,
    get_mod_cache_dir_cmd, init_cache_dirs, instance_to_cache, list_cache_dirs, list_cached_files,
    list_cached_mods,
};
use handler::config::{
    get_java_download_dir, get_launcher_paths_config, get_network_proxy_preference,
    run_portable_first_launch_setup, save_launcher_paths_config, set_network_proxy_preference,
};
use handler::instance_export::{
    cancel_instance_export_cmd, estimate_instance_export_size_cmd, export_instance_modpack_cmd,
    maybe_install_bundled_modpack_cmd,
};
use handler::fabric_handler::{
    cancel_fabric_download, download_and_install_fabric, get_fabric_api_versions,
    get_fabric_loader_versions,
};
use handler::forge_handler::{
    cancel_forge_download, download_and_install_forge, get_forge_versions,
};
use handler::java_downloader::{
    cancel_java_download, download_and_install_java, install_zulu_jdk, list_java_distributions,
};
use handler::java_scanner::{search_java_installations, validate_java_path};
use handler::launcher::build_jvm_arguments;
use handler::launcher::get_running_game_state;
use handler::launcher::kill_game_process;
use handler::launcher::launch_game;
use handler::mod_file_registry::ensure_registry_db;
use handler::liteloader_handler::{
    cancel_liteloader_download, download_and_install_liteloader, get_liteloader_versions,
};
use handler::mod_links::{
    cancel_mod_download, download_mod_file, download_resource_file, get_curseforge_mod_by_project_id,
    get_curseforge_mod_files, get_curseforge_mod_files_by_project_id, get_mod_links,
    get_modrinth_mod_files_by_project_id, get_modrinth_project, search_curseforge_projects,
    search_modrinth_projects,
};
use handler::resource_search::{download_mcschematic_file, search_english_resources};
use handler::mod_parser::{parse_mod, parse_mods, parse_mods_in_dir, save_incompatible_mods};
use handler::mod_platform::{
    get_mod_cover_data_url, get_pack_local_description, get_resource_cover_data_url,
    resolve_mod_for_download,
};
use handler::mod_updates::{
    check_mods_updates, check_resource_updates, list_mod_remote_versions,
    list_resource_remote_versions, update_mod, update_mods, update_resource, update_resources,
};
use handler::modpack_builder::{
    delete_modpack_instance, export_modpack_instance, get_modpack_dir, list_modpack_instances,
    load_modpack_instance, rename_modpack_instance, save_modpack_instance,
};
use handler::modpack_installer_handler::{
    cancel_modpack_install, delete_cached_modpack_cmd, delete_version_dir_cmd,
    detect_modpack_format_cmd, install_modpack_from_zip_cmd, list_cached_modpacks_cmd,
    parse_modpack_cmd, save_modpack_to_cache_cmd,
};
use handler::neoforge_handler::{
    cancel_neoforge_download, download_and_install_neoforge, get_neoforge_versions,
};
use handler::combined_install_handler::{
    cancel_combined_download, install_combined_package,
};
use handler::optifine_handler::{
    cancel_optifine_download, download_and_install_optifine, get_optifine_version_names,
    get_optifine_versions, install_optifine,
};
use handler::quilt_handler::{
    cancel_quilt_download, download_and_install_quilt, get_quilt_api_versions,
    get_quilt_loader_versions,
};
use handler::runtime_dependencies::check_runtime_dependencies;
use handler::runtime_log::{
    append_runtime_log, format_runtime_log_line, rotate_launcher_log_on_startup, write_runtime_log,
};
use handler::system::{
    get_system_memory, open_external, optimize_memory_usage, read_file_base64, vm_open_path,
    write_file,
};
use handler::diagnostics::{
    get_mod_dependencies_analysis, get_system_info, auto_download_missing_dependency,
    auto_download_all_missing_dependencies, search_missing_dependency,
    auto_download_with_dependencies, analyze_loader_logs, deep_analyze_with_api,
    export_launch_report, check_mod_installed,
};
use handler::game_launch_log::{
    clear_game_launch_logs, delete_game_launch_report, export_game_launch_report,
    find_latest_game_launch_report_for_pid, get_game_launch_report, get_game_log_settings,
    get_latest_game_launch_report, list_game_launch_reports, prune_game_launch_logs,
    set_game_log_settings,
};
use handler::mod_links::{get_modrinth_required_dependencies, get_curseforge_required_dependencies};
use multiplayer::{
    ensure_easytier_stopped_on_exit, mp_encode_room_info, mp_ensure_installed, mp_finalize_install,
    mp_force_kill_process, mp_get_download_progress, mp_get_paths, mp_get_tool_status,
    mp_is_running, mp_list_download_sources, mp_poll_log, mp_prepare_install_download,
    mp_prepare_privileges, mp_set_peer, mp_start_host, mp_start_join, mp_stop_session,
    mp_uninstall_tool,
};
use updater::handler::{
    cancel_update, can_check_update, check_for_updates, create_updater_state, download_update,
    get_update_status, install_update, set_show_update_popup, sync_local_launcher_update,
};
use version_management::{
    vm_clear_version_cache, vm_copy_instance_user_data, vm_delete_cached_file, vm_delete_file,
    vm_ensure_instance_dirs, vm_find_resource_packs, vm_list_dir, vm_modify_game_rule,
    vm_parse_level_dat, vm_rename_file, vm_rename_version_dir, vm_scan_instances,
    vm_write_file_base64,
};

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use themes::commands::{
    theme_install_archive, theme_is_trusted, theme_list, theme_mark_healthy, theme_read_binary,
    theme_read_text, theme_register_dev_directory, theme_remove, theme_set_active,
    theme_set_trusted,
};

#[cfg(target_os = "macos")]
use objc2::msg_send;
#[cfg(target_os = "macos")]
use objc2::runtime::AnyObject;
#[cfg(target_os = "macos")]
use objc2_app_kit::{NSColor, NSWindow};
#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;

#[cfg(target_os = "macos")]
const NS_WINDOW_TITLE_HIDDEN: i64 = 1;
#[cfg(target_os = "macos")]
const NS_WINDOW_STYLE_MASK_FULL_SIZE_CONTENT_VIEW: u64 = 1 << 15;

/// Disable WebView2 password autosave + general autofill (Windows “保存的信息” UI).
#[cfg(windows)]
fn disable_webview2_autofill(platform_webview: tauri::webview::PlatformWebview) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings4;
    use windows::core::Interface;

    unsafe {
        let Ok(core) = platform_webview.controller().CoreWebView2() else {
            return;
        };
        let Ok(settings) = core.Settings() else {
            return;
        };
        let Ok(settings4) = settings.cast::<ICoreWebView2Settings4>() else {
            return;
        };
        let _ = settings4.SetIsPasswordAutosaveEnabled(false);
        let _ = settings4.SetIsGeneralAutofillEnabled(false);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 给 WebView、磁盘 I/O 和前台交互留下 CPU，避免低配设备在启动时争用。
    let cpu_count = std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(4);
    let worker_threads = (cpu_count + 1).saturating_div(2).max(4);
    std::env::set_var("TOKIO_WORKER_THREADS", worker_threads.to_string());

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            build_jvm_arguments,
            launch_game,
            kill_game_process,
            download_patcher,
            cancel_download,
            classify_minecraft_versions,
            extract_library_paths,
            useMethod,
            use_method_with_credentials,
            thirdPartyLogin,
            getAccountList,
            getPlayerSkin,
            ms_request_device_code,
            ms_poll_and_login,
            ms_cancel_login,
            get_skin_base64,
            redownload_littleskin_skin,
            redownload_yggdrasil_skin,
            ms_get_skins_and_capes,
            fetch_texture_image_base64,
            ms_upload_skin,
            ms_activate_skin,
            ms_delete_skin,
            ms_set_active_cape,
            ms_silent_refresh_account,
            ms_get_cached_access_token,
            ms_has_account_in_db,
            delete_cached_skin,
            mp_ensure_installed,
            mp_list_download_sources,
            mp_prepare_install_download,
            mp_finalize_install,
            mp_get_tool_status,
            mp_get_download_progress,
            mp_start_host,
            mp_start_join,
            mp_stop_session,
            mp_is_running,
            mp_poll_log,
            mp_get_paths,
            mp_uninstall_tool,
            mp_prepare_privileges,
            mp_encode_room_info,
            mp_force_kill_process,
            mp_set_peer,
            vm_scan_instances,
            vm_find_resource_packs,
            vm_parse_level_dat,
            vm_modify_game_rule,
            vm_list_dir,
            vm_ensure_instance_dirs,
            vm_copy_instance_user_data,
            vm_delete_file,
            vm_rename_file,
            vm_rename_version_dir,
            vm_write_file_base64,
            vm_delete_cached_file,
            vm_clear_version_cache,
            vm_open_path,
            get_system_memory,
            optimize_memory_usage,
            open_external,
            custom_home_read_local,
            custom_home_default_local_path,
            custom_home_fetch_remote,
            custom_home_fetch_help,
            minecraft_news_fetch,
            homepage_value_get,
            homepage_value_get_all,
            homepage_value_set,
            homepage_value_delete,
            check_runtime_dependencies,
            write_runtime_log,
            read_file_base64,
            get_mod_dependencies_analysis,
            get_system_info,
            search_missing_dependency,
            auto_download_missing_dependency,
            auto_download_all_missing_dependencies,
            auto_download_with_dependencies,
            analyze_loader_logs,
            deep_analyze_with_api,
            check_mod_installed,
            get_launcher_paths_config,
            save_launcher_paths_config,
            get_network_proxy_preference,
            set_network_proxy_preference,
            run_portable_first_launch_setup,
            maybe_install_bundled_modpack_cmd,
            export_instance_modpack_cmd,
            cancel_instance_export_cmd,
            estimate_instance_export_size_cmd,
            write_file,
            list_java_distributions,
            download_and_install_java,
            cancel_java_download,
            install_zulu_jdk,
            search_java_installations,
            validate_java_path,
            get_java_download_dir,
            get_optifine_versions,
            get_optifine_version_names,
            install_optifine,
            download_and_install_optifine,
            cancel_optifine_download,
            get_fabric_loader_versions,
            get_fabric_api_versions,
            download_and_install_fabric,
            cancel_fabric_download,
            get_quilt_loader_versions,
            get_quilt_api_versions,
            download_and_install_quilt,
            cancel_quilt_download,
            get_forge_versions,
            download_and_install_forge,
            cancel_forge_download,
            get_neoforge_versions,
            download_and_install_neoforge,
            cancel_neoforge_download,
            install_combined_package,
            cancel_combined_download,
            check_java_for_mc_version,
            start_version_install_session,
            cancel_version_install_session,
            list_active_download_tasks,
            restart_launcher_cmd,
            get_liteloader_versions,
            download_and_install_liteloader,
            cancel_liteloader_download,
            get_running_game_state,
            get_mod_links,
            get_curseforge_mod_files,
            get_curseforge_mod_by_project_id,
            get_curseforge_mod_files_by_project_id,
            get_modrinth_mod_files_by_project_id,
            get_modrinth_project,
            download_mod_file,
            download_resource_file,
            cancel_mod_download,
            get_download_worker_config,
            get_download_prefs,
            set_download_worker_config,
            set_custom_download_directory,
            start_custom_download,
            cancel_custom_download,
            get_modpack_dir,
            save_modpack_instance,
            list_modpack_instances,
            load_modpack_instance,
            delete_modpack_instance,
            rename_modpack_instance,
            export_modpack_instance,
            detect_modpack_format_cmd,
            install_modpack_from_zip_cmd,
            cancel_modpack_install,
            parse_modpack_cmd,
            save_modpack_to_cache_cmd,
            list_cached_modpacks_cmd,
            delete_cached_modpack_cmd,
            delete_version_dir_cmd,
            get_cache_root,
            get_cache_dir,
            get_cache_dir_by_version,
            init_cache_dirs,
            list_cache_dirs,
            list_cached_files,
            get_mod_cache_dir_cmd,
            list_cached_mods,
            cache_to_instance,
            instance_to_cache,
            parse_mod,
            parse_mods,
            parse_mods_in_dir,
            get_mod_cover_data_url,
            get_resource_cover_data_url,
            get_pack_local_description,
            resolve_mod_for_download,
            save_incompatible_mods,
            check_mods_updates,
            check_resource_updates,
            list_mod_remote_versions,
            list_resource_remote_versions,
            update_mod,
            update_mods,
            update_resource,
            update_resources,
            search_curseforge_projects,
            search_modrinth_projects,
            search_english_resources,
            download_mcschematic_file,
            export_launch_report,
            get_game_log_settings,
            set_game_log_settings,
            list_game_launch_reports,
            get_game_launch_report,
            get_latest_game_launch_report,
            find_latest_game_launch_report_for_pid,
            export_game_launch_report,
            delete_game_launch_report,
            clear_game_launch_logs,
            get_modrinth_required_dependencies,
            get_curseforge_required_dependencies,
            get_update_status,
            check_for_updates,
            download_update,
            install_update,
            sync_local_launcher_update,
            set_show_update_popup,
            cancel_update,
            can_check_update,
            updater::handler::take_post_update_success,
            updater::handler::take_post_update_failure,
            theme_list,
            theme_install_archive,
            theme_register_dev_directory,
            theme_remove,
            theme_read_text,
            theme_read_binary,
            theme_set_active,
            theme_mark_healthy,
            theme_is_trusted,
            theme_set_trusted,
        ])
        .manage(create_updater_state())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let default_panic_hook = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |info| {
                let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
                    (*s).to_string()
                } else if let Some(s) = info.payload().downcast_ref::<String>() {
                    s.clone()
                } else {
                    "unknown panic payload".to_string()
                };
                let detail = match info.location() {
                    Some(loc) => format!("{} ({}:{})", payload, loc.file(), loc.line()),
                    None => payload,
                };
                let _ = append_runtime_log("panic", "panic", &detail, None);
                default_panic_hook(info);
            }));

            updater::update_ack::write_update_ack_if_requested();

            system_proxy::reapply_system_proxy_from_preferences();
            app_paths::ensure_portable_dirs();
            prune_game_launch_logs();
            rotate_launcher_log_on_startup();
            if let Err(error) = updater::identity::ensure_portable_self_hash() {
                eprintln!("[identity] {}", error);
            }
            let _ = ensure_registry_db();
            themes::commands::report_theme_store_initialization(
                themes::commands::initialize_theme_store(app.handle()),
            );
            let resume_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                resume_pending_version_install_sessions(resume_app).await;
            });
            #[cfg(not(target_os = "macos"))]
            app.handle().plugin(tauri_plugin_single_instance::init(
                |app: &tauri::AppHandle, args, _cwd| {
                    updater::update_ack::write_update_ack_from_argv(&args);
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                },
            ))?;
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .format(|out, message, record| {
                            let level = match record.level() {
                                log::Level::Error => "error",
                                log::Level::Warn => "warn",
                                log::Level::Info => "info",
                                log::Level::Debug | log::Level::Trace => "debug",
                            };
                            let line =
                                format_runtime_log_line(level, &format!("{message}"));
                            out.finish(format_args!("{line}"))
                        })
                        .build(),
                )?;
            }

            let window = if let Some(window) = app.get_webview_window("main") {
                window
            } else {
                let win_builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                    .title("OpenXLauncher")
                    .inner_size(1024.0, 640.0)
                    .min_inner_size(1024.0, 640.0)
                    .center()
                    .resizable(true)
                    .fullscreen(false)
                    .shadow(true);

                #[cfg(target_os = "macos")]
                let win_builder = win_builder.title_bar_style(TitleBarStyle::Transparent);

                #[cfg(not(target_os = "macos"))]
                let win_builder = win_builder.decorations(false);

                #[cfg(windows)]
                let win_builder = win_builder.additional_browser_args(
                    "--disable-features=AutofillServerCommunication,PasswordManagerOnboarding,msPasswordBreachDetection",
                );

                win_builder.build()?
            };

            // Suppress WebView2 password-manager / autofill “saved information” chrome on Windows.
            #[cfg(windows)]
            {
                let _ = window.with_webview(|platform_webview| {
                    disable_webview2_autofill(platform_webview);
                });
            }

            // EasyTier 退出由前端 CloseRequested + confirm-dialog 处理：确认后先 stop 再 destroy。

            #[cfg(not(target_os = "macos"))]
            let _ = &window;

            let _ = window.show();
            launcher_restart_focus::schedule_raise_main_window_after_restart(window.clone());

            #[cfg(target_os = "macos")]
            unsafe {
                let ns_window_ptr = window.ns_window().unwrap() as *mut AnyObject;
                let ns_window = &*(ns_window_ptr as *const NSWindow);

                let () = msg_send![ns_window_ptr, setTitlebarAppearsTransparent: true];
                let () = msg_send![ns_window_ptr, setTitleVisibility: NS_WINDOW_TITLE_HIDDEN];

                let style_mask: u64 = msg_send![ns_window_ptr, styleMask];
                let style_mask = style_mask | NS_WINDOW_STYLE_MASK_FULL_SIZE_CONTENT_VIEW;
                let () = msg_send![ns_window_ptr, setStyleMask: style_mask];
                let () = msg_send![ns_window_ptr, setMovableByWindowBackground: false];

                let bg_color = NSColor::colorWithSRGBRed_green_blue_alpha(0.0, 0.0, 0.0, 0.0);
                ns_window.setBackgroundColor(Some(&bg_color));
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                ensure_easytier_stopped_on_exit();
            }
        });
}
