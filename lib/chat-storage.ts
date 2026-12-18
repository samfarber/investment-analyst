/**
 * Browser-side persistence for one conversation.
 *
 * DECISION: localStorage, not a database. It fixes the demo's refresh problems
 * (a finished conversation vanished; a mid-run refresh dropped the user's prompt
 * bubble) without adding a service. The durable state that matters, the
 * research runs themselves, already lives in Vercel Workflows. This only
 * remembers which runs belong to which turn. Multi-device history would move
 * this server-side, keyed by user.
 */
import type { UIMessage } from "ai";

const CHAT_KEY = "investment-analyst:chat:v2";
const ACTIVE_RUN_KEY = "investment-analyst:active-run";
const MAX_MESSAGES = 40;

/**
 * One research turn: the workflow run that answered the N-th user question.
 * Indexed by position (the 3rd question <-> turns[2]) rather than message id,
 * because the run id arrives in the POST response, before the client could
 * reliably read back the id useChat generated for the user message.
 */
export type Turn = { runId: string };

export type StoredChat = { id: string; messages: UIMessage[]; turns: Turn[] };

export function newChatId(): string {
  return `chat_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function loadChat(): StoredChat {
  try {
    const raw = localStorage.getItem(CHAT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StoredChat;
      if (parsed?.id && Array.isArray(parsed.messages)) return { ...parsed, turns: parsed.turns ?? [] };
    }
  } catch {
    // corrupted entry: start fresh
  }
  return { id: newChatId(), messages: [], turns: [] };
}

export function saveChat(chat: StoredChat) {
  try {
    // Trimming old messages must trim the same number of turns, or the
    // positional question -> run mapping would point traces at the wrong answers.
    const kept = chat.messages.slice(-MAX_MESSAGES);
    const droppedQuestions = chat.messages.length - kept.length > 0
      ? chat.messages.slice(0, chat.messages.length - kept.length).filter((m) => m.role === "user").length
      : 0;
    localStorage.setItem(CHAT_KEY, JSON.stringify({ ...chat, messages: kept, turns: chat.turns.slice(droppedQuestions) }));
  } catch {
    // storage full or unavailable: persistence is a convenience, not a requirement
  }
}

export function clearChat() {
  localStorage.removeItem(CHAT_KEY);
  localStorage.removeItem(ACTIVE_RUN_KEY);
}

export const activeRun = {
  get: () => localStorage.getItem(ACTIVE_RUN_KEY) ?? undefined,
  set: (runId: string) => localStorage.setItem(ACTIVE_RUN_KEY, runId),
  clear: () => localStorage.removeItem(ACTIVE_RUN_KEY),
};
