import { z } from "zod";
import { type Store, writeTx } from "../db/open.js";
import { type ModelChoice, selectedModel } from "../db/reviews.js";
import { isModelPresent } from "../embed/model.js";
import { KeplerError } from "../errors.js";
import {
  cancelDownload,
  DEFAULT_DETECTOR,
  type Detector,
  download,
  downloading,
  present,
} from "./model.js";

export function paused(store: Store) {
  return !!store.db.prepare("select 1 from meta where key='conflict_error'").get();
}
export function detectorStatus(store: Store) {
  return {
    model: selectedModel(store.db),
    small: present(store.dataDir, "small"),
    multi: present(store.dataDir, "multi"),
    running: downloading(store.dataDir),
    failed: paused(store),
    search: isModelPresent(store.dataDir),
    queued: store.db
      .prepare(
        "select count(*) from job where kind='check_conflicts' and status in ('queued','running')",
      )
      .pluck()
      .get() as number,
  };
}
export function configureDetector(store: Store, model: ModelChoice) {
  writeTx(store, () => {
    const { db } = store;
    const prior = selectedModel(db);
    db.prepare("insert or replace into meta(key,value) values('conflict_model',?)").run(model);
    db.exec(
      "delete from meta where key='conflict_error'; delete from job where kind='check_conflicts' and status='queued'",
    );
    if (prior !== model) {
      db.exec(
        "delete from conflict_review where state='possible' and model!='checkout'; insert into change_log(tbl,row_id,op) values ('memory','*','update')",
      );
    }
    if (model !== "off") {
      // One durable, low priority unit per memory. One statement rather than an enqueue scan per row.
      const now = new Date().toISOString();
      db.prepare(`insert into job(kind,payload,status,priority,run_after,created_at,updated_at)
 select 'check_conflicts',json_object('memoryId',id),'queued',1,?,?,?
 from memory where archived=0 and kind!='session_summary'`).run(now, now, now);
    }
  });
}
export async function selectDetector(store: Store, raw: { model: ModelChoice }) {
  const { model } = z.object({ model: z.enum(["off", "small", "multi"]) }).parse(raw);
  if (model === "off") cancelDownload(store.dataDir);
  else {
    if (!isModelPresent(store.dataDir))
      throw new KeplerError(
        "invalid",
        "Memento is still installing the search model. Try again in a few minutes.",
      );
    await download(store.dataDir, model);
  }
  configureDetector(store, model);
}

/** The stored choice as written, or null when nobody has chosen yet (a new data folder). */
function storedChoice(store: Store): string | null {
  const value = store.db
    .prepare("select value from meta where key='conflict_model'")
    .pluck()
    .get() as string | undefined;
  return value ?? null;
}

/**
 * Installs the detection model when it is missing, as the search model is: there is nothing to
 * choose. Then turns detection on with it, once, in a data folder where nobody has chosen yet, and
 * moves a folder that used the retired English-only model to it. An explicit Turn off stays off.
 * Detection waits for the search model (it compares neighbours by meaning), as selectDetector does.
 * A detector whose files had gone (checks paused) restarts once they are back.
 * Answers whether jobs were queued. A download already running (Turn on) is left to finish.
 */
export async function ensureDetector(
  store: Store,
  fetchModel: (dataDir: string, choice: Detector) => Promise<void> = download,
): Promise<boolean> {
  if (downloading(store.dataDir)) return false;
  const fetched = !present(store.dataDir, DEFAULT_DETECTOR);
  if (fetched) await fetchModel(store.dataDir, DEFAULT_DETECTOR);
  if (!isModelPresent(store.dataDir)) return false;
  const stored = storedChoice(store);
  // In use but its files had gone, so checks paused: now they are back, start the checks again.
  const repaired = stored === DEFAULT_DETECTOR && fetched && paused(store);
  if (stored !== null && stored !== "small" && !repaired) return false;
  configureDetector(store, DEFAULT_DETECTOR);
  return true;
}
