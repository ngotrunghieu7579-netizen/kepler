// Renders the app icon from build/icon.svg (and build/icon-small.svg for 32 px and below) into
// build/icon.ico (Windows: the installer, Memento.exe and the taskbar) and build/icon.png (the
// window icon). Run with Electron, so no extra image library is needed:
//   pnpm --filter @kepler/desktop icon
// Each size is drawn from the vector at that size, never scaled down from a big bitmap.
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { app, BrowserWindow } = require("electron");

const build = join(__dirname, "..", "build");
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const SMALL_MAX = 32;
const PNG_SIZE = 1024;

/** One PNG of the SVG at `size` px, drawn on a canvas in a hidden window. */
async function render(win, svg, size) {
  const url = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  const dataUrl = await win.webContents.executeJavaScript(`
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = c.height = ${size};
        c.getContext("2d").drawImage(img, 0, 0, ${size}, ${size});
        resolve(c.toDataURL("image/png"));
      };
      img.onerror = () => reject(new Error("the SVG did not load"));
      img.src = ${JSON.stringify(url)};
    })`);
  return Buffer.from(dataUrl.split(",")[1], "base64");
}

/** An ICO file whose entries are PNGs (Windows Vista and later read these at every size). */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + 16 * images.length;
  for (const { size, png } of images) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    entries.push(e);
    offset += png.length;
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
    await win.loadURL("about:blank");
    const big = readFileSync(join(build, "icon.svg"), "utf8");
    const small = readFileSync(join(build, "icon-small.svg"), "utf8");
    const images = [];
    for (const size of ICO_SIZES) {
      images.push({ size, png: await render(win, size <= SMALL_MAX ? small : big, size) });
    }
    writeFileSync(join(build, "icon.ico"), ico(images));
    writeFileSync(join(build, "icon.png"), await render(win, big, PNG_SIZE));
    console.log(
      `Wrote build/icon.ico (${ICO_SIZES.join(", ")} px) and build/icon.png (${PNG_SIZE} px).`,
    );
    app.quit();
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
