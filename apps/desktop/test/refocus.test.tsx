import type { SpaceScene } from "@kepler/backend/protocol";
import { expect, it } from "vitest";
import { build, layout } from "../src/renderer/src/space/galaxy/dynamics";
import { type Action, appReducer, initialState } from "../src/renderer/src/state/app-state";

it("keeps a topic across linked memories, then backs out one level at a time", () => {
  let s = initialState(true, true);
  const send = (action: Action) => {
    s = appReducer(s, action);
    return s;
  };
  send({ type: "focusSun" });
  send({ type: "enterTopic", id: "home" });
  send({ type: "selectMemory", id: "external" });
  send({ type: "selectMemory", id: "different" });
  expect(send({ type: "escape" })).toMatchObject({
    sheet: null,
    topicId: "home",
    focus: { kind: "sun" },
  });
  expect(send({ type: "escape" }).topicId).toBeUndefined();
  expect(s.focus.kind).toBe("sun");
  expect(send({ type: "escape" }).focus.kind).toBe("system");
});
it("does not construct hidden satellites or duplicate secondary members", () => {
  const data = {
    sun: { sessionCount: 0 },
    planets: [],
    moons: [
      { id: "a", createdAt: "1", projectId: null },
      { id: "b", createdAt: "2", projectId: null },
    ],
    galaxy: {
      topics: [
        { id: "t", projectId: null, slot: 0 },
        { id: "u", projectId: null, slot: 1 },
      ],
      members: [{ memoryId: "a", topicId: "t" }],
      refs: [{ memoryId: "a", topicId: "u" }],
    },
  } as unknown as SpaceScene;
  const stars = build(data);
  expect(layout(stars, [], "galaxy").nodes.map((n) => n.id)).toEqual(["personal"]);
  expect(layout(stars, [], "system").nodes.map((n) => n.id)).toEqual(["personal", "t", "u", "b"]);
  expect(stars[0]?.topics[1]?.also[0]?.id).toBe("a");
});

it("keeps a dirty draft and replays navigation only after explicit discard", () => {
  let s = initialState(true, true);
  const send = (action: Action) => {
    s = appReducer(s, action);
    return s;
  };
  send({ type: "focusProject", id: "project" });
  send({ type: "enterTopic", id: "topic" });
  send({ type: "selectMemory", id: "m", intent: "edit" });
  send({ type: "setDraftDirty", dirty: true });
  expect(send({ type: "closeSheet" }).confirmDiscard).toBe(true);
  expect(send({ type: "cancelDiscard" })).toMatchObject({
    sheet: "list",
    topicId: "topic",
    selectedMemoryId: "m",
    draftDirty: true,
  });
  send({ type: "closeSheet" });
  expect(send({ type: "confirmDiscard" })).toMatchObject({
    sheet: null,
    selectedMemoryId: null,
    topicId: "topic",
  });
});
