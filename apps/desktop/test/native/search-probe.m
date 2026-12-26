// Playwright sees the Chromium page only. Inspect AppKit in the hidden Electron
// window and exercise the real field editor without focusing the application.
#import <AppKit/AppKit.h>
#include <node_api.h>

static void inspect(NSView *view, NSView *root, NSMutableArray *out, BOOL type) {
    if (view.hidden) return;
    if ([view isKindOfClass:NSSearchField.class]) {
        NSSearchField *field = (NSSearchField *)view;
        NSRect rect = [root convertRect:field.bounds fromView:field];
        NSPoint center = NSMakePoint(NSMidX(rect), NSMidY(rect));
        NSView *hit = [root hitTest:[root convertPoint:center toView:root.superview]];
        if (type && [field.placeholderString isEqualToString:@"Search skills"]) {
            [field.window makeFirstResponder:field];
            [field.currentEditor insertText:@"needle"];
        }
        [out addObject:@{@"name": field.placeholderString ?: @"",
                         @"text": field.stringValue,
                         @"hit": @([hit isDescendantOf:field]),
                         @"x": @(center.x),
                         @"y": @(root.isFlipped ? center.y : NSHeight(root.bounds) - center.y)}];
        return;
    }
    for (NSView *child in view.subviews.copy) inspect(child, root, out, type);
}

static napi_value probe(napi_env env, napi_callback_info info) {
    size_t count = 2, size = 0;
    napi_value args[2], result;
    void *bytes = NULL;
    bool type = false;
    napi_get_cb_info(env, info, &count, args, NULL, NULL);
    if (count != 2 || napi_get_buffer_info(env, args[0], &bytes, &size) != napi_ok ||
        size != sizeof(void *) || napi_get_value_bool(env, args[1], &type) != napi_ok) return NULL;
    NSView *root = (__bridge NSView *)*(void **)bytes;
    NSMutableArray *fields = [NSMutableArray array];
    inspect(root, root, fields, type);
    NSData *data = [NSJSONSerialization dataWithJSONObject:fields options:0 error:nil];
    napi_create_string_utf8(env, data.bytes, data.length, &result);
    return result;
}
NAPI_MODULE_INIT() {
    napi_value fn;
    napi_create_function(env, "probe", NAPI_AUTO_LENGTH, probe, NULL, &fn);
    return fn;
}
