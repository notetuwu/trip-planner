// Settings → Plan style → Your taste (experimental): the switch, how many places are rated, which model writes the
// profile, the profile to read and correct, writing it anew from the ratings, and forgetting it all
// (web/src/taste/taste.ts). With a model picked (to write it, or to plan) that doesn't run on this computer, the card
// says it isn't used with that one, and offers to allow it: past a warning, and with the warning staying on the card
// for as long as it's on.
import type { Taste } from "../../../shared/taste";
import { BAD_LUCK, isLocalModel } from "../../../shared/taste";
import { api, esc, toast } from "../core/dom";
import { icon } from "../core/icons";
import { streamRequest } from "../core/progress";
import type { AppPrefs } from "../core/prefs";
import { state } from "../core/state";
import { askConfirm } from "../core/ask";
import { copyModelMenu } from "../generate/models";
import { setTaste, tasteNow, tasteOn } from "../taste/taste";

/** How many ratings a profile needs (as the server has it). */
const ENOUGH = 8;
let busy: { status: string; abort: AbortController } | null = null;
/** The model picked on the card to write the profile ("": the one that plans). */
let writer = "";
/** The model that writes the profile, and whether it and the one that plans run on this computer. */
const model = () => writer || state.model;
const local = () => isLocalModel(model());
const planLocal = () => isLocalModel(state.model);
const nameOf = (id: string) => [...(document.querySelector<HTMLSelectElement>("#model")?.options || [])].find((o) => o.value === id)?.textContent?.trim() || id || "";
const modelName = () => nameOf(model());

const RISK = "A profile of what you like, and the places you've been to and what you thought of them, is exactly the kind of data advertisers pay for. Sent to a model that isn't on this computer, it's on that company's servers: it may be kept, read or used there under their terms, and it can't be taken back.";

/** The card; `seg` draws an on/off button of the app's settings. */
export function tasteCardHtml(app: AppPrefs, seg: (k: "taste", v: boolean, label: string) => string) {
  writer = app.tasteModel || "";
  const on = app.taste, cloud = app.tasteCloud, may = local() || cloud, name = esc(modelName() || "the selected model"), planName = esc(nameOf(state.model) || "the model that plans");
  // The models in play that don't run on this computer: the one that writes the profile, the one that plans.
  const foreign = [...new Set([local() ? "" : name, planLocal() ? "" : planName].filter(Boolean))], names = foreign.join(" and "), many = foreign.length > 1;
  const sent = [planLocal() ? "" : `your profile and the places you rated near a trip can be sent to ${planName} with a plan (you're asked each time)`, local() ? "" : `all your ratings are sent to ${name} when it writes the profile`].filter(Boolean).join(", and ");
  // Shown only where a model of someone else's is in play: one is picked now, or they are allowed.
  const others = !foreign.length && !cloud ? "" : `
      ${foreign.length && cloud ? `<div class="taste-warn" role="alert">${icon("warn")}<div><b>Risky: ${names} ${many ? "don't" : "doesn't"} run on this computer</b>
        <span>With this on, ${sent}. ${RISK} Use local models unless you accept that.</span></div></div>` : ""}
      <div class="set-row"><div><b>Also with models that aren't on this computer</b><div class="hint">${cloud
    ? (foreign.length ? "Not recommended. Switch it off to keep your taste on this computer." : "On: a model like Claude or Gemini would be sent your profile when it plans. The models picked now are local, so nothing is sent.")
    : `Off: ${names} ${many ? "aren't" : "isn't"} on this computer, so nothing about your taste is sent there: plans made with such a model don't use the profile, and it can't write it. Switching this on is risky.`}</div></div>
        <div class="segs"><button type="button" class="seg${cloud ? " on" : ""}" data-taste-cloud="1">On</button><button type="button" class="seg${cloud ? "" : " on"}" data-taste-cloud="0">Off</button></div></div>`;
  const t = tasteNow(), counted = t.ratings.filter((r) => !r.why?.includes(BAD_LUCK)), liked = counted.filter((r) => r.like).length, fine = counted.filter((r) => r.ok).length;
  const newer = t.profileFrom ? counted.length - t.profileFrom : 0;
  const body = !on ? "" : !tasteOn() ? `<p class="hint">The ratings are kept on the computer the planner runs on, and only shown there.</p>` : `
      <div class="set-row taste-row"><div><b>Places rated</b><div class="hint">${t.ratings.length
    ? `${counted.length} so far: ${liked} liked, ${fine ? `${fine} alright, ` : ""}${counted.length - liked - fine} not.${t.ratings.length > counted.length ? ` (${t.ratings.length - counted.length} more were bad luck on the day and don't count.)` : ""}`
    : "None yet. Use the thumbs on the days of a trip as they really went (the itinerary's Actual view, from your journal), or on any place you know in the map's place panel."}</div></div></div>
      <div class="set-row"><div><b>Model that writes the profile</b><div class="hint">Reads your ratings when you click the button under the profile, and at no other time. Plans use the profile with whichever model plans them.</div></div>
        <select id="tasteModel" aria-label="Model that writes the profile"></select></div>${others}
      <div class="taste-profile">
        <label for="tasteProfile"><b>Your profile</b><span class="hint">What the model that plans is told about your taste${planLocal() ? "" : cloud ? ` (now ${planName}, which isn't on this computer)` : ` (not ${planName}: it isn't on this computer)`}. Correct it as you like: your wording is kept when it's written again.${t.profileAt ? ` Last written from ${t.profileFrom} ratings on ${esc(t.profileAt)}${newer > 0 ? `; ${newer} rated since` : ""}.` : ""}</span></label>
        <textarea id="tasteProfile" rows="8" spellcheck="true" placeholder="${counted.length < ENOUGH ? `Written from your ratings once there are ${ENOUGH} (${counted.length} so far). You can also write it yourself.` : "Not written yet."}">${esc(t.profile)}</textarea>
        <div class="taste-acts">
          <button type="button" class="btn" id="tasteWrite"${(counted.length < ENOUGH || !may) && !busy ? " disabled" : ""} title="${counted.length < ENOUGH ? `Needs ${ENOUGH} rated places` : !may ? "Needs a local model picked above: your ratings aren't sent to any other" : local() ? `${name} reads the ratings on this computer and writes the profile` : `Sends all your ratings to ${name}, which isn't on this computer`}">${icon(busy ? "stop" : "sparkles")} ${busy ? "Stop" : t.profile ? "Write again from my ratings" : "Write from my ratings"}</button>
          <span class="hint" id="tasteStatus">${busy ? esc(busy.status) : may ? "" : "Pick a local model above to write it."}</span>
          <button type="button" class="btn danger" id="tasteForget"${t.ratings.length || t.profile ? "" : " disabled"}>${icon("trash")} Forget everything</button>
        </div>
      </div>`;
  return `
    <div class="set-card taste-card">
      <b class="card-title">${icon("heart")} Your taste <span class="tag-exp">experimental</span></b>
      <div class="set-row"><div><b>Learn what I like</b><div class="hint">Thumbs up and down on the days of your trips as they really went, and on places on the map. From them a local model writes a short profile of your taste, and plans made by a local model lean towards it. The ratings and the profile are one file on this computer (not in a trip's save, a shared trip, the phone file or anything synced), and they aren't sent to Claude, Gemini or any other model that isn't running here unless you allow that yourself: plans made with those don't use it.</div></div>
        <div class="segs">${seg("taste", true, "On")}${seg("taste", false, "Off")}</div></div>${body}
    </div>`;
}

/** `save`: keeps a setting of the app's (and the card's own copy of them). */
export function wireTasteCard(redraw: () => void, save: (part: Partial<AppPrefs>) => Promise<void>, cloud: boolean) {
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-taste-cloud]")) b.onclick = async () => {
    const want = b.dataset.tasteCloud === "1";
    if (want === cloud) return;
    if (want && !(await askConfirm({ title: "Send your taste to other companies' models?", text: `${RISK}\n\nWith this on, a model that isn't on this computer (Claude, Gemini, an API key's) can get your profile and the rated places near the trip with a plan it makes, and all your ratings when you have it write the profile. You're asked again each time before anything is sent.\n\nOnly a local model keeps this on your computer. Not recommended.`, ok: "Allow it anyway", cancel: "Keep it local", danger: true }))) return;
    await save({ tasteCloud: want });
    redraw();
  };
  const pick = document.querySelector<HTMLSelectElement>("#tasteModel");
  if (pick) {
    copyModelMenu(pick, writer);
    pick.onchange = async () => { await save({ tasteModel: pick.value }); redraw(); };
  }
  const area = document.querySelector<HTMLTextAreaElement>("#tasteProfile");
  if (area) area.onchange = async () => {
    try { setTaste(await api<Taste>("/api/taste/profile", { method: "POST", body: JSON.stringify({ profile: area.value }) })); toast("Saved"); }
    catch (e) { toast(`Couldn't save the profile: ${(e as Error).message}`); }
  };
  const write = document.querySelector<HTMLButtonElement>("#tasteWrite");
  if (write) write.onclick = async () => {
    if (busy) { busy.abort.abort(); return; }
    if (!local() && !cloud) { toast("Pick a local model first: your ratings aren't sent to any other."); return; }
    if (!local() && !(await askConfirm({ title: `Send all your ratings to ${modelName() || "this model"}?`, text: `It doesn't run on this computer. Every place you rated, where it is, what you thought of it and why goes to it now.\n\n${RISK}`, ok: "Send them", cancel: "Don't send", danger: true }))) return;
    const abort = new AbortController();
    busy = { status: "Starting…", abort };
    redraw();
    try {
      const { taste } = await streamRequest<{ taste: Taste }>("/api/taste/write", { model: model() }, (l) => {
        if (busy) busy.status = `${l.status}${l.seconds ? ` · ${l.seconds}s` : ""}`;
        const el = document.querySelector("#tasteStatus"); if (el && busy) el.textContent = busy.status;
      }, abort.signal);
      busy = null;
      setTaste(taste);
    } catch (e) {
      busy = null;
      if ((e as Error).name !== "AbortError") toast(`Couldn't write the profile: ${(e as Error).message}`);
    }
    redraw();
  };
  const forget = document.querySelector<HTMLButtonElement>("#tasteForget");
  if (forget) forget.onclick = async () => {
    if (!(await askConfirm({ title: "Forget your taste?", text: "Every rating and the profile are deleted from this computer. This can't be undone.", ok: "Forget everything", danger: true }))) return;
    try { setTaste(await api<Taste>("/api/taste/forget", { method: "POST", body: "{}" })); } catch (e) { toast(`Couldn't delete it: ${(e as Error).message}`); }
    redraw();
  };
}
