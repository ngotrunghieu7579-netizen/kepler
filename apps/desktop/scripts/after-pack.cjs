// After electron-builder packs the app, and before it signs the Mac app (so the signature covers this):
// - electron-builder's copy rules always leave node_modules out of a copied folder, so the staged
//   back end (stage/kepler, with its node_modules) is copied into the resources folder's kepler\ here.
// - on a Mac, the Swift module behind the glass windows (native/mac/build/glass.node, built by
//   scripts/build-mac-glass.mjs) goes beside it: a native module can't be loaded from app.asar.
// - app-update.yml, the update feed electron-updater reads, is written beside it from the `publish`
//   block. electron-builder writes it only when it packs for an installer target, and `pnpm dist`
//   packs with `--dir` and then makes the installer `--prepackaged`, which runs no pack hooks, so
//   without this the Windows installer would ship with no feed.
// The resources folder: <appOutDir>\resources on Windows, <appOutDir>/Memento.app/Contents/Resources on
// a Mac (the same rule as resourcesDir in packages/backend/src/platform.ts; a test keeps them equal).
const { cpSync, existsSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

/**
 * The same keys electron-builder writes for the GitHub provider. Each value is a JSON string, which
 * is valid YAML: the cache folder name comes from the package name (@kepler/desktop), and a bare
 * value starting with @ is not.
 */
function updateFeed(context) {
  const publish = context.packager.config.publish;
  const config = Array.isArray(publish) ? publish[0] : publish;
  if (config?.provider !== "github" || !config.owner || !config.repo) {
    throw new Error("electron-builder.yml needs publish: { provider: github, owner, repo }.");
  }
  const feed = {
    owner: config.owner,
    repo: config.repo,
    provider: "github",
    releaseType: config.releaseType ?? "draft",
    updaterCacheDirName: context.packager.appInfo.updaterCacheDirName,
  };
  return Object.entries(feed)
    .map(([key, value]) => `${key}: ${JSON.stringify(String(value))}\n`)
    .join("");
}

/** The packed app's resources folder, for electron-builder's platform name ("win32", "darwin"). */
function resourcesDirOf(platformName, appOutDir, productFilename) {
  return platformName === "darwin" || platformName === "mas"
    ? join(appOutDir, `${productFilename}.app`, "Contents", "Resources")
    : join(appOutDir, "resources");
}

exports.resourcesDirOf = resourcesDirOf;

exports.default = async function afterPack(context) {
  const from = join(__dirname, "..", "stage", "kepler");
  if (!existsSync(join(from, "kepler.js"))) {
    throw new Error(`${from} has no kepler.js. Run \`pnpm stage:backend\` first.`);
  }
  const resources = resourcesDirOf(
    context.electronPlatformName,
    context.appOutDir,
    context.packager.appInfo.productFilename,
  );
  // verbatimSymlinks: a link stays as it was made, never rewritten to a path on the build machine.
  cpSync(from, join(resources, "kepler"), { recursive: true, verbatimSymlinks: true });
  if (context.electronPlatformName === "darwin") {
    const glass = join(__dirname, "..", "native", "mac", "build", "glass.node");
    if (!existsSync(glass)) throw new Error(`${glass} is missing. Run \`pnpm build\` first.`);
    cpSync(glass, join(resources, "glass.node"));
  }
  writeFileSync(join(resources, "app-update.yml"), updateFeed(context));
};
