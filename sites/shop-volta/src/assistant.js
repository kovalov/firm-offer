// Boot the browser runtime in the assistant section. The page works without it.
// The shop has no irreversible actions and calls no partner sites, so the runtime's own
// dialogs and consent cards stay unchanged.

const GREETING = "I can get you a firm offer from Volta Audio. Name a model and a delivery city.";

async function start() {
  const status = document.querySelector("#assistant-status");
  const siteBase = new URL("./", import.meta.url).href;
  try {
    const { boot } = await import("./runtime/index.js");
    await boot("#agent-app", {
      originUrl: siteBase,
      sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
    });
    status.textContent = "Assistant connected to this page.";
    const first = document.querySelector("#ns-msgs .ns-msg.bot");
    if (first) first.textContent = GREETING;
  } catch (error) {
    status.textContent = "The assistant could not load. You can still use the page directly.";
    console.error("Assistant startup failed", error);
  }
}

start();
