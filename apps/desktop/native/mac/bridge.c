// The one function Glass.swift offers, as a Node-API module: it works in any Electron version, so it
// is never rebuilt for one.
#include <node_api.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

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

NAPI_MODULE_INIT() {
  napi_value function;
  napi_create_function(env, "attach", NAPI_AUTO_LENGTH, attach, NULL, &function);
  napi_set_named_property(env, exports, "attach", function);
  return exports;
}
