import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { useConnect } from "../data/connect";
import { useSpaceScene } from "../data/queries";
import { useAppState } from "../state/app-state";
import { Atlas } from "./galaxy/Atlas";
import { build, layout, type Star } from "./galaxy/dynamics";
import { palette } from "./galaxy/Field";
import { HomeOverlay } from "./HomeOverlay";
import { hoverStore, useHoveredMoon } from "./hover-store";
import { indexKnowledge } from "./knowledge";
import { MemoryField } from "./MemoryField";
import { useReducedMotion } from "./motion";
import { planetsBySize } from "./nav-view";

import { quality } from "./quality-store";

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
  const query = useSpaceScene();
  const data = query.data;
  const connection = useConnect();
  const reduced = useReducedMotion();
  const [paused, setPaused] = useState(false);
  const lit = useHoveredMoon();
  const highlight = hoverStore.set;
  const [generation, restart] = useState(0);
  const wasStopped = useRef(stopped);
  useEffect(() => {
    void quality.load();
  }, []);
  useEffect(() => {
    if (!stopped && wasStopped.current) restart((n) => n + 1);
    wasStopped.current = stopped;
  }, [stopped]);
  useEffect(() => {
    if (data) dispatch({ type: "setPlanetOrder", ids: planetsBySize(data.planets) });
  }, [data, dispatch]);
  const stars = useMemo(() => (data ? build(data) : []), [data]);
  const index = useMemo(() => indexKnowledge(stars, data?.galaxy?.links), [stars, data]);
  const focus =
    app.focus.kind === "planet"
      ? app.focus.projectId
      : app.focus.kind === "sun"
        ? "personal"
        : null;
  const star = stars.find((s) => s.id === focus);
  const planet = star?.topics.find((t) => t.id === app.topicId);
  const scene = useMemo(
    () =>
      layout(planet ? [] : star ? [star] : stars, data?.galaxy?.links, star ? "system" : "galaxy"),
    [planet, star, stars, data],
  );
  const restored = useRef(false);
  const ready = query.isSuccess && !app.firstRun && typeof app.tour !== "number" && !stopped;
  useEffect(() => {
    if (!ready) return;
    if (!restored.current) {
      restored.current = true;
      if (!app.nav.seq && !app.sheet) {
        try {
          const path = JSON.parse(localStorage.getItem("kepler.route.v1") ?? "null");
          const owner = stars.find((s) => s.id === path?.owner);
          if (owner) {
            dispatch(
              owner.projectId === null
                ? { type: "focusSun" }
                : { type: "focusProject", id: owner.id },
            );
            if (owner.topics.some((t) => t.id === path.topic))
              dispatch({ type: "enterTopic", id: path.topic });
            return;
          }
        } catch {}
      }
    }
    if (app.topicId && !planet) dispatch({ type: "enterTopic" });
    try {
      localStorage.setItem(
        "kepler.route.v1",
        JSON.stringify({ owner: star?.id, topic: planet?.id }),
      );
    } catch {}
  }, [ready, app.nav.seq, app.sheet, star, stars, planet, app.topicId, dispatch]);
  function viewStar(s: Star | null | undefined, id?: string | null) {
    highlight(null);
    if (id && s === star) dispatch({ type: "enterTopic", id });
    else if (s?.projectId === null) dispatch({ type: "focusSun" });
    else dispatch({ type: "focusProject", id: s?.projectId ?? null });
  }
  function read(id: string) {
    highlight(null);
    dispatch({ type: "selectMemory", id });
  }
  const reading = !!app.selectedMemoryId;
  const status = spaceStatus(query, connection.status);
  return (
    <>
      <div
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
            inside={!!planet}
            index={index}
            {...{
              scene,
              stars,
              focus,
              viewStar,
              read,
              lit,
              highlight,
              paused,
              setPaused,
              reduced,
            }}
            covered={dimmed || reading}
            still={(dimmed && !welcome) || reduced || stopped}
          />
        )}
        {star && (
          <MemoryField
            key={planet?.id ?? star.id}
            star={star}
            planet={planet}
            index={index}
            read={read}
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
