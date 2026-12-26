import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import controls from "../../../components/controls.module.css";
import { SearchInput } from "../../../components/SearchInput";
import { useHostMutation } from "../../../data/mutations";
import { errorSentence } from "../../../rpc";
import type { KnowledgeView } from "./api";
import s from "./Knowledge.module.css";

export function SubjectSearch({
  subject,
  focus,
}: {
  subject: string | null;
  focus: (value: string) => void;
}) {
  const [query, edit] = useState(subject ?? "");
  return (
    <form
      className={s.paging}
      onSubmit={(e) => {
        e.preventDefault();
        focus(query.trim());
      }}
    >
      <SearchInput
        layout="solo"
        type="search"
        className={controls.field}
        aria-label="Knowledge subject"
        placeholder="Focus on a subject or phrase"
        maxLength={100}
        value={query}
        onValue={edit}
      />
      <button className={controls.button} type="submit" disabled={!query.trim()}>
        Read
      </button>
      {subject && (
        <button
          type="button"
          className={s.link}
          onClick={() => {
            edit("");
            focus("");
          }}
        >
          Clear
        </button>
      )}
    </form>
  );
}

export function LinkOptions({
  edge,
  projectId,
}: {
  edge: KnowledgeView["linkSuggestions"]["items"][number];
  projectId: string | null;
}) {
  const cache = useQueryClient();
  const link = useHostMutation("linkMemories");
  const [reverse, flip] = useState(false);
  const [kind, pick] = useState<"related" | "depends_on" | "supports">("related");
  const { source, target } = edge;
  const from = reverse ? target : source,
    to = reverse ? source : target;
  if (!from.version || !to.version) return null;
  const expected = { projectId, from: from.version, to: to.version };
  return (
    <details className={s.proposal}>
      <summary>Review link</summary>
      <p>Check both memories before linking. Choose how the first relates to the second.</p>
      <strong>
        {from.title} · v{from.version}
      </strong>
      <div className={s.paging}>
        <select
          aria-label="Relationship"
          value={kind}
          className={controls.select}
          onChange={(e) => pick(e.target.value as typeof kind)}
        >
          <option value="related">Is related to</option>
          <option value="depends_on">Depends on</option>
          <option value="supports">Is supported by</option>
        </select>
        <button type="button" className={s.link} onClick={() => flip(!reverse)}>
          Swap direction
        </button>
      </div>
      <strong>
        {to.title} · v{to.version}
      </strong>
      <div className={s.paging}>
        <button
          className={controls.button}
          type="button"
          disabled={link.isPending || link.isSuccess}
          onClick={() =>
            link.mutate(
              { from: from.id, to: to.id, kind, expected },
              { onSuccess: () => void cache.invalidateQueries({ queryKey: ["knowledge"] }) },
            )
          }
        >
          {link.isSuccess ? "Linked" : "Confirm link"}
        </button>
        {link.error && <span role="alert">{errorSentence(link.error)}</span>}
      </div>
    </details>
  );
}
