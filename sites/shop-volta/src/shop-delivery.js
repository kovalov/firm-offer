// "Report a delivery (demo)" on the page of Volta Audio. The visitor gives the code of a reserved
// Echo Mini offer and chooses the day. The shop's server signs the report and sends it to the
// public ledger (POST /api/demo/delivery).
//
// The page never lists the offer codes of other visitors: anyone with a code can read the full
// offer, and it names the buyer's city. The visitor types the code, or the link of a reserved
// row on the Firm Offer page gives it after "#delivery=". A browser sends that part to no server.

const LEDGER_ENTRIES = "{{origin:compare}}/ledger/entries";

const form = document.querySelector("#delivery-form");
const input = form.querySelector("#delivery-ref");
const status = document.querySelector("#delivery-status");
const buttons = [...form.querySelectorAll("button[data-days-late]")];

const REFUSALS = {
  bad_request: "This is not an offer code. A code has 8 letters and digits.",
  offer_not_found: "Volta Audio has no offer with this code.",
  not_a_demo_item: "This offer is not for Echo Mini. You can report a delivery only for this demo item.",
  not_reserved: "Nobody reserved this offer. Reserve it on Firm Offer first.",
};

function formatDate(isoDate) {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${isoDate}T00:00:00Z`));
}

function ledgerNote(ledger) {
  if (ledger?.recorded) {
    const link = document.createElement("a");
    link.href = `${LEDGER_ENTRIES}?after=${ledger.seq - 1}&limit=1`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = `entry ${ledger.seq} of the public ledger`;
    return [" The report is ", link, "."];
  }
  if (ledger?.error === "promise_not_found") {
    return [' The ledger does not have this promise yet. Click "Record promises in the ledger" on Firm Offer, then click a button here again to send the same report.'];
  }
  return [" The public ledger did not confirm this report. Click a button again to send the same report."];
}

function fillFromAddress() {
  const code = new URLSearchParams(location.hash.slice(1)).get("delivery");
  if (!code) return;
  input.value = code.slice(0, input.maxLength);
  status.textContent = "";
  form.scrollIntoView({ block: "center" });
}

async function report(daysLate) {
  const ref = input.value.toUpperCase().replace(/[\s-]/g, "");
  for (const button of buttons) button.disabled = true;
  status.textContent = "Signing the report…";
  try {
    const response = await fetch("/api/demo/delivery", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref, days_late: daysLate }),
    });
    if (response.status === 429) {
      status.textContent = "Too many reports. Wait one minute, then try again.";
      return;
    }
    const body = await response.json();
    if (REFUSALS[body.error]) {
      status.textContent = REFUSALS[body.error];
      return;
    }
    if (!response.ok) throw new Error(`The shop server answered ${response.status}.`);
    const { delivered_on: deliveredOn } = body.report.statement;
    const intro = body.repeated ? "This offer already has a report, and the first report is final" : "Volta Audio signed the report";
    const result = body.result === "late" ? "late" : "on time";
    status.replaceChildren(
      `${intro}: delivered on ${formatDate(deliveredOn)}, promised by ${formatDate(body.promised_date)}. This is ${result}.`,
      ...ledgerNote(body.ledger),
    );
  } catch (error) {
    status.textContent = "The shop did not confirm the report. Try again.";
    console.warn("Delivery report failed", error);
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  // Enter in the field submits with the first button: the promised day.
  report(Number((event.submitter ?? buttons[0]).dataset.daysLate));
});
addEventListener("hashchange", fillFromAddress);
fillFromAddress();
