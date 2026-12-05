/**
 * Model routing (S13, T7).
 *
 * S13's requirement is that "switching the selected model changes only the model identifier passed to the
 * provider". That is why a model here is a string and a label, nothing more: there is no per-model adapter,
 * no branch on the provider, and no capability flag the route reads. OpenRouter is the routing layer, so the
 * identifier is the whole configuration.
 *
 * PROVISIONAL LIST. The owner has not chosen the three models yet (S13 records the Stitch design's
 * `Gemini 2.5 / Claude 3.7 / GPT-4o` as placeholders). These three are stand-ins so the pipeline runs
 * end to end today, and they were not picked from memory: on 2026-12-04 OpenRouter's public catalog
 * (`GET /api/v1/models`) listed 471 models, 12 of them `:free`, and only FOUR of those declare
 * `structured_outputs` in `supported_parameters`: `baidu/ernie-5.5-flash-preview`, `liquid/lfm-3-1.7b`,
 * `nvidia/nemotron-3.5-super-vl` and `particle-ai/particle-1`. That is the constraint that matters, because
 * S5 needs a validated payload rather than prose, and it leaves the owner one spare candidate rather than
 * two. (An earlier version of this comment said five and named four; the count is four.) Three different
 * vendors are used to keep the design's intent. Replacing them is an edit to this array.
 *
 * The catalog's `supported_parameters` is the provider's own claim, not a measurement. T4b already found a
 * catalog that did not advertise a parameter the API accepted; the mitigation lives in `provider.ts`.
 */
export type ChatModel = {
  /** The OpenRouter identifier, in `provider/model` form. The only thing that changes between models. */
  id: string;
  /** What the model picker shows. Not sent anywhere. */
  label: string;
};

/**
 * Measured live through this exact pipeline on 2026-12-04, one grounded question
 * ("Which project forecasts time series?" against one 4castly chunk):
 *
 *   nvidia/nemotron-3.5-super-vl  13 partials  1.6s   correct project_cards
 *   particle-ai/particle-1        10 partials  12.1s  correct project_cards
 *   baidu/ernie-5.5-flash-preview  1 partial   1.8s   EMPTY contact_card for a project question
 *
 * All three honoured the schema, so the catalog's claim held and `require_parameters` is in the path. Two
 * findings the schema cannot catch, recorded for S13's open decision and for T15's eval suite: a payload can
 * be perfectly valid and still answer the wrong question (ERNIE picked the wrong block type), and twelve
 * seconds is not a chat. Order below is that measurement, best first, which is also the default.
 */
export const CHAT_MODELS: readonly ChatModel[] = [
  { id: "nvidia/nemotron-3.5-super-vl:free", label: "Nemotron 3.5 Super" },
  { id: "particle-ai/particle-1:free", label: "Particle 1" },
  { id: "baidu/ernie-5.5-flash-preview:free", label: "ERNIE 5.5 Flash" },
] as const;

export const DEFAULT_CHAT_MODEL_ID = CHAT_MODELS[0]!.id;

export function isKnownModelId(id: string): boolean {
  return CHAT_MODELS.some((model) => model.id === id);
}

/**
 * There is deliberately no `resolveModelId` here. It existed, duplicating the allowlist check and its
 * message, and nothing but its own tests ever called it: the request schema in `request.ts` is the single
 * gate, so the tests were pinning a branch that never ran while appearing to cover the one that does. The
 * rule those tests described still holds and is asserted there: an unknown id is REFUSED, never replaced by
 * the default, because a silent fallback would serve one model while the picker shows the visitor another,
 * and because the allowlist is what stops a request body from naming an arbitrary paid model on the owner's
 * key. `undefined` becomes the default through the schema's own `.default()`.
 */
