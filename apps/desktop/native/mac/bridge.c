// Node-API keeps the same Swift module usable across Electron versions.
#include <node_api.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <stdlib.h>

int32_t memento_glass_attach(void *view, double radius, bool blur);

/* attach(handle: Buffer, radius: number, blur: boolean): number. 0: nothing was attached. */
static napi_value attach(napi_env env, napi_callback_info info) {
  size_t count = 3, size = 0;
  napi_value args[3], result;
  void *bytes = NULL, *view = NULL;
  double radius = 0;
  bool blur = false, buffer = false;
  int32_t kind = 0;
  /* BrowserWindow.getNativeWindowHandle(): a buffer that holds the NSView's address. */
  if (napi_get_cb_info(env, info, &count, args, NULL, NULL) == napi_ok && count == 3 &&
      napi_is_buffer(env, args[0], &buffer) == napi_ok && buffer &&
      napi_get_buffer_info(env, args[0], &bytes, &size) == napi_ok && size == sizeof view &&
      napi_get_value_double(env, args[1], &radius) == napi_ok &&
      napi_get_value_bool(env, args[2], &blur) == napi_ok) {
    memcpy(&view, bytes, sizeof view);
    if (view) kind = memento_glass_attach(view, radius, blur);
  }
  napi_create_int32(env, kind, &result);
  return result;
}

char *memento_colors(void);
bool memento_search(void *view, const char *json, void (*emit)(const char *));

static napi_value colors(napi_env env, napi_callback_info info) {
  napi_value result;
  char *json = memento_colors();
  napi_create_string_utf8(env, json ? json : "null", NAPI_AUTO_LENGTH, &result);
  free(json);
  return result;
}

/* AppKit calls outside a JS execution context. Re-enter Electron via its event loop, even when
   the event was caused by a synchronous JS focus request. Only the main process loads this. */
static napi_threadsafe_function events = NULL;

static void deliver(napi_env env, napi_value callback, void *context, void *payload) {
  if (env && callback) {
    napi_value receiver, json;
    napi_get_undefined(env, &receiver);
    napi_create_string_utf8(env, payload, NAPI_AUTO_LENGTH, &json);
    napi_call_function(env, receiver, callback, 1, &json, NULL);
  }
  free(payload);
}

static void emit(const char *json) {
  if (!events) return;
  char *payload = strdup(json);
  if (payload && napi_call_threadsafe_function(events, payload, napi_tsfn_nonblocking) != napi_ok)
    free(payload);
}

static void stop(void *data) {
  if (events) napi_release_threadsafe_function(events, napi_tsfn_abort);
  events = NULL;
}

static napi_value listen(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value callback, name, result;
  napi_create_string_utf8(env, "MementoControls", NAPI_AUTO_LENGTH, &name);
  bool ok = !events && napi_get_cb_info(env, info, &count, &callback, NULL, NULL) == napi_ok &&
      count == 1 && napi_create_threadsafe_function(env, callback, NULL, name, 0, 1,
          NULL, NULL, NULL, deliver, &events) == napi_ok;
  if (ok) {
    napi_unref_threadsafe_function(env, events);
    napi_add_env_cleanup_hook(env, stop, NULL);
  }
  napi_get_boolean(env, ok, &result);
  return result;
}

static napi_value search(napi_env env, napi_callback_info info) {
  size_t count = 2, size = 0, length = 0;
  napi_value args[2], result;
  void *bytes = NULL, *view = NULL;
  bool buffer = false, ok = false;
  if (events && napi_get_cb_info(env, info, &count, args, NULL, NULL) == napi_ok && count == 2 &&
      napi_is_buffer(env, args[0], &buffer) == napi_ok && buffer &&
      napi_get_buffer_info(env, args[0], &bytes, &size) == napi_ok && size == sizeof view &&
      napi_get_value_string_utf8(env, args[1], NULL, 0, &length) == napi_ok) {
    memcpy(&view, bytes, sizeof view);
    char *json = malloc(length + 1);
    if (view && json && napi_get_value_string_utf8(env, args[1], json, length + 1, NULL) == napi_ok)
      ok = memento_search(view, json, emit);
    free(json);
  }
  napi_get_boolean(env, ok, &result);
  return result;
}

NAPI_MODULE_INIT() {
  const napi_property_descriptor methods[] = {
    {"attach", NULL, attach, NULL, NULL, NULL, napi_default, NULL},
    {"colors", NULL, colors, NULL, NULL, NULL, napi_default, NULL},
    {"search", NULL, search, NULL, NULL, NULL, napi_default, NULL},
    {"listen", NULL, listen, NULL, NULL, NULL, napi_default, NULL}
  };
  napi_define_properties(env, exports, sizeof methods / sizeof methods[0], methods);
  return exports;
}
