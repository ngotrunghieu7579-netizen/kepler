import { describe, expect, it } from "vitest";
import { contentSecurityPolicy } from "../src/main/csp";

// `'wasm-unsafe-eval'` contains the text "unsafe-eval", so look for the exact token.
const UNSAFE_EVAL = /(^|[\s;])'unsafe-eval'/;

describe("contentSecurityPolicy", () => {
  it("is strict in a packaged build", () => {
    const csp = contentSecurityPolicy({ dev: false });
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("font-src 'self' data:");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toMatch(UNSAFE_EVAL);
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
  });

  it("the packaged CSP allows WebGL and blob textures but no remote origins", () => {
    const csp = contentSecurityPolicy({ dev: false });
    // WebGL needs no source; three.js hands decoded textures over as blob URLs.
    expect(csp).toMatch(/img-src[^;]*blob:/);
    expect(csp).not.toMatch(/https?:/);
    expect(csp).not.toMatch(/(^|[\s;])\*/);
    expect(csp).not.toMatch(UNSAFE_EVAL);
  });

  it("refuses WebAssembly compilation and workers (planet surfaces are plain WebP, not KTX2)", () => {
    // The KTX2 transcoder needs 'wasm-unsafe-eval' and blob workers; Agreed 2026-12-04: keep the
    // policy strict instead.
    for (const dev of [false, true]) {
      const csp = contentSecurityPolicy({ dev });
      expect(csp).not.toContain("wasm-unsafe-eval");
      expect(csp).not.toContain("worker-src");
    }
  });

  it("leaves frame-ancestors out of the meta tag policy (Chromium logs it as an error there)", () => {
    expect(contentSecurityPolicy({ dev: false, meta: true })).not.toContain("frame-ancestors");
    // As a response header it works, so the header keeps it.
    expect(contentSecurityPolicy({ dev: false })).toContain("frame-ancestors 'none'");
  });

  it("allows Vite's dev server only in development", () => {
    const csp = contentSecurityPolicy({ dev: true });
    expect(csp).toMatch(/connect-src[^;]*ws:/);
    expect(csp).toMatch(/script-src[^;]*'unsafe-inline'/);
  });
});
