// "See what changes" in Settings → Claude: a quiet disclosure under the Connect button, not a
// second button (CF-31). Each client is planned on its own, so one that fails doesn't hide the
// other's changes; a failure is its code's sentence and never a command to run (CF-7).
import type { ConnectFailureInfo, ConnectionPlan } from "@kepler/backend/protocol";
import { useId, useRef, useState } from "react";
import {
  CLIENT_NAMES,
  type ConnectClient,
  FAILURE_TEXT,
  failureText,
  normalizeFailure,
  SECTION_TEXT,
  warningText,
} from "../../data/connect-copy";
import { rpc } from "../../host";
import { RpcError } from "../../rpc";
import styles from "./settings.module.css";

/** One line of the diff, marked by its sign so added and removed lines read apart. */
function Diff({ text }: { text: string }) {
  return (
    <pre className={styles.diff}>
      {text.split("\n").map((line, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one diff never move
          key={i}
          className={styles.line}
          data-sign={line[0] === "+" || line[0] === "-" ? line[0] : undefined}
        >
          {line}
        </span>
      ))}
    </pre>
  );
}

type PlanState =
  | { kind: "loading" }
  | { kind: "plan"; plan: ConnectionPlan }
  | { kind: "failed"; failure: ConnectFailureInfo };

/**
 * "See what changes": a quiet disclosure under the button, not a second button (CF-31). Each
 * client is planned on its own, so one that fails doesn't hide the other's changes.
 */
export function SeeWhatChanges({ clients }: { clients: readonly ConnectClient[] }) {
  const [open, setOpen] = useState(false);
  const [plans, setPlans] = useState<Partial<Record<ConnectClient, PlanState>>>({});
  const seq = useRef(0);
  const id = useId();

  const toggle = () => {
    const mine = ++seq.current;
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    setPlans(Object.fromEntries(clients.map((c) => [c, { kind: "loading" }])));
    for (const client of clients) {
      rpc.call("planConnection", { client, action: "connect" }).then(
        (plan) => {
          if (seq.current === mine) setPlans((p) => ({ ...p, [client]: { kind: "plan", plan } }));
        },
        (error: unknown) => {
          if (seq.current !== mine) return;
          const failure = normalizeFailure(error instanceof RpcError ? error.details : undefined);
          setPlans((p) => ({ ...p, [client]: { kind: "failed", failure } }));
        },
      );
    }
  };

  return (
    <>
      <button
        type="button"
        className={styles.disclosure}
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M3.5 2 L6.5 5 L3.5 8" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
        {SECTION_TEXT.seeChanges}
      </button>
      <div id={id} className={styles.plan} hidden={!open}>
        {open && (
          <>
            <p className={styles.text}>{SECTION_TEXT.planLead}</p>
            {clients.map((client) => (
              <PlanBlock key={client} client={client} state={plans[client]} />
            ))}
          </>
        )}
      </div>
    </>
  );
}

function PlanBlock({ client, state }: { client: ConnectClient; state: PlanState | undefined }) {
  const name = CLIENT_NAMES[client];
  return (
    <div className={styles.planClient}>
      <p className={styles.planClientName}>{name}</p>
      {(!state || state.kind === "loading") && (
        <p className={styles.hint}>{SECTION_TEXT.planReading(name)}</p>
      )}
      {state?.kind === "failed" && <p className={styles.text}>{failureText(state.failure.code)}</p>}
      {state?.kind === "plan" && (
        <>
          {state.plan.changes.length === 0 && state.plan.manual.length === 0 && (
            <p className={styles.text}>{SECTION_TEXT.planNothing(name)}</p>
          )}
          {state.plan.changes.map((change) => (
            <div key={`${change.path}\n${change.label}`} className={styles.change}>
              <p className={styles.changeLabel}>{change.label}</p>
              <p className={styles.changePath}>{change.path}</p>
              <Diff text={change.diff} />
            </div>
          ))}
          {/* `claude` wasn't found: say so; never a command to run (CF-7). */}
          {state.plan.manual.length > 0 && (
            <p className={styles.text}>{FAILURE_TEXT.claude_not_found}</p>
          )}
          {state.plan.warnings.length > 0 && (
            <ul className={styles.notices}>
              {state.plan.warnings.map((w) => (
                <li key={w} className={styles.notice}>
                  {warningText(w, "plan")}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
