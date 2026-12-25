// The five moments of a record's life, one at a time.

interface Step {
  stellar: string;
  session: string;
  call: string;
  event: string;
  says: string;
}

const STEPS: Record<string, Step> = {
  over: {
    stellar: "0",
    session: "0",
    call: "hub.delegate(&app, &key, &state,\n    &operator, &engine_app, &data);",
    event: "delegated",
    says: "Your contract gives the hub a copy of the record and stops changing it. The session gets the same bytes a moment after the ledger closes.",
  },
  play: {
    stellar: "0",
    session: "120",
    call: "counter.increment(delegation);",
    event: "Nothing yet",
    says: "Ordinary contract calls, signed with a key that only works on the session. Stellar does not see them one by one.",
  },
  commit: {
    stellar: "120",
    session: "120",
    call: "port.commit(delegation, state);\nport.act(delegation, &contract, data);",
    event: "committed, then action_ran",
    says: "The operator signs the new state and Stellar stores it. The same transaction can call one of your contracts. The record keeps flying.",
  },
  home: {
    stellar: "120",
    session: "–",
    call: "hub.request_undelegation(&app, &key);\nport.release(delegation, state);",
    event: "committed, with released set",
    says: "Either side can end it. The hub calls flyby_undelegate on your contract with the last state, and the record is yours to change again.",
  },
  quiet: {
    stellar: "120",
    session: "165",
    call: "hub.rollback(&app, &key);",
    event: "rolled_back",
    says: "Ask for the record. If the operator stays silent for 720 ledgers, about an hour, your contract takes the last committed state. The 45 adds after it are lost.",
  },
};

const part = (name: string) => document.querySelector<HTMLElement>(`#life [data-part="${name}"]`)!;
const buttons = [...document.querySelectorAll<HTMLButtonElement>("#life [data-step]")];

export function showStep(name: string) {
  const step = STEPS[name]!;
  const stage = document.getElementById("stage")!;
  // A screen reader would read all of it out again.
  if (stage.dataset.at === name) return;
  stage.dataset.at = name;
  for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.step === name));
  for (const key of ["stellar", "session", "call", "event", "says"] as const) part(key).textContent = step[key];
}

for (const b of buttons) b.onclick = () => showStep(b.dataset.step!);
showStep("over");
