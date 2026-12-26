// Builds native/mac/build/glass.node on a Mac; does nothing anywhere else. It needs Apple's
// command line tools (xcode-select --install) with the macOS 26 SDK or later, not the Xcode app.
// The result runs from macOS 13: what is newer is looked up when it runs.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OLDEST_SDK = 26;

function build() {
  const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const source = join(desktop, "native", "mac");
  const out = join(source, "build");
  const module = join(out, "glass.node");
  const inputs = [
    join(source, "Glass.swift"),
    join(source, "bridge.c"),
    join(source, "Controls.swift"),
    fileURLToPath(import.meta.url),
  ];
  const built = existsSync(module) ? statSync(module).mtimeMs : 0;
  if (inputs.every((file) => statSync(file).mtimeMs < built)) return;

  let sdk;
  try {
    sdk = execFileSync("xcrun", ["--sdk", "macosx", "--show-sdk-version"], { encoding: "utf8" });
  } catch {
    throw new Error("Building Memento on a Mac needs Apple's tools: run xcode-select --install.");
  }
  if (Number.parseInt(sdk, 10) < OLDEST_SDK)
    throw new Error(
      `Building Memento on a Mac needs the macOS ${OLDEST_SDK} SDK or later; this Mac has ${sdk.trim()}. Update Xcode or its command line tools.`,
    );

  mkdirSync(out, { recursive: true });
  const headers = createRequire(import.meta.url)("node-api-headers").include_dir;
  const target = `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos13.0`;
  const object = join(out, "bridge.o");
  const run = (tool, args) =>
    execFileSync("xcrun", ["--sdk", "macosx", tool, ...args], { stdio: "inherit" });
  run("clang", [
    "-c",
    "-O2",
    "-Wall",
    "-Werror",
    "-target",
    target,
    "-I",
    headers,
    inputs[1],
    "-o",
    object,
  ]);
  run("swiftc", [
    "-O",
    "-parse-as-library",
    "-swift-version",
    "6",
    "-warnings-as-errors",
    "-target",
    target,
    "-emit-library",
    "-module-name",
    "MementoGlass",
    inputs[0],
    inputs[2],
    object,
    "-o",
    module,
    // Node-API's functions are in the app that loads this.
    "-Xlinker",
    "-undefined",
    "-Xlinker",
    "dynamic_lookup",
    // A name with no path from this computer in it.
    "-Xlinker",
    "-install_name",
    "-Xlinker",
    "@rpath/glass.node",
  ]);
}

if (process.platform === "darwin") {
  try {
    build();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
