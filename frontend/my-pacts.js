import { walletContext } from "./wallet.js";
import { canonicalDraft, importDraft } from "/treasury.js";

const $ = id => document.getElementById(id);
let listVersion = 0, choiceVersion = 0, active = null, loading = false;
const status = message => { $("my-pacts-status").textContent = message; };
const sameSession = session => walletContext().session === session;
const roleName = role => ({founder:"Founder", treasurer:"Treasurer", accreditor:"Accreditor", observer:"Accountant / observer"})[role] ?? "Participant";
const draft = () => importDraft($("draft").value);

export function selectedPact() { return active; }
export function hasPactEdits() {
  if (!active) return false;
  try { return canonicalDraft(draft()) !== canonicalDraft(active.draft); }
  catch { return true; }
}

function controls() {
  const connected = Boolean(walletContext().session);
  $("my-pacts-save").disabled = !connected || loading;
  $("my-pacts-update").disabled = !connected || loading || !active?.isOwner || Boolean(active.progressId) || !hasPactEdits();
  $("my-pacts-refresh").disabled = !connected || loading;
  $("my-pacts-selection").textContent = !active ? "No saved pact is open." :
    `Open: ${active.draft.period} · ${active.isOwner ? "Creator (draft management)" : "Member"}${active.roles?.length ? " · "+active.roles.map(roleName).join(", ") : ""}${hasPactEdits() ? " · Unsaved local edits" : ""}`;
}

function changed() {
  controls();
  window.dispatchEvent(new CustomEvent("daopact-pact-state", {detail:active}));
}

function choose(pact, {replaceDraft = true} = {}) {
  const switching = active?.id !== pact?.id;
  if (switching) window.dispatchEvent(new CustomEvent("daopact-pact-switch", {detail:{pact}}));
  active = pact;
  if (replaceDraft && pact) {
    $("draft").value = JSON.stringify(pact.draft, null, 2);
    $("draft").dispatchEvent(new CustomEvent("input", {bubbles:true,detail:{restored:true}}));
    $("simulate").click();
  }
  changed();
  if (switching) window.dispatchEvent(new CustomEvent("daopact-pact-opened", {detail:{pact}}));
}

export async function openSavedPact(id, {confirmSwitch = true} = {}) {
  if (hasPactEdits() && confirmSwitch &&
      !window.confirm("Discard these unsaved local edits and open the saved pact?")) return;
  const context = walletContext(), attempt = ++choiceVersion;
  if (!context.session) throw new Error("Connect your wallet, then open the pact.");
  const {pact} = await context.json("/api/pacts/get", {id});
  if (attempt !== choiceVersion || !sameSession(context.session)) return;
  choose(pact);
  status(pact.progressId ? "Saved pact opened. Loading transaction progress from the server." :
    "Saved pact opened. Terms are saved, but no on-chain state is confirmed.");
  await refreshPacts({silent:true});
}

const nextAction = pact => pact.progressId ? "Open to check transaction progress." :
  pact.isOwner ? "Compare and save terms, or invite collaborators." :
    pact.roles?.includes("observer") ? "Open the public receipt when its link is available." :
      "Open to review the terms and available role actions.";

export async function refreshPacts({silent = false} = {}) {
  const attempt = ++listVersion, list = $("my-pacts-list"), context = walletContext();
  list.replaceChildren();
  controls();
  if (!context.session) { status("Connect your wallet to see created and joined pacts."); return; }
  if (!silent) status("Loading your pacts…");
  try {
    const {pacts} = await context.json("/api/pacts/list", {});
    if (attempt !== listVersion || !sameSession(context.session)) return;
    if (!silent) status(pacts.length ? `${pacts.length} saved or joined pact(s).` :
      "No saved or joined pacts. Save a draft or open an invitation link.");
    for (const pact of pacts) {
      const li = document.createElement("li"), label = document.createElement("span"), button = document.createElement("button");
      const ownership = pact.isOwner ? "Creator" : "Joined";
      const roles = pact.roles?.map(roleName).join(", ") || "No assigned collaborator role";
      label.textContent = `${pact.draft.period} · ${ownership} · ${roles} · ${pact.progressId ? "Transaction progress recorded" : "Saved draft"} · ${nextAction(pact)} `;
      button.type = "button";
      button.textContent = pact.id === active?.id ? "Open pact again" : "Open pact";
      button.setAttribute("aria-label", `Open pact: ${pact.draft.period}`);
      button.setAttribute("aria-current", pact.id === active?.id ? "true" : "false");
      button.onclick = async () => {
        button.disabled = true;
        try { await openSavedPact(pact.id); }
        catch (error) { if (sameSession(context.session)) status(`Could not open pact: ${error.message}`); }
        finally { button.disabled = false; }
      };
      li.append(label, button);
      list.append(li);
    }
  } catch(error) {
    if (attempt === listVersion && sameSession(context.session))
      status(`Pacts unavailable. Reconnect if your session expired. ${error.message}`);
  }
}

async function save(update) {
  const context = walletContext(), before = active, attempt = ++choiceVersion;
  if (!context.session || loading || (update && !before?.isOwner)) return;
  loading = true;
  controls();
  try {
    const body = {draft:draft(), ...(update ? {id:before.id} : {})};
    const {pact} = await context.json(update ? "/api/pacts/update" : "/api/pacts/create", body);
    if (attempt !== choiceVersion || !sameSession(context.session)) return;
    let editorUnchanged=false;
    try { editorUnchanged=canonicalDraft(draft())===canonicalDraft(body.draft); } catch {}
    choose(pact,{replaceDraft:editorUnchanged});
    status(!editorUnchanged ? "The submitted version was saved. Your newer editor changes are still unsaved." :
      update ? "Draft updated on the server. Review the changed fingerprint." :
        "Draft saved on the server. This does not create an on-chain pact.");
    await refreshPacts({silent:true});
  } catch(error) {
    if (attempt === choiceVersion && sameSession(context.session)) status(`Could not save draft: ${error.message}`);
  } finally {
    loading = false;
    controls();
  }
}

$("my-pacts-refresh").onclick = () => void refreshPacts();
$("my-pacts-save").onclick = () => void save(false);
$("my-pacts-update").onclick = () => void save(true);
$("draft").addEventListener("input", changed);
$("load").addEventListener("click", () => {
  ++choiceVersion;
  if (active) choose(null, {replaceDraft:false});
  changed();
  if (walletContext().session) void refreshPacts({silent:true});
});
window.addEventListener("daopact-progress", event => {
  const detail = event.detail;
  if (!detail?.pactId || detail.pactId !== active?.id || !detail.progress?.id || active.progressId === detail.progress.id) return;
  active = {...active, progressId:detail.progress.id};
  changed();
});
window.addEventListener("daopact-wallet", () => {
  ++choiceVersion;
  if (active) {
    choose(null, {replaceDraft:false});
    $("fixture").value = "2";
    $("load").click();
    $("draft").dispatchEvent(new Event("input", {bubbles:true}));
  }
  void refreshPacts();
});
void refreshPacts();
