// A-I3 / B-M3: the window never prints an error's raw text. A host error with no code, or a
// message that reads like Node's or SQLite's own, shows one generic sentence.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { errorSentence, GENERIC_ERROR, RpcError } from "../src/renderer/src/rpc";
import { ErrorText, ReadError } from "../src/renderer/src/sheets/settings/Section";

afterEach(cleanup);

const RAW = "EACCES: permission denied, open 'C:\\Users\\someone\\Exports\\kepler-export.json'";

describe("errorSentence", () => {
  it("keeps the host's mapped sentence and Kepler's own", () => {
    expect(errorSentence(new RpcError("The disk is full. Free some space.", "disk_full"))).toBe(
      "The disk is full. Free some space.",
    );
    expect(
      errorSentence(new Error("Memento's back end didn't answer. It may be restarting.")),
    ).toBe("Memento's back end didn't answer. It may be restarting.");
  });

  it("never passes on a code-less host error or raw system text", () => {
    expect(errorSentence(new RpcError(RAW))).toBe(GENERIC_ERROR);
    expect(errorSentence(new Error(RAW))).toBe(GENERIC_ERROR);
    expect(errorSentence(new Error("SQLITE_BUSY: database is locked"))).toBe(GENERIC_ERROR);
    expect(errorSentence(new Error(""))).toBe(GENERIC_ERROR);
  });
});

describe("ErrorText and ReadError", () => {
  it("print the generic sentence for an unmapped message", () => {
    render(<ErrorText error={new RpcError(RAW)} />);
    expect(screen.getByRole("alert").textContent).toBe(GENERIC_ERROR);
    cleanup();
    render(
      <ReadError what="the backups" queries={[{ error: new Error(RAW), refetch: () => {} }]} />,
    );
    expect(screen.getByRole("alert").textContent).toBe(
      `Memento couldn't read the backups. ${GENERIC_ERROR}`,
    );
  });
});
