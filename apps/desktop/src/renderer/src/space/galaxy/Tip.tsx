import type { RefObject } from "react";
import { DependencyChanged } from "../DependencyRings";
import type { Body } from "./dynamics";

/**
 * The hover card of a body in the galaxy. Its place comes from the frame pass (`Layer`), through
 * `tip`. `links` counts the body's linked pairs; `changed` says a memory it depends on has evolved
 * since (the hollow ring, said in words here).
 */
export function HoverTip({
  hover,
  links,
  changed,
  tip,
}: {
  hover: Body;
  links: number;
  changed: boolean;
  tip: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div ref={tip} role="tooltip" className="tip">
      <strong>{hover.title}</strong>
      {hover.type === "star" && (
        <>
          <span>{hover.star.description}</span>
          <span>Memories {hover.star.memories.length}</span>
          <span>Sessions {hover.star.sessionCount}</span>
        </>
      )}
      <span>
        {hover.type === "star" ? hover.star.topics.length + " topics" : hover.star.name}
        {hover.topic && hover.type === "moon" ? " / " + hover.topic.name : ""}
        {hover.type === "topic" && hover.topic
          ? " / " +
            hover.topic.list.length +
            (hover.topic.list.length === 1 ? " memory" : " memories")
          : ""}
        {links ? " / " + links + " linked" : ""}
      </span>
      {changed && (hover.type === "moon" || hover.type === "asteroid") && <DependencyChanged />}
      <span>
        <kbd data-shortcut="">F</kbd> Inspect{" "}
        {hover.core ? "memory cloud" : hover.type === "topic" ? "planet" : hover.type}
      </span>
    </div>
  );
}
