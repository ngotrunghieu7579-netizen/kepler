// After electron-builder packs the app:
// - electron-builder's copy rules always leave node_modules out of a copied folder, so the staged
//   back end (stage/kepler, with its node_modules) is copied into resources\kepler\ here instead.
// - resources\app-update.yml, the update feed electron-updater reads, is written here from the
//   `publish` block. electron-builder writes it only when it packs for an NSIS target, and `pnpm dist`
//   packs with `--dir` and then makes the installer `--prepackaged`, which runs no pack hooks, so
//   without this the installer would ship with no feed.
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

exports.default = async function afterPack(context) {
  const from = join(__dirname, "..", "stage", "kepler");
  if (!existsSync(join(from, "kepler.js"))) {
    throw new Error(`${from} has no kepler.js. Run \`pnpm stage:backend\` first.`);
  }
  cpSync(from, join(context.appOutDir, "resources", "kepler"), { recursive: true });
  writeFileSync(join(context.appOutDir, "resources", "app-update.yml"), updateFeed(context));
};
