import { useMemo, useState } from "react";
import { useSpaceScene } from "../data/queries";
import { build } from "../space/galaxy/dynamics";
import { MapPanel } from "../space/galaxy/MapPanel";
import { indexKnowledge } from "../space/knowledge";
import { useAppState } from "../state/app-state";
import "../space/galaxy/galaxy.css";

export function TopicOrganizer({ scope }: { scope: { owner: string; topic?: string | null } }) {
  const [state, dispatch] = useAppState();
  const query = useSpaceScene();
  const data = query.data;
  const stars = useMemo(() => (data ? build(data) : []), [data]);
  const scene = useMemo(() => indexKnowledge(stars, data?.galaxy?.links), [stars, data]);
  const [topic, setTopic] = useState(scope.topic);
  const [all, setAll] = useState(false);
  const [lit, highlight] = useState<string | null>(null);
  const [owner, setOwner] = useState(scope.owner);
  const star = stars.find((s) => s.id === owner);
  const leave = () => dispatch({ type: "escape" });
  const read = (id: string) => dispatch({ type: "selectMemory", id });
  return (
    <div className="knowledge organizer">
      <div className="ownerChoice">
        <button type="button" onClick={leave}>
          ← List
        </button>
        <select
          aria-label="Organize project"
          value={owner}
          onChange={(e) => {
            setOwner(e.target.value);
            setTopic(undefined);
            setAll(false);
          }}
        >
          {stars.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      {star ? (
        <MapPanel
          key={owner + "/" + String(topic)}
          star={star}
          scene={scene}
          pair={null}
          compare={(p) => {
            if (p) read(p[1]);
          }}
          selected={topic && !star.topics.some((t) => t.id === topic) ? undefined : topic}
          setTopic={setTopic}
          read={read}
          leave={leave}
          allMemories={all}
          showMemories={setAll}
          lit={lit}
          highlight={highlight}
          undo={state.topicUndo?.[owner] ?? []}
          remember={(ids) => dispatch({ type: "rememberTopic", owner, ids })}
        />
      ) : (
        <p role="status">{query.isPending ? "Loading topics…" : "Project unavailable"}</p>
      )}
    </div>
  );
}
