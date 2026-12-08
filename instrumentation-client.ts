/**
 * BotID's client half (T9, S15).
 *
 * Next.js loads this before the app's own code, and the script it installs attaches challenge headers to the
 * requests listed below. A route missing from `protect` always reports a bot server-side, which is the most
 * common way BotID appears broken, so this list and the server check have to be read together.
 *
 * `fetch` or XHR only: a plain `<form action method>` post carries no headers and cannot be protected. The
 * chat client (T11) talks to this route with `fetch`, which is what BotID requires.
 *
 * Basic level, which is free on every plan. Deep Analysis is billed per `checkBotId()` call and is the
 * owner's decision, not a default.
 */
import { initBotId } from "botid/client/core";

initBotId({
  protect: [{ path: "/api/chat", method: "POST" }],
});
