// The order of the comparison page around one message.
//
// While the assistant works, the form and the chat come first: the buyer answers each
// consent card in the chat, so the page does not move them. When a message ends with rows,
// the results come first, the page scrolls to them and the list of agents folds
// (compare.css, .layout[data-phase="answered"]). A message that adds no rows, such as
// "Thanks", puts the shown table first again, without a scroll. The chat stays visible in
// both phases: the conformance check needs its input.

/**
 * layout: the .layout element. results, assistant: the results and assistant sections.
 * agentsPanel: the <details> around the runtime's list of agents.
 * Return { working, answered }. Call working() when a message starts. Call answered() when a
 * message ends and the table shows rows: answered({ scroll: false }) when the message added
 * no rows.
 */
export function installResultsLayout({ layout, results, assistant, agentsPanel }) {
  const behavior = () => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

  function working() {
    const moved = layout.dataset.phase === "answered";
    layout.dataset.phase = "working";
    agentsPanel.open = true;
    // The results went back under the chat: keep the chat, with its consent cards, in view.
    if (moved) assistant.scrollIntoView({ block: "nearest", behavior: behavior() });
  }

  function answered({ scroll = true } = {}) {
    layout.dataset.phase = "answered";
    // In developer mode the same panel holds the execution log: keep it open.
    if (agentsPanel.querySelector("[data-ns-slot]")?.closest("#agent-app")?.dataset.dev !== "true") agentsPanel.open = false;
    if (scroll) results.scrollIntoView({ block: "start", behavior: behavior() });
  }

  return { working, answered };
}
