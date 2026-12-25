// The same file as shop-site/common/no-model-badge.js: the comparison site does not get that folder.
//
// The badge of the runtime chat names the "model" of the last reply as a "real LLM". When the
// free allowance of the site is used up, no model answers: the proxy sends its own text or the
// fixed script, with a name that starts with "firm-offer/". Then the badge must say so.

const NO_MODEL = "firm-offer/";

/** Correct the badge after each model call. trace comes from boot(), and so after the runtime's own listener. */
export function installNoModelBadge(trace) {
  trace.addEventListener("event", ({ detail }) => {
    if (detail?.kind !== "model_call" || detail.phase !== "end" || !detail.respModel?.startsWith(NO_MODEL)) return;
    const badge = document.querySelector("#agent-app .ns-llmbadge");
    if (!badge) return;
    badge.className = "ns-llmbadge mock";
    badge.textContent = "No AI model answered";
    badge.title = "The free model allowance of this site is used up. A fixed text or script answered.";
  });
}
