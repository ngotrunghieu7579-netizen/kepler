// electron-builder's copy rules always leave node_modules out of a copied folder, so the staged
// back end (stage/kepler, with its node_modules) is copied into resources\kepler\ here instead.
const { cpSync, existsSync } = require("node:fs");
const { join } = require("node:path");

exports.default = async function afterPack(context) {
  const from = join(__dirname, "..", "stage", "kepler");
  if (!existsSync(join(from, "kepler.js"))) {
    throw new Error(`${from} has no kepler.js. Run \`pnpm stage:backend\` first.`);
  }
  cpSync(from, join(context.appOutDir, "resources", "kepler"), { recursive: true });
};
