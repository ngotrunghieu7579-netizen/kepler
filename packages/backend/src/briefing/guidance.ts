// Guidance text for Claude. Plain strings with no imports: the hook's fast path loads this file.

// Also reaches clients that only read the briefing or tool descriptions.
export const HANDOFF_TRIGGER =
  "When another session will finish meaningful work, save it before replying, even if today's part is done. Check handoff_list in scope, then handoff_update the match or handoff_create open work. Include a task-specific continuation_prompt for the next agent. On a request to continue, check handoff_list and handoff_get first. Respect requests not to save.";

export const SAVE_GUIDANCE = `Save to Memento what will still matter in a later session:
- Facts about the user and their preferences.
- Decisions, with the reason for each.
- The outcome of a task: what was done, what was found, what is left.
- An approach that was tried and ruled out for a reason that should still hold, marked with failed (not a routine error).

Do not save chit-chat, temporary details, or anything already in the repo.

Before you try an alternative, search for it: a hit with failedApproach was already ruled out, and says why. When that reason no longer applies, archive it with memory_forget and a reason.

Before you save, search first with memory_search. If claims could conflict, preserve both, show them to the user and ask before relying on or changing either. Meanwhile, keep going with work that doesn't depend on them. Only update with memory_update for a correction the user requested. For true duplicates use memory_merge: it keeps one and archives the other.

Keep one idea per memory. Write it so it makes sense on its own later, without this conversation.`;

export const DESKTOP_GUIDANCE = `In a Claude Desktop chat or a Codex session, call memory_briefing at the start to see what Memento already knows (pass the project, or in Codex the folder you work in as path). To see everything saved, use memory_list. In Claude Desktop, before a long chat ends, call session_save_summary with a short summary of what was discussed, decided and left open, so Claude Code and later chats can pick it up.`;

export const DESKTOP_PREFERENCES_TEXT = `I keep my memory in Memento, a local store shared by all my Claude clients. At the start of every chat, call the Memento tool memory_briefing and use what it returns. Search with memory_search before you save anything, and save lasting facts, preferences and decisions with memory_save. Before a long chat ends, call session_save_summary with a short summary so my other Claude clients know what we covered.`;
