/**
 * POST /api/corpus/interview (T16, S2): the protected corpus-authoring interview.
 *
 * A wiring file: the behaviour lives in `lib/corpus/interview.ts`, injectable and tested offline. This file
 * is the part that cannot be: the real model and the real environment.
 *
 * Inert without `CORPUS_INTERVIEW_SECRET` (404), and it only PROPOSES markdown; it writes nothing. There is
 * no `export const dynamic` or `runtime`: `cacheComponents` rejects both, and reading the secret header
 * already makes the handler dynamic.
 */
import { generateText, Output } from "ai";
import { createChatProvider } from "../../../../lib/chat/provider.ts";
import { DEFAULT_CHAT_MODEL_ID } from "../../../../lib/chat/models.ts";
import {
  SECRET_ENV,
  createInterviewHandler,
  draftSchema,
  scanCommitted,
  type InterviewTurn,
} from "../../../../lib/corpus/interview.ts";

const ASK_SYSTEM = [
  "You interview the owner of a developer portfolio so that his answers can become retrieval material.",
  "Ask exactly ONE short question at a time, about his projects, experience, skills or background.",
  "The owner may answer in Spanish; always ask in English.",
  "Never ask for, and never repeat, the name of a banking client, and never ask about salary. If an answer",
  "needs a client, ask him to describe it generically (for example 'a top-5 Mexican bank').",
  "Reply with the question only.",
].join(" ");

const DRAFT_SYSTEM = [
  "Turn the interview transcript into ONE corpus document in English, in markdown, written in the third person.",
  "Use only facts the owner stated; invent nothing. The id is a kebab-case slug. The body has no frontmatter.",
  "Never write the name of a banking client or any salary figure: describe such a client generically.",
].join(" ");

const render = (transcript: readonly InterviewTurn[]) =>
  transcript.map((turn) => `${turn.role === "user" ? "OWNER" : "INTERVIEWER"}: ${turn.content}`).join("\n\n");

// Resolved per request, like the chat route: a missing key fails this request, never the build.
const model = () => createChatProvider().chatModel(DEFAULT_CHAT_MODEL_ID);

export const POST = createInterviewHandler({
  getSecret: () => process.env[SECRET_ENV],
  scan: scanCommitted,
  askNext: async (transcript) => {
    const { text } = await generateText({
      model: model(),
      system: ASK_SYSTEM,
      prompt: transcript.length === 0 ? "Begin the interview." : render(transcript),
    });
    return text.trim();
  },
  draftDocument: async (transcript, typeHint) => {
    const { output } = await generateText({
      model: model(),
      system: DRAFT_SYSTEM,
      prompt: `${typeHint ? `Preferred type: ${typeHint}\n\n` : ""}${render(transcript)}`,
      output: Output.object({ schema: draftSchema }),
    });
    return output;
  },
  today: () => new Date().toISOString().slice(0, 10),
});
