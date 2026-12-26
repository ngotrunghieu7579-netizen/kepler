// What goes into the Windows installer and the Mac app. Two levels:
//
// - Always (part of `pnpm test`, fast, no build, no network): the inputs that decide what is packed.
//   electron-builder.yml packs only out/ and package.json and never names a font, the back end is
//   copied to resources/kepler beside host.js, no .otf or .ttf is in the renderer's sources or in out/.
// - Opt-in, KEPLER_PACKAGE_TEST=1 (`pnpm --filter @kepler/desktop check:package`; `pnpm dist` runs it
//   before it makes the installer): builds everything first (`pnpm build`, then `pack:dir`), so it
//   can never pass on a stale build, then checks the unpacked build this machine makes
//   (release/win-unpacked on Windows, release/mac-arm64/Memento.app on a Mac): kepler.js beside
//   host.js, this platform's native binaries, no proprietary font in the folders or inside app.asar
//   (by extension, and by name and content hash against fonts/ or KEPLER_FONTS_DIR), `kepler doctor`
//   under the app's own executable, the update feed (app-update.yml) with electron-updater bundled,
//   and on a Mac a valid (ad-hoc) signature. It takes a few minutes and about 500 MB, and needs the
//   network on a cold run.
import { execSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { resourcesDir } from "../../../packages/backend/src/platform";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(desktop, "..", "..");
const FONT_EXT = /\.(otf|ttf)$/i;
// Line ends normalized, so a checkout with CRLF reads the same.
const read = (...parts: string[]) =>
  readFileSync(join(desktop, ...parts), "utf8").replaceAll("\r\n", "\n");

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(path));
    else files.push(path);
  }
  return files;
}

/** js-yaml as electron-updater itself loads it: the parser the installed app reads app-update.yml with. */
function loadYaml(text: string): unknown {
  const fromHere = createRequire(import.meta.url);
  const fromUpdater = createRequire(fromHere.resolve("electron-updater"));
  return (fromUpdater("js-yaml") as { load(t: string): unknown }).load(text);
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

describe("what the installer is made from (always checked)", () => {
  const config = read("electron-builder.yml");

  it("packs only out/ and package.json into app.asar, and names no font and no extra folder", () => {
    const files = config.match(/^files:\n((?:[ \t]+- .*\n)+)/m)?.[1];
    expect(files, "a files: list").toBeDefined();
    const globs = (files as string).split("\n").flatMap((l) => {
      const m = l.match(/^\s+- "?([^"]*)"?\s*$/);
      return m ? [m[1] as string] : [];
    });
    expect(globs.filter((g) => !g.startsWith("!"))).toEqual(["out/**/*", "package.json"]);
    expect(config).not.toMatch(/^(extraResources|extraFiles|asarUnpack):/m);
    expect(config).not.toMatch(/fonts|\.otf|\.ttf/i);
  });

  it("copies the staged back end to resources/kepler, where the app looks for host.js beside kepler.js", () => {
    expect(config).toMatch(/^afterPack: scripts\/after-pack\.cjs$/m);
    expect(read("scripts", "after-pack.cjs")).toContain('cpSync(from, join(resources, "kepler")');
    // No link inside the app may point at the build machine (a Mac's signature check fails on one).
    expect(read("scripts", "after-pack.cjs")).toContain("verbatimSymlinks: true");
    expect(read("scripts", "stage-backend.mjs")).toContain(
      'join(deployDir, "node_modules", ".bin")',
    );
    // stage/kepler gets the back end's dist flat (kepler.js and host.js at its top) and its node_modules.
    const stage = read("scripts", "stage-backend.mjs");
    expect(stage).toContain(
      'cpSync(join(deployDir, "dist"), out, { recursive: true, verbatimSymlinks: true })',
    );
    expect(read("src", "main", "paths.ts")).toContain(
      'join(process.resourcesPath, "kepler", "host.js")',
    );
  });

  it("updates from this repo's GitHub Releases, but electron-builder never publishes anything itself", () => {
    expect(config).toMatch(
      /^publish:\n {2}provider: github\n {2}owner: ngotrunghieu7579-netizen\n {2}repo: memento\n/m,
    );
    expect(config).toMatch(/^\s+differentialPackage: true$/m);
    // electron-builder writes the feed only when packing for NSIS; dist packs --dir, then --prepackaged.
    expect(read("scripts", "after-pack.cjs")).toContain(
      'writeFileSync(join(resources, "app-update.yml"), updateFeed(context))',
    );
    const pkg = JSON.parse(read("package.json"));
    // Bundled into out/main by electron-vite: node_modules are not packed (files: above).
    expect(Object.keys(pkg.devDependencies)).toContain("electron-updater");
    expect(Object.keys(pkg.dependencies)).not.toContain("electron-updater");
    // Every electron-builder call: on CI with a tag it would otherwise upload by itself.
    const calls = Object.values(pkg.scripts as Record<string, string>).filter((s) =>
      s.includes("electron-builder "),
    );
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).toContain("--publish never");
  });

  it("stages the back end where the app finds it on each platform (after-pack.cjs and platform.ts agree)", () => {
    const { resourcesDirOf } = createRequire(import.meta.url)(
      join(desktop, "scripts", "after-pack.cjs"),
    ) as { resourcesDirOf: (platform: string, appOutDir: string, name: string) => string };
    const slash = (p: string) => p.replaceAll("\\", "/");
    expect(slash(resourcesDirOf("darwin", "/r/mac-arm64", "Memento"))).toBe(
      resourcesDir("darwin", "/r/mac-arm64/Memento.app/Contents/MacOS/Memento"),
    );
    expect(slash(resourcesDirOf("win32", "/r/win-unpacked", "Memento"))).toBe(
      slash(resourcesDir("win32", "/r/win-unpacked/Memento.exe")),
    );
  });

  it("builds the Mac app for Apple silicon only, signed ad hoc, as a dmg and a zip", () => {
    const mac = config.match(/^mac:\n((?:[ \t]+.*\n)+)/m)?.[1] ?? "";
    expect(mac).toMatch(/^\s+identity: "-"$/m);
    expect(mac).toMatch(/^\s+hardenedRuntime: false$/m);
    expect(mac.match(/^\s+- target: (\w+)\n\s+arch: (\w+)$/gm)).toEqual([
      "    - target: dmg\n      arch: arm64",
      "    - target: zip\n      arch: arm64",
    ]);
    // electron-builder's own placeholders, not template strings.
    const v = (name: string) => `$\{${name}}`;
    expect(mac).toContain(`artifactName: Memento-${v("version")}-mac-${v("arch")}.${v("ext")}`);
    expect(config).toContain(`artifactName: Memento-Setup-${v("version")}.${v("ext")}`);
    const pkg = JSON.parse(read("package.json"));
    // The Windows installer is still made from the checked folder; the Mac build is not prepackaged.
    expect(pkg.scripts.dist).toContain("--prepackaged release/win-unpacked");
    expect(pkg.scripts["dist:mac"]).not.toContain("--prepackaged");
  });

  it("keeps the install location and legacy Kepler.exe launch path for connected agents", () => {
    // Per user (%LOCALAPPDATA%\Programs\Memento), no choice of folder, no elevation: an update reuses
    // the registered InstallLocation, so the paths connect wrote stay valid.
    expect(config).toMatch(/^\s+perMachine: false$/m);
    expect(config).toMatch(/^\s+allowToChangeInstallationDirectory: false$/m);
    expect(config).toMatch(/^\s+allowElevation: false$/m);
    expect(config).toMatch(/^productName: Memento$/m);
    const script = readFileSync(join(desktop, "build", "installer.nsh"), "utf8");
    expect(script).toContain('CreateHardLinkW(w "$INSTDIR\\Kepler.exe", w "$INSTDIR\\Memento.exe"');
    expect(script).toContain('StrCpy $R9 "$PROFILE\\Kepler"');
    expect(config).toMatch(/^appId: app\.kepler\.desktop$/m);
  });

  it("keeps an install and an update quick: few files, and an update that ends Memento's processes and shows only its progress", () => {
    // Every file is unpacked, copied and scanned one by one: the count is what makes an update slow.
    expect(config).toMatch(/^electronLanguages:\n {2}- en-US\n/m);
    const stage = read("scripts", "stage-backend.mjs");
    expect(stage).toContain("pruneNodeModules(nm)");
    expect(stage).toContain('"onnxruntime-web"');
    const nsh = read("build", "installer.nsh");
    // An update or a silent run ends every process from the install folder (a `kepler mcp` left
    // running would serve the old code); by hand it asks instead.
    expect(nsh).toMatch(/\$\{If\} \$\{Silent\}\n\s+\$\{OrIf\} \$\{isUpdated\}/);
    expect(nsh).toContain("Stop-Process -Force");
    // The installer is 32-bit: its own $SYSDIR PowerShell can't read a 64-bit Memento.exe's path
    // and saw nothing (found 2026-12-17), so the check runs the 64-bit one through Sysnative.
    expect(nsh).toContain("$WINDIR\\Sysnative\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(nsh).not.toMatch(/nsExec::ExecToStack `"\$SYSDIR/);
    // The progress window stays in front: it opened behind other windows.
    expect(nsh).toContain("!define MUI_CUSTOMFUNCTION_GUIINIT keplerGuiInit");
    // The Finish page skips itself on an update and opens Memento again.
    // No page waits for a click on an update: not "who is this for", not Finish.
    expect(nsh).toContain("!macro customInstallMode");
    expect(nsh).toContain("!macro customFinishPage");
    expect(nsh).toContain("!define MUI_PAGE_CUSTOMFUNCTION_PRE keplerFinishPre");
    expect(read("src", "main", "updates.ts")).toContain("updater.quitAndInstall(false, true)");
  });

  it("has no .otf or .ttf in the app's sources (the renderer's public folder is copied into out/)", () => {
    expect(walk(join(desktop, "src")).filter((f) => FONT_EXT.test(f))).toEqual([]);
  });

  const out = join(desktop, "out");
  it.skipIf(!existsSync(out))(
    `has no .otf or .ttf in out/, the folder app.asar is made from${existsSync(out) ? "" : " (skipped: no out/ yet, run pnpm build)"}`,
    () => {
      expect(walk(out).filter((f) => FONT_EXT.test(f))).toEqual([]);
    },
  );
});

/** The files inside an asar archive: header JSON after 16 bytes of sizes, file data after the header. */
function asarEntries(file: string): { path: string; unpacked: boolean; bytes: () => Buffer }[] {
  const buf = readFileSync(file);
  const dataStart = 8 + buf.readUInt32LE(4);
  const jsonLength = buf.readUInt32LE(12);
  type Node = { files?: Record<string, Node>; offset?: string; size?: number; unpacked?: boolean };
  const tree = JSON.parse(buf.subarray(16, 16 + jsonLength).toString("utf8")) as Node;
  const entries: { path: string; unpacked: boolean; bytes: () => Buffer }[] = [];
  const visit = (node: Node, prefix: string): void => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      if (child.files) {
        visit(child, `${prefix}${name}/`);
        continue;
      }
      const start = dataStart + Number(child.offset ?? 0);
      entries.push({
        path: `${prefix}${name}`,
        unpacked: Boolean(child.unpacked),
        bytes: () => buf.subarray(start, start + (child.size ?? 0)),
      });
    }
  };
  visit(tree, "");
  return entries;
}

/** The proprietary fonts on this PC: the repo's fonts/ folder, or KEPLER_FONTS_DIR. */
function localFonts(): string[] {
  const dir = process.env.KEPLER_FONTS_DIR || join(repo, "fonts");
  return existsSync(dir) ? walk(dir).filter((f) => FONT_EXT.test(f)) : [];
}

/** Where `pack:dir` puts the app on this machine, and what native files it must carry. */
const MAC = process.platform === "darwin";
const LAYOUT = MAC
  ? {
      unpacked: join(desktop, "release", `mac-${process.arch}`),
      exe: join(
        desktop,
        "release",
        `mac-${process.arch}`,
        "Memento.app",
        "Contents",
        "MacOS",
        "Memento",
      ),
      natives: [
        `better-sqlite3/prebuilds/darwin-${process.arch}.node`,
        `sqlite-vec-darwin-${process.arch}/vec0.dylib`,
        `onnxruntime-node/bin/napi-v6/darwin/${process.arch}/onnxruntime_binding.node`,
      ],
      keyring: `keyring-darwin-${process.arch}`,
      updater: "MacUpdater",
    }
  : {
      unpacked: join(desktop, "release", "win-unpacked"),
      exe: join(desktop, "release", "win-unpacked", "Memento.exe"),
      natives: [
        "better-sqlite3/prebuilds/win32-x64.node",
        "sqlite-vec-windows-x64/vec0.dll",
        "onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node",
      ],
      keyring: "keyring-win32-x64",
      updater: "NsisUpdater",
    };

describe.runIf(process.env.KEPLER_PACKAGE_TEST === "1")(
  "the unpacked app, freshly built (KEPLER_PACKAGE_TEST=1)",
  () => {
    const unpacked = LAYOUT.unpacked;
    const resources = resourcesDir(process.platform, LAYOUT.exe);
    const backend = join(resources, "kepler");
    const asar = join(resources, "app.asar");
    const fonts = localFonts();

    beforeAll(() => {
      // Always from scratch: the back end and the app (electron-vite), then the unpacked build.
      execSync("pnpm build", { cwd: repo, stdio: "inherit", timeout: 300_000 });
      execSync("pnpm run pack:dir", { cwd: desktop, stdio: "inherit", timeout: 540_000 });
    }, 900_000);

    it("is the build just made: its back end and app.asar match packages/backend/dist and out/", () => {
      for (const file of ["kepler.js", "host.js"]) {
        const built = readFileSync(join(repo, "packages", "backend", "dist", file));
        expect(sha256(readFileSync(join(backend, file))), file).toBe(sha256(built));
      }
      // Also proves the asar reader below finds each entry's bytes.
      const entries = asarEntries(asar);
      for (const file of ["out/main/index.js", "out/preload/index.js", "out/renderer/index.html"]) {
        const entry = entries.find((e) => e.path === file);
        expect(entry, file).toBeDefined();
        expect(sha256((entry as { bytes: () => Buffer }).bytes()), file).toBe(
          sha256(readFileSync(join(desktop, file))),
        );
      }
    });

    it("has kepler.js beside host.js, as ES modules", () => {
      expect(existsSync(join(backend, "kepler.js"))).toBe(true);
      expect(existsSync(join(backend, "host.js"))).toBe(true);
      expect(JSON.parse(readFileSync(join(backend, "package.json"), "utf8")).type).toBe("module");
    });

    it("carries the licences of the packages bundled into its .js files", () => {
      const text = readFileSync(join(backend, "THIRD-PARTY-LICENSES.txt"), "utf8");
      for (const name of ["@anthropic-ai/sdk", "@google/genai", "openai"])
        expect(text).toMatch(new RegExp(`^${name} \\d`, "m"));
    });

    it("carries this platform's native modules as plain files, outside app.asar", () => {
      const nm = join(backend, "node_modules");
      for (const file of LAYOUT.natives) {
        expect(existsSync(join(nm, file)), file).toBe(true);
      }
      expect(readdirSync(join(nm, "@napi-rs")).some((d) => d.startsWith(LAYOUT.keyring))).toBe(
        true,
      );
      // The other platforms are left out (about 250 MB).
      expect(existsSync(join(nm, "onnxruntime-node/bin/napi-v6/linux"))).toBe(false);
      expect(existsSync(join(nm, "better-sqlite3/prebuilds/linux-x64.node"))).toBe(false);
    });

    it("carries the Mac glass module beside the back end, and only on a Mac", () => {
      expect(existsSync(join(resources, "glass.node"))).toBe(MAC);
    });

    it("has few files: no maps, typings or readmes in the back end, and one Chromium language", () => {
      const files = walk(unpacked);
      // 2026-12-17: 6,982 files before the prune made each update take a minute or more.
      expect(files.length, "files in the unpacked app").toBeLessThan(2_600);
      const nm = join(backend, "node_modules");
      expect(existsSync(join(nm, "onnxruntime-web"))).toBe(false);
      const unused = walk(nm).filter(
        (f) =>
          /\.(map|ts|mts|cts|md|markdown)$/i.test(f) &&
          !/licen[cs]e|copying|notice/i.test(basename(f)),
      );
      expect(unused).toEqual([]);
      if (!MAC) expect(readdirSync(join(unpacked, "locales"))).toEqual(["en-US.pak"]);
    });

    it("has no .otf or .ttf anywhere, in the folders or inside app.asar", () => {
      expect(walk(unpacked).filter((f) => FONT_EXT.test(f))).toEqual([]);
      expect(asarEntries(asar).filter((e) => FONT_EXT.test(e.path))).toEqual([]);
    });

    it.skipIf(fonts.length === 0)(
      `contains none of the local fonts by name or by content, in the folders or inside app.asar${fonts.length ? "" : " (skipped: no fonts/ folder and no KEPLER_FONTS_DIR to compare against)"}`,
      () => {
        const names = new Set(fonts.map((f) => basename(f).toLowerCase()));
        const sizes = new Set(fonts.map((f) => statSync(f).size));
        const hashes = new Set(fonts.map((f) => sha256(readFileSync(f))));
        const files = walk(unpacked);
        const packed = asarEntries(asar).filter((e) => !e.unpacked); // unpacked ones are in `files`
        expect(files.filter((f) => names.has(basename(f).toLowerCase()))).toEqual([]);
        expect(packed.filter((e) => names.has(basename(e.path).toLowerCase()))).toEqual([]);
        // Same bytes under another name.
        const sameFile = files.filter(
          (f) => sizes.has(statSync(f).size) && hashes.has(sha256(readFileSync(f))),
        );
        const sameEntry = packed.filter((e) => {
          const bytes = e.bytes();
          return sizes.has(bytes.length) && hashes.has(sha256(bytes));
        });
        expect(sameFile).toEqual([]);
        expect(sameEntry.map((e) => e.path)).toEqual([]);
      },
    );

    it("has the update feed file, pointing at this repo's GitHub Releases", () => {
      const text = readFileSync(join(resources, "app-update.yml"), "utf8");
      // Parsed as electron-updater parses it (js-yaml), so a value YAML can't read fails here.
      const feed = loadYaml(text) as Record<string, string>;
      expect(feed).toMatchObject({
        provider: "github",
        owner: "ngotrunghieu7579-netizen",
        repo: "memento",
      });
      expect(feed.updaterCacheDirName).toMatch(/updater$/);
    });

    it("bundles electron-updater into the main process (no node_modules are packed)", () => {
      const main = asarEntries(asar).find((e) => e.path === "out/main/index.js");
      expect(main, "out/main/index.js in app.asar").toBeDefined();
      const text = main?.bytes().toString("utf8") ?? "";
      expect(text).not.toMatch(/require\(["']electron-updater["']\)/);
      expect(text).toContain(LAYOUT.updater);
    });

    it.runIf(MAC)(
      "is signed ad hoc, and the signature covers the back end staged before signing",
      () => {
        const app = join(unpacked, "Memento.app");
        const verify = spawnSync("codesign", ["--verify", "--deep", "--strict", app], {
          encoding: "utf8",
        });
        expect(verify.status, verify.stderr).toBe(0);
        const info = spawnSync("codesign", ["-dv", app], { encoding: "utf8" });
        expect(info.stderr).toMatch(/Signature=adhoc/);
      },
    );

    it("runs kepler from where it is installed, under Electron's runtime (ELECTRON_RUN_AS_NODE=1 <app> kepler.js doctor)", () => {
      const data = mkdtempSync(join(tmpdir(), "kepler-package-"));
      try {
        const r = spawnSync(LAYOUT.exe, [join(backend, "kepler.js"), "doctor"], {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", KEPLER_DATA_DIR: data },
          encoding: "utf8",
          timeout: 60_000,
          windowsHide: true,
        });
        expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
        expect(r.stdout).toContain("Electron");
        expect(r.stdout).toMatch(/SQLite:\s+3\./);
        expect(r.stdout).toMatch(/sqlite-vec:\s+v/);
        expect(r.stdout).toMatch(/Embedding:\s+ok/);
      } finally {
        rmSync(data, { recursive: true, force: true });
      }
    }, 90_000);
  },
);
