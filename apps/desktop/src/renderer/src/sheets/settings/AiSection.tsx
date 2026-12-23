import type { AiSettings, Provider } from "@kepler/backend/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import controls from "../../components/controls.module.css";
import { useKeepFocus } from "../../components/keep-focus";
import { useHostMutation } from "../../data/mutations";
import {
  keys,
  useAiSettings,
  useJobStatus,
  useLastSort,
  useRefreshSettings,
} from "../../data/queries";
import { rpc } from "../../host";
import { errorSentence, GENERIC_ERROR } from "../../rpc";
import { MaintenanceMode } from "./MaintenanceMode";
import { MaintenancePanel } from "./MaintenancePanel";
import {
  ErrorText,
  formatWhen,
  plural,
  ReadError,
  Result,
  Rows,
  Section,
  SettingRow,
} from "./Section";
import styles from "./settings.module.css";
import { AI_COPY, aiProblem, COMPANY } from "./settings-copy";

/** The daily limit's range, as the back end has it, and what turning "No limit" off restores. */
const CALLS = { min: 1, max: 5000, usual: 200 };

/**
 * The one AI provider and model every job uses, its key, and whether memories may be sent for
 * conflict checks and sorting. A provider without a saved key is only a choice on this page until
 * its key is saved, so the present setup keeps working meanwhile.
 */
export function AiSection() {
  const settings = useAiSettings();
  const ai = settings.data;
  return (
    <Section id="ai" description={AI_COPY.intro}>
      <ReadError what="the AI settings" queries={[settings]} />
      {settings.isPending && (
        <p className={`${styles.hint} ${styles.block}`} role="status">
          Checking…
        </p>
      )}
      {ai && <AiRows ai={ai} />}
    </Section>
  );
}

function AiRows({ ai }: { ai: AiSettings }) {
  const providerId = useId();
  const modelId = useId();
  const cache = useQueryClient();
  const refresh = useRefreshSettings();
  const setAi = useHostMutation("setAi");
  const test = useHostMutation("testAi");
  /** A provider picked but not yet in use: it has no saved key. */
  const [pending, setPending] = useState<{ provider: Provider; model: string } | null>(null);
  /** Said when changing company turned upkeep off. */
  const [turnedOff, setTurnedOff] = useState("");

  const shownId = pending?.provider ?? ai.provider;
  const shownModel = pending?.model ?? ai.model;
  const shown = ai.providers.find((p) => p.id === shownId);
  const inUse = ai.providers.find((p) => p.id === ai.provider);
  const price = shown?.models.find((m) => m.id === shownModel)?.price;
  const handSet = shown && !shown.models.some((m) => m.id === shownModel);

  /** Takes the settings a change answered with. */
  function apply(next: AiSettings) {
    const before = cache.getQueryData<AiSettings>(keys.aiSettings()) ?? ai;
    cache.setQueryData(keys.aiSettings(), next);
    if (before.upkeep && !next.upkeep && before.provider !== next.provider)
      setTurnedOff(AI_COPY.upkeepTurnedOff(COMPANY[next.provider]));
    else if (next.upkeep) setTurnedOff("");
    test.reset();
    refresh("jobStatus");
  }

  function choose(provider: Provider, model: string) {
    if (setAi.isPending) return;
    const picked = ai.providers.find((p) => p.id === provider);
    test.reset();
    if (picked?.needsKey && !picked.hasKey) {
      setPending({ provider, model });
      return;
    }
    setPending(null);
    if (provider !== ai.provider || model !== ai.model)
      setAi.mutate({ provider, model }, { onSuccess: apply });
  }

  function runTest() {
    if (test.isPending || pending) return;
    test.mutate(
      {},
      // The wait's end time, and a changed not-ready mark, are in the settings.
      { onSettled: () => void cache.invalidateQueries({ queryKey: keys.aiSettings() }) },
    );
  }

  const testResult = !test.data
    ? ""
    : test.data.ok
      ? "Works"
      : test.data.why === "failed"
        ? test.data.detail || "The test failed."
        : aiProblem(
            test.data.why,
            inUse?.name ?? ai.provider,
            // Only a usage limit has an end worth naming.
            test.data.why === "limited" && test.data.until
              ? formatWhen(test.data.until)
              : undefined,
          );

  return (
    <>
      <Rows>
        <SettingRow
          title="Provider"
          titleFor={providerId}
          help={shownId === "claude-code" ? AI_COPY.plan : price ? AI_COPY.price(price) : undefined}
        >
          <select
            id={providerId}
            className={controls.select}
            value={shownId}
            aria-disabled={setAi.isPending || undefined}
            onChange={(event) => {
              const next = ai.providers.find((p) => p.id === event.target.value);
              if (!next) return;
              choose(next.id, next.id === ai.provider ? ai.model : next.defaultModel);
            }}
          >
            {ai.providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </SettingRow>
        {shown && (shown.models.length > 1 || handSet) && (
          <SettingRow title="Model" titleFor={modelId}>
            <select
              id={modelId}
              className={controls.select}
              value={shownModel}
              aria-disabled={setAi.isPending || undefined}
              onChange={(event) => choose(shownId, event.target.value)}
            >
              {handSet && <option value={shownModel}>{`${shownModel} (set by hand)`}</option>}
              {shown.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </SettingRow>
        )}
        {shown?.needsKey && (
          <KeyRow
            // A new provider starts with an empty field.
            key={shown.id}
            provider={shown.id as Exclude<Provider, "claude-code">}
            hasKey={shown.hasKey}
            pending={pending && { model: pending.model, current: inUse?.name ?? ai.provider }}
            onCancel={() => setPending(null)}
            onStored={(next) => cache.setQueryData(keys.aiSettings(), next)}
            onChanged={(next) => {
              setPending(null);
              apply(next);
            }}
          />
        )}
        <SettingRow
          title="Test"
          help={
            <span role="status">
              {pending
                ? "Save a key first."
                : test.isPending
                  ? "Testing…"
                  : testResult || "Sends one small request."}
            </span>
          }
        >
          <button
            type="button"
            className={controls.secondary}
            aria-label="Test the AI connection"
            aria-disabled={test.isPending || !!pending || undefined}
            onClick={runTest}
          >
            Test
          </button>
        </SettingRow>
      </Rows>
      <ErrorText error={setAi.error} />
      <ErrorText error={test.error} stillRunning="The test may still be running." />

      <Upkeep ai={ai} apply={apply} />
      <Result>{turnedOff}</Result>
      <Status ai={ai} />
      <MaintenancePanel />
    </>
  );
}

/**
 * The key of a provider that needs one. The key is read from the field when saved and goes straight
 * to the back end: never into React state, the query or mutation caches, or an error's text.
 */
function KeyRow({
  provider,
  hasKey,
  pending,
  onCancel,
  onStored,
  onChanged,
}: {
  provider: Exclude<Provider, "claude-code">;
  hasKey: boolean;
  /** Set while this provider is picked but not yet in use. */
  pending: { model: string; current: string } | null;
  onCancel(): void;
  /** The key is in: the settings as they are now, before any switch to the provider. */
  onStored(next: AiSettings): void;
  onChanged(next: AiSettings): void;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState("");
  const keep = useKeepFocus<HTMLParagraphElement>();
  const editing = !hasKey || replacing || !!pending;

  useEffect(() => {
    if (replacing) field.current?.focus();
  }, [replacing]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const input = field.current;
    const key = input?.value.trim();
    // Stored already, but switching to the provider failed: Save tries the switch again.
    const retry = !key && !!pending && hasKey;
    if (!input || (!key && !retry) || busy) return;
    setBusy(true);
    setFailure("");
    setDone("");
    try {
      let next: AiSettings | undefined;
      if (key) {
        next = await rpc.call("setAiKey", { provider, key });
        input.value = "";
        // The key is stored even if switching to it fails below.
        onStored(next);
      }
      if (pending) next = await rpc.call("setAi", { provider, model: pending.model });
      if (!next) return;
      setReplacing(false);
      setDone("Key saved.");
      onChanged(next);
    } catch (error) {
      const sentence = errorSentence(error);
      setFailure(key && sentence.includes(key) ? GENERIC_ERROR : sentence);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setAsking(false);
    setFailure("");
    setDone("");
    try {
      onChanged(await rpc.call("removeAiKey", { provider }));
      setDone("Key removed.");
    } catch (error) {
      setFailure(errorSentence(error));
    }
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: focus is only watched here, so it can be kept when the focused button goes away
    <div onFocus={keep.onFocus} className={styles.keyRow}>
      <SettingRow
        title="API key"
        titleFor={editing ? id : undefined}
        help={
          pending
            ? AI_COPY.keyPending(pending.current)
            : hasKey
              ? replacing
                ? "Paste the new key."
                : AI_COPY.keySaved()
              : AI_COPY.keyMissing
        }
      >
        {editing ? (
          <form className={styles.keyForm} onSubmit={save}>
            <input
              ref={field}
              id={id}
              type="password"
              className={`${controls.field} ${styles.keyField}`}
              autoComplete="off"
              spellCheck={false}
              maxLength={500}
              readOnly={busy}
            />
            <button type="submit" className={controls.primary} aria-disabled={busy || undefined}>
              {busy ? "Saving…" : "Save"}
            </button>
            {(replacing || pending) && (
              <button
                type="button"
                className={controls.button}
                onClick={() => {
                  setFailure("");
                  if (replacing) setReplacing(false);
                  else onCancel();
                }}
              >
                Cancel
              </button>
            )}
          </form>
        ) : (
          <div className={styles.keyForm}>
            <button
              type="button"
              className={controls.secondary}
              aria-label="Replace key"
              onClick={() => {
                setDone("");
                setReplacing(true);
              }}
            >
              Replace
            </button>
            <button
              type="button"
              className={controls.button}
              aria-label="Remove key"
              onClick={() => setAsking(true)}
            >
              Remove
            </button>
          </div>
        )}
      </SettingRow>
      {failure && (
        <p className={`${controls.error} ${styles.keyNote}`} role="alert">
          {failure}
        </p>
      )}
      <p
        ref={keep.holder}
        className={`${styles.holder} ${styles.srOnly}`}
        role="status"
        tabIndex={-1}
      >
        {done}
      </p>
      {asking && (
        <ConfirmDialog
          title="Remove the key?"
          confirmLabel="Remove"
          destructive
          onCancel={() => setAsking(false)}
          onConfirm={() => void remove()}
        >
          <p>Work that needs this provider waits until you add a key again.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function Upkeep({ ai, apply }: { ai: AiSettings; apply(next: AiSettings): void }) {
  const upkeepId = useId();
  const sortingId = useId();
  const limitId = useId();
  const noLimitId = useId();
  const setUpkeep = useHostMutation("setUpkeep");
  const setCalls = useHostMutation("setCallsPerDay");
  /** What is typed, until it is saved; null shows the saved number. */
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);

  function commit() {
    if (draft === null || setCalls.isPending) return;
    const calls = Number(draft);
    if (!Number.isInteger(calls) || calls < CALLS.min || calls > CALLS.max) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (calls === ai.callsPerDay) return setDraft(null);
    setCalls.mutate(
      { calls },
      {
        onSuccess: (next) => {
          apply(next);
          setDraft(null);
        },
      },
    );
  }

  return (
    <>
      <Rows>
        <SettingRow
          title="Library maintenance"
          titleFor={upkeepId}
          help={
            ai.upkeep
              ? ai.autonomous
                ? "Automatically retire exact duplicates and verified version changes. You decide the rest."
                : "Review suggested corrections before anything changes."
              : "Local tools only. Summaries have their own settings."
          }
        >
          <MaintenanceMode
            id={upkeepId}
            ai={ai}
            saving={setUpkeep.isPending}
            choose={(mode) =>
              setUpkeep.mutate(
                {
                  on: mode !== "local",
                  expectedProvider: ai.provider,
                  autonomous: mode === "automatic",
                  sorting: !!ai.sorting,
                },
                { onSuccess: apply },
              )
            }
          />
        </SettingRow>
        <SettingRow
          title="Automatic sorting"
          titleFor={sortingId}
          help={`AI modes send saved memories to ${COMPANY[ai.provider]}. Sorting can file them into existing sections.`}
        >
          <input
            type="checkbox"
            className={styles.check}
            role="switch"
            aria-checked={!!ai.upkeep && !!ai.sorting}
            id={sortingId}
            disabled={!ai.upkeep || setUpkeep.isPending}
            checked={!!ai.upkeep && !!ai.sorting}
            onChange={(event) =>
              setUpkeep.mutate(
                {
                  on: true,
                  expectedProvider: ai.provider,
                  autonomous: !!ai.autonomous,
                  sorting: event.target.checked,
                },
                { onSuccess: apply },
              )
            }
          />
        </SettingRow>
        {ai.usage && (
          <SettingRow
            title="Maintenance today"
            help={`${ai.usage.calls} calls · ${ai.usage.input.toLocaleString()} input tokens · ${ai.usage.output.toLocaleString()} output tokens${ai.usage.calls && ai.usage.estimate != null ? ` · ~${ai.usage.estimate.toFixed(3)} USD at listed rates` : ""}`}
          />
        )}
        <SettingRow
          title="Daily limit"
          titleFor={limitId}
          help={
            invalid
              ? `Enter a number from ${CALLS.min} to ${CALLS.max.toLocaleString()}.`
              : `${plural(ai.callsToday, "call", "calls")} today. Summaries don't count.`
          }
          helpProps={invalid ? { role: "alert", className: controls.error } : undefined}
        >
          <div className={styles.keyForm}>
            <input
              id={limitId}
              type="number"
              className={`${controls.field} ${styles.number}`}
              min={CALLS.min}
              max={CALLS.max}
              value={draft ?? ai.callsPerDay ?? ""}
              disabled={ai.callsPerDay === null}
              aria-invalid={invalid || undefined}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === "Enter") commit();
              }}
            />
            <label className={styles.inlineCheck} htmlFor={noLimitId}>
              <input
                id={noLimitId}
                type="checkbox"
                checked={ai.callsPerDay === null}
                onChange={(event) => {
                  setDraft(null);
                  setInvalid(false);
                  setCalls.mutate(
                    { calls: event.target.checked ? null : CALLS.usual },
                    { onSuccess: apply },
                  );
                }}
              />
              No limit
            </label>
          </div>
        </SettingRow>
      </Rows>
      <ErrorText error={setUpkeep.error ?? setCalls.error} />
    </>
  );
}

/** Only what matters now: why the AI can't run, what waits, and the last sort. */
function Status({ ai }: { ai: AiSettings }) {
  const cache = useQueryClient();
  const sort = useLastSort();
  const jobs = useJobStatus();
  const undo = useHostMutation("undoSort");
  const keep = useKeepFocus<HTMLParagraphElement>();
  const name = ai.providers.find((p) => p.id === ai.provider)?.name ?? ai.provider;
  const { conflicts, sorting } = ai.queued;
  const waiting = [
    conflicts > 0 && plural(conflicts, "conflict check", "conflict checks"),
    sorting > 0 && plural(sorting, "sorting job", "sorting jobs"),
  ]
    .filter(Boolean)
    .join(", ");
  const showWaiting = ai.upkeep && waiting !== "";
  const batch = sort.data && sort.data.count > 0 ? sort.data : null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: focus is only watched here, so it can be kept when Undo goes away
    <div onFocus={keep.onFocus} className={styles.block}>
      {(ai.notReady || showWaiting || batch) && (
        <Rows>
          {ai.notReady && (
            <SettingRow
              title="Not ready"
              help={aiProblem(
                ai.notReady.why,
                name,
                ai.notReady.why === "limited" ? formatWhen(ai.notReady.until) : undefined,
              )}
            />
          )}
          {showWaiting && (
            <SettingRow
              title="Waiting"
              help={`${waiting}.${jobs.data?.paused ? " Paused with summaries in Background work." : ""}`}
            />
          )}
          {batch && (
            <SettingRow
              title="Last sort"
              help={`Sorted ${plural(batch.count, "memory", "memories")}, ${formatWhen(batch.at)}`}
            >
              <button
                type="button"
                className={controls.secondary}
                aria-label="Undo the last sort"
                aria-disabled={undo.isPending || undefined}
                onClick={() => {
                  if (undo.isPending) return;
                  undo.mutate(
                    { id: batch.id },
                    {
                      onSuccess: () => void cache.invalidateQueries({ queryKey: keys.lastSort() }),
                    },
                  );
                }}
              >
                Undo
              </button>
            </SettingRow>
          )}
        </Rows>
      )}
      <Result ref={keep.holder}>
        {undo.data
          ? `${plural(undo.data.undone, "memory is", "memories are")} unsorted again.`
          : ""}
      </Result>
      <ErrorText error={undo.error ?? sort.error} />
    </div>
  );
}
