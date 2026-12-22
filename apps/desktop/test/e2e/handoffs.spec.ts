import { createRequire } from "node:module";
import { resolve } from "node:path";
import { _electron, expect, test } from "@playwright/test";
import { call, connect, makeSandbox } from "./seed";

const desktop = resolve(__dirname, "../..");
const cli = resolve(desktop, "../../packages/backend/dist/kepler.js");
test("a local handoff survives restart and changes hands via MCP", async () => {
  const box = makeSandbox();
  let copiedId: string | undefined;
  const launch = () =>
    _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [desktop],
      env: box.env,
    });
  try {
    const app = await launch();
    try {
      const w = await app.firstWindow();

      await w.getByRole("button", { name: "You & General" }).click();
      await w.getByRole("tab", { name: "Handoffs" }).click();
      await expect(w.getByText("No handoffs yet")).toBeVisible();
      await w.getByRole("button", { name: "New handoff", exact: true }).click();
      await w.getByLabel("Title", { exact: true }).fill("Research report");
      await w.getByRole("button", { name: "Open handoff" }).click();
      await expect(w.getByRole("alert")).toContainText("objective");
      await w.getByLabel("Objective", { exact: true }).fill("Check the interview transcript");
      await w.getByRole("button", { name: "Add task" }).click();
      await w.getByLabel("Task 1", { exact: true }).fill("Check page 2");
      await w.getByText("Task details and verification").click();
      await w.getByLabel("Task 1 details").fill("Compare the quote to the interview recording.");
      await w
        .getByLabel("Task 1 verification")
        .fill("The quote should match the recording word for word.");
      await w.getByRole("button", { name: "Open handoff" }).click();
      // Capture the write inside this test window without replacing the user's clipboard.
      await w.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (text: string) => {
              document.body.dataset.prompt = text;
            },
          },
        });
      });
      const copy = w
        .getByRole("complementary")
        .getByRole("button", { name: "Copy continuation prompt" });
      await copy.focus();
      await w.keyboard.press("Enter");
      await expect(w.getByText("Continuation prompt copied")).toBeAttached();
      const prompt = await w.evaluate(() => document.body.dataset.prompt);
      copiedId = prompt?.match(/handoff_get with \{"id":"([\da-f-]+)"\}/)?.[1];
      expect(copiedId).toBeTruthy();
      expect(prompt).not.toContain("Research report");
      await expect(copy).toBeFocused();
      await expect(w.getByRole("button", { name: "Claim", exact: true })).toHaveCount(0);
      await w.getByRole("button", { name: "Tasks", exact: true }).click();
      await expect(w.getByText("Compare the quote to the interview recording.")).toBeVisible();
      await expect(
        w.getByText("The quote should match the recording word for word."),
      ).toBeVisible();
      await w.getByRole("checkbox", { name: "Check page 2" }).click();
      await expect(w.getByText("1 of 1", { exact: true })).toBeVisible();
      await expect(w.getByRole("checkbox", { name: "Check page 2" })).toBeFocused();
      await w.getByRole("button", { name: "Context", exact: true }).click();
      await w.getByLabel("Upload attachment").setInputFiles({
        name: "notes.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("**Verified excerpt**"),
      });
      const filename = w.getByText("notes.md", { exact: true });
      await filename.click();
      const preview = w.getByRole("dialog", { name: "notes.md" });
      await expect(preview).toBeVisible();
      await expect(w.getByText("Verified excerpt", { exact: true })).toBeVisible();
      await w.keyboard.press("Escape");
      await expect(preview).not.toBeVisible();
      const trigger = w.getByRole("button", { name: "Preview", exact: true });
      await expect(trigger).toBeFocused();
      await w.keyboard.press("Enter");
      await expect(preview).toBeVisible();
      await w.mouse.click(8, 8);
      await expect(preview).not.toBeVisible();
      await expect(trigger).toBeFocused();
      await w.getByRole("button", { name: "Overview", exact: true }).click();
      const evidence = w.getByRole("region", { name: "Supporting evidence" });
      await evidence.scrollIntoViewIfNeeded();
      const openNote = evidence.getByRole("button", { name: "Preview notes.md" });
      await openNote.focus();
      await w.keyboard.press("Enter");
      await expect(preview).toBeVisible();
      await expect(w.getByText("Verified excerpt", { exact: true })).toBeVisible();
      await w.keyboard.press("Escape");
      await expect(openNote).toBeFocused();
      await w.getByRole("button", { name: "Context", exact: true }).click();
      // One second of 16x16 black VP8 frames, generated locally with ffmpeg.
      const video = Buffer.from(
        "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAI5EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEyTbuMU6uEHFO7a1OsggIj7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDJEiYhAj0AAAAAAABZUrmvXrgEAAAAAAABO14EBc8WIsAk4VAaIMnqcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QO5rKA4JCwgRC6gRCagQJVsIRVuYEBVe6BAOwBAAAAAAAAAgAAElTDZ/pzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYzLjEuMTAyc3PVY8CLY8WIsAk4VAaIMnpnyKBFo4dFTkNPREVSRIeTTGF2YzYzLjEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDEuMDAwMDAwMDAwAB9DtnXt54EAo6OBAACAEAIAnQEqEAAQAABHCIWFiIWEiAICAAwNYAD+/6tQgKOVgQD6ALEBAAUQrAAYABhYL/QACAAAo5WBAfQAsQEABRCsABgAGFgv9AAIAACjlYEC7gCxAQAFEKwAGAAYWC/0AAgAABxTu2uRu4+zgQC3iveBAfGCAbHwgQM=",
        "base64",
      );
      const wav = Buffer.alloc(844, 128);
      wav.write("RIFF");
      wav.writeUInt32LE(836, 4);
      wav.write("WAVEfmt ", 8);
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(8000, 24);
      wav.writeUInt32LE(8000, 28);
      wav.writeUInt16LE(1, 32);
      wav.writeUInt16LE(8, 34);
      wav.write("data", 36);
      wav.writeUInt32LE(800, 40);
      for (const file of [
        { name: "excerpt.png", mimeType: "image/png", buffer: await w.screenshot() },
        {
          name: "excerpt.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from(
            await app.evaluate(async ({ BrowserWindow }) => {
              const win = BrowserWindow.getAllWindows()[0];
              if (!win) throw Error("No window");
              return (await win.webContents.printToPDF({})).toString("base64");
            }),
            "base64",
          ),
        },
        {
          name: "sample.ts",
          mimeType: "text/plain",
          buffer: Buffer.from("const verified = true;"),
        },
        { name: "console.log", mimeType: "text/plain", buffer: Buffer.from("Local check passed") },
        { name: "sample.wav", mimeType: "audio/wav", buffer: wav },
        { name: "sample.webm", mimeType: "video/webm", buffer: video },
      ]) {
        await w.getByLabel("Upload attachment").setInputFiles(file);
        const row = w
          .locator("div")
          .filter({ has: w.getByText(file.name, { exact: false }) })
          .filter({ has: w.getByRole("button", { name: "Preview", exact: true }) })
          .last();
        if (file.mimeType === "image/png")
          await expect(w.getByRole("img", { name: `Thumbnail of ${file.name}` })).toBeVisible();
        await row.getByRole("button", { name: "Preview", exact: true }).click();
        if (file.mimeType === "application/pdf")
          await expect(w.getByRole("img", { name: "PDF page 1" })).toBeVisible();
        else if (file.mimeType === "image/png") {
          const dialog = w.getByRole("dialog", { name: file.name });
          await expect(dialog.getByRole("img", { name: file.name, exact: true })).toBeVisible();
          await dialog.getByRole("button", { name: "Actual size" }).click();
          await dialog.getByRole("button", { name: "Fit to window" }).click();
        } else if (file.mimeType === "text/plain")
          await expect(w.getByRole("dialog", { name: file.name }).locator("pre")).toContainText(
            file.buffer.toString(),
          );
        else {
          const media = w
            .getByRole("dialog", { name: file.name })
            .getByLabel(file.name, { exact: true });
          await media.waitFor({ state: "visible", timeout: 3000 });
          await media.evaluate(async (el) => {
            const m = el as HTMLMediaElement;
            m.muted = true;
            await m.play();
            m.pause();
          });
          await expect
            .poll(() => media.evaluate((el) => (el as HTMLMediaElement).readyState), {
              message: file.name,
            })
            .toBeGreaterThan(0);
        }
        await w.getByRole("button", { name: "Close preview", exact: true }).click();
      }
      // Editing never took it: it still waits for an agent.
      await expect(w.getByRole("button", { name: "Complete", exact: true })).toBeVisible();
    } finally {
      await app.close();
    }
    const agent = await connect(cli, box.env, "editor");
    try {
      const page = (await call(agent, "handoff_list", { general: true, status: "open" })) as {
        items: { id: string; revision: number; done: number }[];
      };
      expect(page.items).toHaveLength(1);
      const current = page.items[0];
      if (!current) throw Error();
      expect(current.done).toBe(1);
      expect(current.id).toBe(copiedId);
      expect(await call(agent, "handoff_get", { id: copiedId })).toMatchObject({
        tasks: [
          {
            text: "Check page 2",
            done: true,
            details: "Compare the quote to the interview recording.",
            verify: "The quote should match the recording word for word.",
          },
        ],
      });
      const claimed = (await call(agent, "handoff_claim", {
        id: current.id,
        expected_version: current.revision,
      })) as { claim_token: string; revision: number };
      await call(agent, "handoff_create", {
        title: "Publish findings",
        objective: "Send the corrected draft to review",
        general: true,
        parent_id: current.id,
        parent_expected_version: claimed.revision,
        claim_token: claimed.claim_token,
      });
    } finally {
      await agent.close();
    }
    const again = await launch();
    try {
      const w = await again.firstWindow();
      await w.getByRole("button", { name: "You & General" }).click();
      await w.getByRole("tab", { name: "Handoffs" }).click();
      await w.getByRole("button", { name: /Publish findings/ }).click();
      await w.getByRole("button", { name: "History", exact: true }).click();
      await w.getByRole("button", { name: /Continued from previous/ }).click();
      await expect(w.getByRole("heading", { name: "Research report" })).toBeVisible();
      await w.getByRole("button", { name: "Delete forever", exact: true }).click();
      const prompt = w.getByRole("alertdialog");
      await expect(prompt.getByRole("button", { name: "Cancel" })).toBeFocused();
      await prompt.getByRole("button", { name: "Delete forever" }).click();
      await w.getByRole("button", { name: "Permissions", exact: true }).click();
      await expect(w.getByRole("heading", { name: "Handoff permissions" })).toBeVisible();
      await w.getByText("Other MCP clients", { exact: true }).click();
      await w.getByLabel("Connection name").fill("Local research");
      await w.getByRole("button", { name: "Create connection key" }).click();
      await w.getByRole("alertdialog").getByRole("button", { name: "Create key" }).click();
      const key = await w.getByLabel("Connection key", { exact: true }).inputValue();
      await w.getByRole("button", { name: "Hide key" }).click();
      await w.locator("summary").filter({ hasText: "Local research" }).click();
      await w.getByLabel("All projects and General").uncheck();
      await w.getByRole("button", { name: "Save permissions" }).click();
      await w.getByRole("alertdialog").getByRole("button", { name: "Save permissions" }).click();
      await expect(w.getByText("Only registered connections can use Handoffs.")).toBeVisible();
      const manual = await connect(
        cli,
        { ...box.env, KEPLER_HANDOFF_KEY: key },
        "independent-client",
      );
      try {
        expect(await call(manual, "handoff_list", {})).toMatchObject({ total: 0 });
        await w.getByRole("button", { name: "Revoke key", exact: true }).click();
        await w.getByRole("alertdialog").getByRole("button", { name: "Revoke key" }).click();
        await expect(w.getByText(/No registered connections/)).toBeVisible();
        await expect(call(manual, "handoff_list", {})).rejects.toThrow(/Reconnect/);
      } finally {
        await manual.close();
      }
    } finally {
      await again.close();
    }
  } finally {
    box.remove();
  }
});
