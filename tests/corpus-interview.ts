/** Shared fixtures for the corpus-interview tests. Obvious fakes only; no real name appears here. */
import { createInterviewHandler, scanCommitted, SECRET_HEADER } from "../lib/corpus/interview.ts";
import type { Draft, InterviewDeps, InterviewTurn } from "../lib/corpus/interview.ts";

export const FAKE_SECRET = "fake-secret-for-tests-only";
export const URL_ = "https://example.com/api/corpus/interview";

export const GOOD_DRAFT: Draft = {
  id: "example-project",
  title: "Example Project",
  type: "project",
  body: "# Example Project\n\nA forecasting service the owner built.\n",
};

export type Calls = { askNext: number; draftDocument: number };

/** Real scan, real handler; only the model and the clock are fakes. Every required dep is supplied. */
export function makeDeps(overrides: Partial<InterviewDeps> = {}): { deps: InterviewDeps; calls: Calls } {
  const calls: Calls = { askNext: 0, draftDocument: 0 };
  const deps: InterviewDeps = {
    getSecret: () => FAKE_SECRET,
    scan: scanCommitted,
    askNext: async () => {
      calls.askNext++;
      return "What problem did the project solve?";
    },
    draftDocument: async () => {
      calls.draftDocument++;
      return GOOD_DRAFT;
    },
    today: () => "2026-12-09",
    ...overrides,
  };
  return { deps, calls };
}

export const makeHandler = (overrides: Partial<InterviewDeps> = {}) => {
  const made = makeDeps(overrides);
  return { handler: createInterviewHandler(made.deps), calls: made.calls };
};

export function post(body: unknown, secret: string | null = FAKE_SECRET): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (secret !== null) headers.set(SECRET_HEADER, secret);
  return new Request(URL_, { method: "POST", headers, body: JSON.stringify(body) });
}

export const turn = (role: InterviewTurn["role"], content: string): InterviewTurn => ({ role, content });
