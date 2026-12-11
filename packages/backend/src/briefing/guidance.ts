// Guidance text for Claude. Plain strings with no imports: the hook's fast path loads this file.

export const SAVE_GUIDANCE = `Save to Kepler what will still matter in a later session:
- Facts about the user and their preferences.
- Decisions, with the reason for each.
- The outcome of a task: what was done, what was found, what is left.

Do not save chit-chat, temporary details, or anything already in the repo.

Before you save, search first with memory_search. If a memory on the topic exists, update it with memory_update instead of saving a second copy. If you notice duplicates, merge them with memory_merge: it keeps one and archives the other.

Keep one idea per memory. Write it so it makes sense on its own later, without this conversation.`;

export const DESKTOP_GUIDANCE = `In a Claude Desktop chat or a Codex session, call memory_briefing at the start to see what Kepler already knows (pass the project, or in Codex the folder you work in as path). To see everything saved, use memory_list. In Claude Desktop, before a long chat ends, call session_save_summary with a short summary of what was discussed, decided and left open, so Claude Code and later chats can pick it up.`;

export const DESKTOP_PREFERENCES_TEXT = `I keep my memory in Kepler, a local store shared by all my Claude clients. At the start of every chat, call the Kepler tool memory_briefing and use what it returns. Search with memory_search before you save anything, and save lasting facts, preferences and decisions with memory_save. Before a long chat ends, call session_save_summary with a short summary so my other Claude clients know what we covered.`;
