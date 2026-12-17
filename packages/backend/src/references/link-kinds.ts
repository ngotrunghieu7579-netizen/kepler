// The link kinds a memory can carry, in one place for every tool that takes one (spec decision 5:
// the four existing kinds keep their names; depends_on and supports are the only new ones).
import { z } from "zod";

export const LINK_KINDS = [
  "related",
  "supersedes",
  "derived_from",
  "conflicts_with",
  "depends_on",
  "supports",
] as const;

export const linkKindSchema = z
  .enum(LINK_KINDS)
  .describe(
    "related, supersedes (from replaces to), derived_from (from was made from to), conflicts_with (two memories that disagree), depends_on (from relies on the memory to; flagged when to evolves) or supports (to is evidence for from)",
  );
