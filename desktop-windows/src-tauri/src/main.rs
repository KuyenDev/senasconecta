#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{webview::NewWindowResponse, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

const APP_URL: &str = "https://senasosorno.cl/";
const DESKTOP_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0 SenasOsornoDesktop/1.0";

fn is_internal_url(url: &Url) -> bool {
    match url.scheme() {
        "about" | "blob" | "data" => true,
        "https" => matches!(
            url.host_str(),
            Some("senasosorno.cl") | Some("www.senasosorno.cl")
        ),
        _ => false,
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let nav_handle = app.handle().clone();
            let win_handle = app.handle().clone();
            let start_url: Url = APP_URL.parse()?;

            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(start_url))
                .title("Señas Osorno")
                .inner_size(1240.0, 820.0)
                .min_inner_size(420.0, 620.0)
                .center()
                .user_agent(DESKTOP_UA)
                .on_navigation(move |url| {
                    if is_internal_url(url) {
                        true
                    } else {
                        let _ = nav_handle.opener().open_url(url.as_str(), None::<&str>);
                        false
                    }
                })
                .on_new_window(move |url, _features| {
                    if is_internal_url(&url) {
                        if let Some(window) = win_handle.get_webview_window("main") {
                            let _ = window.navigate(url);
                        }
                    } else {
                        let _ = win_handle.opener().open_url(url.as_str(), None::<&str>);
                    }
                    NewWindowResponse::Deny
                })
                .build()?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Error al iniciar Señas Osorno");
}
