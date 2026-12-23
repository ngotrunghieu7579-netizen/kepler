// The app's windows are invisible, let clicks through and never take the focus, so the tests can
// run while someone works on the same PC. Set SHOW_TEST_WINDOWS=1 to watch them. Both Playwright
// configs import this: a config is loaded in every worker, so it covers each launch.
import { resolve } from "node:path";
import { _electron } from "@playwright/test";

if (!process.env.SHOW_TEST_WINDOWS) {
  const launch = _electron.launch.bind(_electron);
  _electron.launch = (options = {}) =>
    launch({
      ...options,
      args: ["-r", resolve(__dirname, "quiet-windows-preload.cjs"), ...(options.args ?? [])],
    });
}
