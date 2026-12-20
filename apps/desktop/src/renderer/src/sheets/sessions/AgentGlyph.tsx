import type { ConnectClient } from "@kepler/backend/protocol";
import { AgentSymbol } from "../project/AgentMark";

/**
 * An agent's mark in its brand colour (Agreed 2026-12-17): the mark from the agent table, or the
 * first letter of its name in the text colour for one without a mark. Decorative: the agent's name
 * is always written beside it or in the control's label.
 */
export function AgentGlyph({ client, size = 14 }: { client: ConnectClient; size?: number }) {
  return <AgentSymbol client={client} size={size} />;
}
