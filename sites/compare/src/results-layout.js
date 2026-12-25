// The order of the comparison page around one message.
//
// A request from the form starts the cards of the shops (asking-shops.js) and opens the window of
// the assistant (assistant-window.js), where the buyer answers each consent card. When a message
// ends with rows, the page scrolls to the results, and the window closes unless the buyer opened
// it. A message that adds no rows, such as "Thanks", keeps the shown table and the window with
// its answer.

/**
 * layout: the main element. results, asking: the sections. assistant: the window of
 * installAssistantWindow. askingShops: the cards of installAskingShops.
 * Return { working, answered }. Call working({ request }) when a message starts: request is true
 * for a request from the form. Call answered() when a message ends and the table shows rows:
 * answered({ scroll: false }) when the message added no rows. Call ended() when a message ends
 * without a table.
 */
export function installResultsLayout({ layout, results, asking, assistant, askingShops }) {
  const scrollTo = (section) => section.scrollIntoView({
    block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });

  function working({ request = false } = {}) {
    layout.dataset.phase = "working";
    if (!request) return;
    askingShops.start();
    assistant.show();
    scrollTo(asking);
  }

  function ended() {
    askingShops.stop();
    layout.dataset.phase = "ended";
  }

  function answered({ scroll = true } = {}) {
    askingShops.stop();
    layout.dataset.phase = "answered";
    if (!scroll) return;
    assistant.settle();
    scrollTo(results);
  }

  return { working, ended, answered };
}
