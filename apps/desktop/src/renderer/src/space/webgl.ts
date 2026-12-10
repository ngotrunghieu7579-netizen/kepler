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
