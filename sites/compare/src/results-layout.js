// The order of the comparison page around one message.
//
// While the assistant works, the form and the chat come first: the buyer answers each
// consent card in the chat, so the page does not move them. When a message ends with rows,
// the results come first, the page scrolls to them, the list of agents folds and each
// answered consent card becomes one line (compare.css, .layout[data-phase="answered"]).
// The chat stays visible in both phases: the conformance check needs its input.

/**
 * layout: the .layout element. results, assistant: the results and assistant sections.
 * agentsPanel: the <details> around the runtime's list of agents.
 * Return { working, answered }. Call working() when a message starts, and answered() when
 * a message ends with rows in the table.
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

  function answered() {
    layout.dataset.phase = "answered";
    agentsPanel.open = false;
    results.scrollIntoView({ block: "start", behavior: behavior() });
  }

  return { working, answered };
}
