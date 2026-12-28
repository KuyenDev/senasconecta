#include <gtk/gtk.h>
#include <webkit/webkit.h>
#include <string.h>

#define APP_ID "io.github.kuyendev.senasosorno"
#define APP_TITLE "Señas Osorno"
#define APP_URL "https://senasosorno.cl/"

static gboolean is_host_prefix(const char *uri, const char *prefix) {
  size_t len = strlen(prefix);
  if (g_ascii_strncasecmp(uri, prefix, len) != 0) {
    return FALSE;
  }
  char next = uri[len];
  return next == '\0' || next == '/' || next == '?' || next == '#';
}

static gboolean is_internal_uri(const char *uri) {
  if (!uri || !*uri) return FALSE;
  if (is_host_prefix(uri, "https://senasosorno.cl")) return TRUE;
  if (is_host_prefix(uri, "https://www.senasosorno.cl")) return TRUE;
  if (g_str_has_prefix(uri, "about:") ||
      g_str_has_prefix(uri, "blob:") ||
      g_str_has_prefix(uri, "data:")) {
    return TRUE;
  }
  return FALSE;
}

static void open_external_uri(GtkWindow *parent, const char *uri) {
  if (!uri || !*uri) return;
  GtkUriLauncher *launcher = gtk_uri_launcher_new(uri);
  gtk_uri_launcher_launch(launcher, parent, NULL, NULL, NULL);
  g_object_unref(launcher);
}

static gboolean on_decide_policy(WebKitWebView *web_view,
                                 WebKitPolicyDecision *decision,
                                 WebKitPolicyDecisionType decision_type,
                                 gpointer user_data) {
  GtkWindow *parent = GTK_WINDOW(user_data);

  switch (decision_type) {
    case WEBKIT_POLICY_DECISION_TYPE_NAVIGATION_ACTION: {
      WebKitNavigationPolicyDecision *nav_dec =
          WEBKIT_NAVIGATION_POLICY_DECISION(decision);
      WebKitNavigationAction *action =
          webkit_navigation_policy_decision_get_navigation_action(nav_dec);
      WebKitURIRequest *request = webkit_navigation_action_get_request(action);
      const char *uri = request ? webkit_uri_request_get_uri(request) : NULL;

      if (is_internal_uri(uri)) {
        webkit_policy_decision_use(decision);
      } else {
        open_external_uri(parent, uri);
        webkit_policy_decision_ignore(decision);
      }
      return TRUE;
    }

    case WEBKIT_POLICY_DECISION_TYPE_NEW_WINDOW_ACTION: {
      WebKitNavigationPolicyDecision *nav_dec =
          WEBKIT_NAVIGATION_POLICY_DECISION(decision);
      WebKitNavigationAction *action =
          webkit_navigation_policy_decision_get_navigation_action(nav_dec);
      WebKitURIRequest *request = webkit_navigation_action_get_request(action);
      const char *uri = request ? webkit_uri_request_get_uri(request) : NULL;

      if (is_internal_uri(uri)) {
        webkit_web_view_load_uri(web_view, uri);
      } else {
        open_external_uri(parent, uri);
      }
      webkit_policy_decision_ignore(decision);
      return TRUE;
    }

    case WEBKIT_POLICY_DECISION_TYPE_RESPONSE: {
      WebKitResponsePolicyDecision *resp_dec =
          WEBKIT_RESPONSE_POLICY_DECISION(decision);
      if (!webkit_response_policy_decision_is_mime_type_supported(resp_dec)) {
        webkit_policy_decision_download(decision);
      } else {
        webkit_policy_decision_use(decision);
      }
      return TRUE;
    }

    default:
      webkit_policy_decision_use(decision);
      return TRUE;
  }
}

static GtkWidget *on_create_webview(WebKitWebView *web_view,
                                    WebKitNavigationAction *action,
                                    gpointer user_data) {
  GtkWindow *parent = GTK_WINDOW(user_data);
  WebKitURIRequest *request = webkit_navigation_action_get_request(action);
  const char *uri = request ? webkit_uri_request_get_uri(request) : NULL;

  if (is_internal_uri(uri)) {
    webkit_web_view_load_uri(web_view, uri);
  } else {
    open_external_uri(parent, uri);
  }
  return NULL;
}

static gboolean on_permission_request(WebKitWebView *web_view,
                                      WebKitPermissionRequest *request,
                                      gpointer user_data) {
  (void)web_view;
  (void)user_data;
  if (WEBKIT_IS_GEOLOCATION_PERMISSION_REQUEST(request) ||
      WEBKIT_IS_NOTIFICATION_PERMISSION_REQUEST(request)) {
    webkit_permission_request_allow(request);
    return TRUE;
  }
  return FALSE;
}

static gboolean on_decide_destination(WebKitDownload *download,
                                      const char *suggested_filename,
                                      gpointer user_data) {
  (void)user_data;
  const char *downloads_dir =
      g_get_user_special_dir(G_USER_DIRECTORY_DOWNLOAD);
  if (!downloads_dir || !*downloads_dir) {
    downloads_dir = g_get_home_dir();
  }

  char *base = g_path_get_basename(
      (suggested_filename && *suggested_filename) ? suggested_filename
                                                  : "descarga-senas-osorno");
  char *dest = g_build_filename(downloads_dir, base, NULL);

  int counter = 1;
  while (g_file_test(dest, G_FILE_TEST_EXISTS) && counter < 1000) {
    g_free(dest);
    char *numbered = g_strdup_printf("%d-%s", counter, base);
    dest = g_build_filename(downloads_dir, numbered, NULL);
    g_free(numbered);
    counter++;
  }

  webkit_download_set_destination(download, dest);
  g_free(dest);
  g_free(base);
  return TRUE;
}

static void on_download_started(WebKitNetworkSession *session,
                                WebKitDownload *download,
                                gpointer user_data) {
  (void)session;
  (void)user_data;
  g_signal_connect(download, "decide-destination",
                   G_CALLBACK(on_decide_destination), NULL);
}

static gboolean on_load_failed(WebKitWebView *web_view,
                               WebKitLoadEvent load_event,
                               const char *failing_uri,
                               GError *error,
                               gpointer user_data) {
  (void)load_event;
  (void)failing_uri;
  (void)user_data;
  if (error) {
    if (g_error_matches(error, WEBKIT_NETWORK_ERROR,
                        WEBKIT_NETWORK_ERROR_CANCELLED) ||
        g_error_matches(
            error, WEBKIT_POLICY_ERROR,
            WEBKIT_POLICY_ERROR_FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE)) {
      return TRUE;
    }
  }

  const char *html =
      "<!DOCTYPE html><html lang='es'><head><meta charset='UTF-8'>"
      "<meta name='viewport' content='width=device-width,initial-scale=1'>"
      "<title>Sin conexión — Señas Osorno</title>"
      "<style>"
      "body{margin:0;min-height:100vh;display:grid;place-items:center;"
      "font-family:system-ui,-apple-system,sans-serif;background:#f7fafc;"
      "color:#19324d;padding:24px;box-sizing:border-box;}"
      ".box{max-width:420px;background:#fff;border:1px solid #d6e2ec;"
      "border-radius:16px;padding:28px;text-align:center;"
      "box-shadow:0 8px 24px rgba(18,58,105,.08);}"
      "h1{margin:0 0 8px;font-size:1.35rem;color:#123a69;}"
      "p{margin:0 0 20px;color:#647789;line-height:1.5;}"
      "a{display:inline-block;padding:10px 20px;border-radius:10px;"
      "background:#245a8d;color:#fff;text-decoration:none;font-weight:600;}"
      "</style></head><body><div class='box'>"
      "<h1>No se pudo conectar</h1>"
      "<p>Revisa tu conexión a internet para abrir Señas Osorno.</p>"
      "<a href='https://senasosorno.cl/'>Reintentar</a>"
      "</div></body></html>";

  webkit_web_view_load_html(web_view, html, APP_URL);
  return TRUE;
}

static gboolean on_key_pressed(GtkEventControllerKey *controller,
                               guint keyval,
                               guint keycode,
                               GdkModifierType state,
                               gpointer user_data) {
  (void)controller;
  (void)keycode;
  WebKitWebView *web_view = WEBKIT_WEB_VIEW(user_data);
  GtkRoot *root = gtk_widget_get_root(GTK_WIDGET(web_view));
  GtkWindow *window = GTK_IS_WINDOW(root) ? GTK_WINDOW(root) : NULL;

  gboolean ctrl = (state & GDK_CONTROL_MASK) != 0;
  gboolean alt = (state & GDK_ALT_MASK) != 0;

  if (keyval == GDK_KEY_F5 || (ctrl && (keyval == GDK_KEY_r || keyval == GDK_KEY_R))) {
    webkit_web_view_reload(web_view);
    return TRUE;
  }
  if (alt && keyval == GDK_KEY_Left && webkit_web_view_can_go_back(web_view)) {
    webkit_web_view_go_back(web_view);
    return TRUE;
  }
  if (alt && keyval == GDK_KEY_Right && webkit_web_view_can_go_forward(web_view)) {
    webkit_web_view_go_forward(web_view);
    return TRUE;
  }
  if (keyval == GDK_KEY_F11 && window) {
    if (gtk_window_is_fullscreen(window)) {
      gtk_window_unfullscreen(window);
    } else {
      gtk_window_fullscreen(window);
    }
    return TRUE;
  }
  if (ctrl && (keyval == GDK_KEY_q || keyval == GDK_KEY_Q) && window) {
    gtk_window_close(window);
    return TRUE;
  }
  return FALSE;
}

static void on_activate(GtkApplication *app, gpointer user_data) {
  (void)user_data;

  GtkWindow *existing = gtk_application_get_active_window(app);
  if (existing) {
    gtk_window_present(existing);
    return;
  }

  gtk_window_set_default_icon_name(APP_ID);

  char *data_dir = g_build_filename(g_get_user_data_dir(), "webkit-data", NULL);
  char *cache_dir = g_build_filename(g_get_user_cache_dir(), "webkit-cache", NULL);
  g_mkdir_with_parents(data_dir, 0700);
  g_mkdir_with_parents(cache_dir, 0700);

  WebKitNetworkSession *session = webkit_network_session_new(data_dir, cache_dir);
  WebKitCookieManager *cookies = webkit_network_session_get_cookie_manager(session);
  char *cookie_path = g_build_filename(data_dir, "cookies.sqlite", NULL);
  webkit_cookie_manager_set_persistent_storage(
      cookies, cookie_path, WEBKIT_COOKIE_PERSISTENT_STORAGE_SQLITE);
  g_free(cookie_path);
  g_free(data_dir);
  g_free(cache_dir);

  g_signal_connect(session, "download-started", G_CALLBACK(on_download_started), NULL);

  GtkWidget *window = gtk_application_window_new(app);
  gtk_window_set_title(GTK_WINDOW(window), APP_TITLE);
  gtk_window_set_default_size(GTK_WINDOW(window), 1240, 820);
  gtk_window_set_icon_name(GTK_WINDOW(window), APP_ID);

  GtkWidget *web_view_widget = GTK_WIDGET(g_object_new(
      WEBKIT_TYPE_WEB_VIEW, "network-session", session, NULL));
  WebKitWebView *web_view = WEBKIT_WEB_VIEW(web_view_widget);

  WebKitSettings *settings = webkit_web_view_get_settings(web_view);
  webkit_settings_set_enable_javascript(settings, TRUE);
  webkit_settings_set_enable_webgl(settings, TRUE);
  webkit_settings_set_enable_smooth_scrolling(settings, TRUE);
  webkit_settings_set_user_agent_with_application_details(
      settings, "SenasOsornoDesktop", "1.0");

  g_signal_connect(web_view, "decide-policy", G_CALLBACK(on_decide_policy), window);
  g_signal_connect(web_view, "create", G_CALLBACK(on_create_webview), window);
  g_signal_connect(web_view, "permission-request", G_CALLBACK(on_permission_request), window);
  g_signal_connect(web_view, "load-failed", G_CALLBACK(on_load_failed), window);

  GtkEventController *key_ctrl = gtk_event_controller_key_new();
  g_signal_connect(key_ctrl, "key-pressed", G_CALLBACK(on_key_pressed), web_view);
  gtk_widget_add_controller(window, key_ctrl);

  gtk_window_set_child(GTK_WINDOW(window), web_view_widget);
  webkit_web_view_load_uri(web_view, APP_URL);
  gtk_window_present(GTK_WINDOW(window));

  g_object_unref(session);
}

int main(int argc, char **argv) {
  GtkApplication *app =
      gtk_application_new(APP_ID, G_APPLICATION_DEFAULT_FLAGS);
  g_signal_connect(app, "activate", G_CALLBACK(on_activate), NULL);
  int status = g_application_run(G_APPLICATION(app), argc, argv);
  g_object_unref(app);
  return status;
}
