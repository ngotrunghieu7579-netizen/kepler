// The shell owns project navigation, the reader and search. Local state
// covers only the current topic, relationship inspection and undo tokens.
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { fitSize, useElementWidth, useStoredSize } from "../components/sizes";
import { useConnect } from "../data/connect";
import { useSpaceScene } from "../data/queries";
import { useAppState } from "../state/app-state";
import { devHook } from "./dev-hook";
import { Atlas } from "./galaxy/Atlas";
import { build, layout, type Star } from "./galaxy/dynamics";
import { palette } from "./galaxy/Field";
import { MapPanel } from "./galaxy/MapPanel";
import { HomeOverlay } from "./HomeOverlay";
import { hoverStore, useHoveredMoon } from "./hover-store";
import { useReducedMotion } from "./motion";
import { planetsBySize } from "./nav-view";

import { quality } from "./quality-store";
import { useRefocusOnOpen } from "./refocus";
import styles from "./SpaceCanvas.module.css";
import { SpaceStatus, spaceStatus } from "./SpaceStatus";
import "./galaxy/galaxy.css";

interface Props {
  dimmed: boolean;
  stopped?: boolean;
  welcome?: boolean;
}

export function SpaceCanvas({ dimmed, stopped = false, welcome = false }: Props) {
  const [app, dispatch] = useAppState();
  const [space, setSpace] = useState<HTMLDivElement | null>(null);
  const spaceWidth = useElementWidth(space) ?? 1000;
  const [storedWidth, setWidth, resetWidth] = useStoredSize("space.topics");
  const max = Math.min(620, Math.floor(spaceWidth * 0.56));
  const min = Math.min(260, Math.floor(spaceWidth * 0.46));
  const panelWidth = fitSize(storedWidth ?? Math.min(400, spaceWidth * 0.46), min, max);
  const query = useSpaceScene();
  const data = query.data;
  const connection = useConnect();
  const reduced = useReducedMotion();
  const [paused, setPaused] = useState(false);
  const lit = useHoveredMoon();
  const highlight = hoverStore.set;
  const [pair, compare] = useState<[string, string] | null>(null);
  const [selection, setSelection] = useState<{ owner: string; topic?: string | null }>();
  const [history, save] = useState<Record<string, string[]>>({});
  const [generation, restart] = useState(0);
  const wasStopped = useRef(stopped);
  useEffect(() => {
    void quality.load();
    // The space is drawn (WebGL is here): the hook exists from now on, and the galaxy fills it in
    // once its first frame is drawn.
    devHook();
  }, []);
  useEffect(() => {
    if (!stopped && wasStopped.current) restart((n) => n + 1);
    wasStopped.current = stopped;
  }, [stopped]);
  useEffect(() => {
    if (data) dispatch({ type: "setPlanetOrder", ids: planetsBySize(data.planets) });
  }, [data, dispatch]);
  useRefocusOnOpen(app.nav, app.focus, data?.moons, dispatch);
  const stars = useMemo(() => (data ? build(data) : []), [data]);
  const scene = useMemo(() => layout(stars, data?.galaxy?.links), [stars, data]);
  const focus =
    app.focus.kind === "planet"
      ? app.focus.projectId
      : app.focus.kind === "sun"
        ? "personal"
        : null;
  const star = stars.find((s) => s.id === focus);
  const topic =
    selection?.owner === focus && (!selection.topic || scene.byId.has(selection.topic))
      ? selection.topic
      : undefined;
  const reading = !!app.selectedMemoryId;
  const memory =
    app.selectedMemoryId && scene.byId.has(app.selectedMemoryId) ? app.selectedMemoryId : null;
  useEffect(() => {
    if (!focus || selection?.owner !== focus) {
      setSelection(undefined);
      compare(null);
    }
    highlight(null);
  }, [focus, selection?.owner]);
  useEffect(() => {
    if (pair && !scene.pairs.some(({ from, to }) => pair.includes(from.id) && pair.includes(to.id)))
      compare(null);
  }, [pair, scene]);
  function viewStar(s: Star | null | undefined, id?: string | null) {
    setSelection(s && id !== undefined ? { owner: s.id, topic: id } : undefined);
    compare(null);
    highlight(null);
    if (s?.id === focus) return;
    if (s?.projectId === null) dispatch({ type: "focusSun" });
    else dispatch({ type: "focusProject", id: s?.projectId ?? null });
  }
  function read(id: string) {
    highlight(null);
    dispatch({ type: "selectMemory", id });
  }
  const [memoryMenu, showMenu] = useState<string | null>(null);
  useEffect(() => {
    if (memoryMenu !== focus || topic !== undefined) showMenu(null);
  }, [memoryMenu, focus, topic]);
  const status = spaceStatus(query, connection.status);
  return (
    <>
      <div
        ref={setSpace}
        className="knowledge"
        data-space=""
        data-dimmed={dimmed ? "" : undefined}
        data-stopped={stopped ? "" : undefined}
        inert={dimmed || stopped}
        style={
          {
            "--galaxy-void": palette.void,
            visibility: stopped ? "hidden" : "visible",
          } as CSSProperties
        }
      >
        {data && (
          <Atlas
            key={generation}
            panelWidth={panelWidth}
            {...{
              scene,
              stars,
              focus,
              topic,
              viewStar,
              read,
              lit,
              highlight,
              memory,
              paused,
              setPaused,
              reduced,
              pair,
              compare,
            }}
            covered={dimmed || reading}
            still={(dimmed && !welcome) || reduced || stopped}
          />
        )}
        {star && !reading && !dimmed && (
          <MapPanel
            key={star.id + "/" + String(topic)}
            size={{ width: panelWidth, min, max, setWidth, resetWidth }}
            {...{ star, scene, pair, compare, read, lit, highlight }}
            setTopic={(id) => {
              compare(null);
              highlight(null);
              setSelection({ owner: star.id, topic: id });
            }}
            allMemories={memoryMenu === star.id && topic === undefined}
            showMemories={(show) => {
              viewStar(star);
              showMenu(show ? star.id : null);
            }}
            leave={() => viewStar(null)}
            selected={topic}
            undo={history[star.id] ?? []}
            remember={(tokens) => save((old) => ({ ...old, [star.id]: tokens }))}
          />
        )}
      </div>
      {data && (
        <HomeOverlay scene={data} hidden={!!focus || dimmed || reading || stopped || welcome} />
      )}

      <SpaceStatus
        kind={status}
        hidden={dimmed || reading || !!star}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
        onConnect={() => dispatch({ type: "openSheet", sheet: "settings", target: "agents" })}
      />
      {stopped && (
        <div className={styles.stopped} role="status">
          The 3D view stopped. Your memories are safe.
          <button
            type="button"
            className={styles.again}
            onClick={() => dispatch({ type: "spaceRestored", show: true })}
          >
            Show the space again
          </button>
        </div>
      )}
    </>
  );
}
