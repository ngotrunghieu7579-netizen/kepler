/**
 * Whether this PC can draw the space. three.js draws with WebGL 2 only, so that is what is asked
 * for; a GPU that is blocklisted, or a driver that fails, answers null. The test context is
 * released at once, so it doesn't count against the browser's limit.
 */
export function isWebGLAvailable(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/** The name of the GPU (or software renderer) behind a context, or "" when it can't be read. */
export function rendererName(gl: WebGLRenderingContext | WebGL2RenderingContext): string {
  try {
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    return typeof name === "string" ? name : "";
  } catch {
    return "";
  }
}
