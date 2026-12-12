import { walletContext } from "./wallet.js";
import { hasPactEdits, openSavedPact, selectedPact } from "./my-pacts.js";

const $ = id => document.getElementById(id);
const roles = {
  founder: {
    name:"Founder",
    task:"Review the shared pact version and sign only with your own wallet when ready.",
    boundary:"A session review is not a transaction signature. Each founder controls their own key."
  },
  treasurer: {
    name:"Treasurer",
    task:"Prepare the next permitted treasury action and follow its receipt.",
    boundary:"Preparing a transaction does not authorize spending or replace other required signatures."
  },
  accreditor: {
    name:"Accreditor",
    task:"Review the period criterion and attest to submitted sales counts with an evidence commitment.",
    boundary:"Accreditation does not independently verify external sales and cannot count as founder approval."
  },
  observer: {
    name:"Accountant / observer",
    task:"Inspect the public receipt and reconcile payouts, reserve and fees.",
    boundary:"Read-only receipt access. No review, signing or spending authority."
  }
};
const text = (id, value) => { $(id).textContent = value; };
const roleName = role => roles[role]?.name ?? "Participant";
const date = value => value != null && Number.isFinite(Number(value)) ? new Date(Number(value)).toLocaleString() : "Not available";
const fact = (id, source, detail) => {
  $(id).textContent = detail;
  $(id).dataset.source = source;
  text(id+"-source", "Source: "+source);
};
let progress = null, publicReceipt = null, preview = null, testLink = null, sent = [], sentEpoch = 0;
let activeInviteToken = null, claim = null, claimEpoch = 0, busyClaim = false, busySend = false, inboxEpoch = 0, claimHandle = null, mailMode = "unknown";

function getWorkingDraft() {
  try {
    const d = JSON.parse($("draft").value);
    return d && typeof d.period === "string" && Array.isArray(d.founders) ? d : null;
  } catch { return null; }
}

function roleAllowed(session, pact, d) {
  if (!session || !d) return false;
  if (session.role === "observer") return Boolean(pact?.roles?.includes("observer"));
  const founder=d.founders.some(f=>f.keyHash===session.keyHash);
  const accreditor=d.accreditor===session.keyHash;
  if (pact && !pact.isOwner && !pact.roles?.includes(session.role)) return false;
  if (session.role === "founder") return d.founders.some(f => f.keyHash === session.keyHash && f.address === session.address);
  if (session.role === "accreditor") return accreditor;
  if (session.role === "treasurer") return !founder && !accreditor && (!pact?.treasurerKeyHash || pact.treasurerKeyHash===session.keyHash);
  return false;
}

function invitationEditorAllowed() {
  const pact = selectedPact(), session = walletContext().session;
  return Boolean(session && pact && !hasPactEdits() && session.role !== "observer" &&
    (pact.isOwner || pact.roles?.includes(session.role)));
}

function boardActivity(rows) {
  const list = $("board-activity");
  list.replaceChildren();
  for (const [source, value] of rows) {
    const entry = document.createElement("li");
    entry.textContent = source+": "+value;
    list.append(entry);
  }
}

function renderBoard() {
  const session = walletContext().session, role = session?.role, pact = selectedPact();
  const draft = getWorkingDraft(), changed = hasPactEdits();
  const p = progress?.pactId === (pact?.id ?? null) ? progress.progress : null;
  const allowed = roleAllowed(session, pact, draft);
  const active = Boolean(pact?.id && !changed);
  const receipt = publicReceipt && (!pact || p?.closingHash === publicReceipt.closingHash) ? publicReceipt : null;
  text("board-title", pact ? pact.draft.period : "Shared pact workspace");
  text("board-context", !session ? "Connect a wallet to load private pacts. A public receipt does not require a wallet." :
    !pact ? `${roleName(role)} wallet session verified. Open or save a pact to switch to its server-backed view.` :
      `Server-saved pact · ${pact.isOwner ? "Creator" : "Accepted participant"}${pact.roles?.length ? " · "+pact.roles.map(roleName).join(", ") : ""} · ${roleName(role)} session. A role label does not replace protocol authority.`);
  const review = $("review-status").textContent;
  const recordedReviews = !changed && p ? $("tx-reviews").textContent : !changed && /\d+\/\d+ founders reviewed/.test(review) ? review : "";
  const recordedSignatures = !changed && p ? $("missing-signers").textContent : "";
  fact("board-decisions", changed ? "Stale after local edits" : recordedReviews ? "Session review / transaction witness records" : "Not loaded",
    changed ? "Previous reviews and unsigned preparations do not apply to these edits." :
      [recordedReviews, recordedSignatures].filter(Boolean).join(" · ") || "No current reviews or signatures loaded.");
  if (receipt) {
    fact("board-treasury","Verified public receipt",
      `${receipt.initialFunds} lovelace initially funded · ${receipt.reserve} lovelace retained and locked`);
  } else {
    fact("board-treasury", draft ? active ? "Saved terms only; not a chain balance" : "Simulation only; not a chain balance" : "Unavailable",
      draft ? `${draft.treasury} lovelace modeled · ${draft.reserve} lovelace modeled reserve` : "Treasury and reserve not loaded.");
  }
  fact("board-evidence", receipt ? "Verified chain receipt" : p?.accreditationHash ? "Provider observed accreditation" : "Unavailable",
    receipt || p?.accreditationHash ? "Accreditation recorded. It attests to submitted counts; it does not prove external sales." :
      "No accreditation loaded for this pact.");
  const receiptStatus = receipt ? "Closing receipt verified. Provider inclusion is not finality." :
    p?.closingHash ? "Closing observed. Open the public receipt to verify the amounts." :
      p?.status === "pending" ? "Submitted; provider has not confirmed inclusion." :
        p?.status === "provider-failed" ? "Provider unavailable. The last submission outcome is unknown." :
          p?.status === "stale" ? "Transaction inputs are stale." :
            "No verified closing receipt loaded.";
  fact("board-receipt", receipt ? "Verified public receipt" : p ? "Treasury lifecycle" : pact?.progressId ? "Awaiting current provider state" : "Unknown", receiptStatus);
  text("board-next", !session ? "Connect a wallet or inspect a public receipt." : changed ?
    "Compare the edited terms and save the draft if you are its creator." :
    !allowed && role !== "observer" ?
      `${roleName(role)} action unavailable for this wallet in the current terms. Connect the authorized wallet or review the pact's requirements.` :
      roles[role]?.task ?? "Review the pact before taking an action.");
  const rows = [
    ["Pact", pact ? "Saved draft opened from the server"+(changed ? "; editor has unsaved changes." : ".") : "No server-saved pact selected."],
    ["Session review", recordedReviews ? "Review data loaded. Transaction witness counts are shown separately." : "No current review data."],
    ["Treasury lifecycle", p ? "Provider / server status: "+p.status : "No chain action loaded for this pact."],
    ["Public receipt", receiptStatus]
  ];
  if (sent.length && invitationEditorAllowed()) rows.push(["Invitations", `${sent.length} server record(s); see Sent invitations.`]);
  boardActivity(rows);
  $("review-draft").disabled = !session || role !== "founder" || !allowed || changed;
  $("invite-open").disabled = !session || role === "observer";
  $("invite-claim-accept").disabled = busyClaim || claim?.status !== "pending" || session?.role !== (claim?.role ?? claim?.proposedRole);
  $("invite-claim-decline").disabled = busyClaim || claim?.status !== "pending";
  $("invite-claim-remember").disabled = busyClaim || claim?.status !== "pending" || !session || !activeInviteToken;
  $("invite-send").disabled = busySend || !preview || !["mock","graph"].includes(mailMode) || !invitationEditorAllowed() || preview.pactId !== pact?.id;
}

function card(label, value) {
  const p = document.createElement("p");
  p.textContent = label+": "+value;
  return p;
}

function formValues() {
  return {
    email:$("invite-address").value.trim(),
    inviterName:$("invite-inviter-name").value.trim(),
    inviterEmail:$("invite-inviter-email").value.trim(),
    role:$("invite-role").value,
    task:$("invite-task").value.trim(),
    targetKeyHash:$("invite-target-key").value.trim(),
    pactId:selectedPact()?.id ?? null
  };
}

function clearPreview() {
  preview = null;
  $("invite-preview").hidden = true;
  for (const id of ["invite-preview-inviter","invite-preview-recipient","invite-preview-pact","invite-preview-role","invite-preview-task","invite-preview-boundary"])
    text(id,"");
  renderBoard();
}

function clearEditor() {
  $("invite-form").reset();
  $("invite-form").hidden = true;
  $("invite-open").setAttribute("aria-expanded","false");
  $("invite-test-copy").hidden = true;
  testLink = null;
  text("invite-status", "");
  syncTask();
  clearPreview();
}

function syncTask() {
  const role = $("invite-role").value;
  $("invite-task").value = roles[role]?.task ?? "";
  $("invite-target-key").required = role === "treasurer";
  $("invite-target-key").disabled = role === "observer";
  $("invite-target").hidden = role === "observer";
  if (role === "observer") $("invite-target-key").value = "";
}

function renderSent() {
  const root = $("invite-sent-list"), context = walletContext(), pact = selectedPact();
  root.replaceChildren();
  for (const record of sent) {
    const li = document.createElement("li");
    const expires = record.expiresAt;
    const state = record.status === "pending" && Date.now() >= Number(expires) ? "expired" : record.status;
    li.append(card(roleName(record.role ?? record.proposedRole),
      `${record.recipientEmail ?? "Recipient not available"} · ${state} · expires ${date(expires)}`));
    if (record.deliveryStatus) li.append(card("Delivery", ({
      "mock-accepted":"Test sender; no email",
      "provider-accepted":"Accepted by mail provider; inbox arrival not confirmed",
      "unknown":"Delivery outcome unknown; do not assume the email arrived",
      "failed":"Mail provider did not accept the message"
    })[record.deliveryStatus] ?? record.deliveryStatus));
    if (state === "pending" && pact?.id && context.session) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Revoke invitation";
      button.onclick = async () => {
        button.disabled = true;
        try {
          await context.json("/api/invitations/revoke", {pactId:pact.id,id:record.id});
          if (selectedPact()?.id !== pact.id || walletContext().session !== context.session) return;
          text("invite-status", "Invitation revoked. This did not alter any accepted membership.");
          await refreshInvitations();
        } catch(error) {
          if (selectedPact()?.id === pact.id && walletContext().session === context.session)
            text("invite-status", `Could not revoke: ${error.message}`);
        } finally { button.disabled = false; }
      };
      li.append(button);
    }
    root.append(li);
  }
}

async function refreshInvitations() {
  const epoch = ++sentEpoch, context = walletContext(), pact = selectedPact();
  sent = [];
  renderSent();
  if (!context.session || !pact || !invitationEditorAllowed()) {
    text("invite-sent-status", "Open a saved pact with an authorized inviter session to view sent invitations.");
    renderBoard();
    return;
  }
  text("invite-sent-status", "Loading sent invitations…");
  try {
    const {invitations} = await context.json("/api/invitations/list", {pactId:pact.id});
    if (sentEpoch !== epoch || walletContext().session !== context.session || selectedPact()?.id !== pact.id) return;
    sent = invitations ?? [];
    text("invite-sent-status", sent.length ? `${sent.length} recorded invitation(s).` : "No sent invitations recorded.");
    renderSent();
  } catch(error) {
    if (epoch === sentEpoch) text("invite-sent-status", `Sent invitations unavailable: ${error.message}`);
  } finally { if (epoch === sentEpoch) renderBoard(); }
}

$("invite-open").addEventListener("click", () => {
  if (!walletContext().session) return;
  const form = $("invite-form");
  form.hidden = !form.hidden;
  $("invite-open").setAttribute("aria-expanded", String(!form.hidden));
  if (!form.hidden) $("invite-inviter-name").focus();
  else clearPreview();
});
$("invite-role").addEventListener("change", syncTask);
$("invite-form").addEventListener("input", clearPreview);
$("invite-form").addEventListener("submit", event => {
  event.preventDefault();
  if (!walletContext().session) return;
  const body = formValues(), role = roles[body.role];
  if (!role || !body.task || !body.inviterName || !body.email || !body.inviterEmail ||
      (body.targetKeyHash && !/^[a-f0-9]{56}$/.test(body.targetKeyHash))) {
    text("invite-status", "Enter a name, valid contact and recipient addresses, a task and, when needed, a valid wallet payment key hash.");
    return;
  }
  preview = body;
  text("invite-preview-inviter", `Invited by ${body.inviterName} · Reply to ${body.inviterEmail} (provided, not verified)`);
  text("invite-preview-recipient", "To: "+body.email);
  text("invite-preview-pact", "Pact: "+(selectedPact()?.draft.period ?? getWorkingDraft()?.period ?? "Not selected"));
  text("invite-preview-role", "Proposed role: "+role.name);
  text("invite-preview-task", "Requested task: "+body.task);
  text("invite-preview-boundary", role.boundary);
  $("invite-preview").hidden = false;
  text("invite-status", !invitationEditorAllowed() ?
    "Preview ready. No email was sent. Open a saved pact with authorized membership and no unsaved edits to send." :
    !["mock","graph"].includes(mailMode) ? "Preview ready. Sending is unavailable; no email or invitation was created." :
      "Preview ready. Nothing has been sent. Confirm below to create the invitation.");
  renderBoard();
  $("invite-preview-title").focus();
});
$("invite-send").onclick = async () => {
  const body = preview, context = walletContext();
  if (!body || !context.session || busySend || !["mock","graph"].includes(mailMode) || !invitationEditorAllowed()) return;
  busySend = true;
  renderBoard();
  text("invite-status", "Creating the invitation…");
  try {
    const result = await context.json("/api/invitations/create", body);
    if (walletContext().session !== context.session || selectedPact()?.id !== body.pactId) return;
    clearEditor();
    if (result.testInvitationUrl) {
      const url = new URL(result.testInvitationUrl, location.origin);
      const isLoopback = name => name==="127.0.0.1" || name==="localhost";
      if (url.protocol==="http:" && isLoopback(url.hostname) && isLoopback(location.hostname) &&
          url.port===location.port && url.pathname==="/" && !url.search && /^#invite=[a-f0-9]{64}$/.test(url.hash)) {
        testLink = new URL(url.hash,location.origin+"/").href;
        $("invite-test-copy").hidden = false;
      }
      text("invite-status", "Local test invitation created. The mock sender did not send email.");
    } else {
      text("invite-status", "Invitation submitted to the mail provider. Inbox delivery is not confirmed.");
    }
    await refreshInvitations();
    $("invite-status").focus();
  } catch(error) {
    if (walletContext().session === context.session && selectedPact()?.id === body.pactId)
      text("invite-status", `Invitation not completed: ${error.message}`);
  } finally { busySend = false; renderBoard(); }
};
$("invite-test-copy").onclick = async () => {
  if (!testLink) return;
  try {
    await navigator.clipboard.writeText(testLink);
    text("invite-status", "Local test link copied. Use it only with a disposable wallet in a different browser session.");
  } catch { text("invite-status", "Could not copy the test link. Allow clipboard access and try again."); }
};

function parseLink() {
  const url = new URL(location.href);
  const token = new URLSearchParams(url.hash.slice(1)).get("invite");
  if (token === null) return false;
  url.hash = "";
  history.replaceState(history.state, "", url);
  activeInviteToken = /^[a-f0-9]{64}$/.test(token) ? token : null;
  claimHandle = null;
  claim = null;
  $("invite-claim").hidden = false;
  $("invite-claim-email").value = "";
  $("invite-claim-details").replaceChildren();
  if (!activeInviteToken) {
    text("invite-claim-status","This invitation link is invalid.");
    renderBoard();
  }
  return true;
}

function displayClaim(record) {
  claim = record;
  const details = $("invite-claim-details");
  details.replaceChildren();
  $("invite-claim-actions").hidden = record?.status !== "pending";
  if (!record || record.status !== "pending") { renderBoard(); return; }
  const proposed = record.role ?? record.proposedRole;
  const role = roles[proposed];
  details.append(
    card("Pact", record.pactPeriod ?? record.period ?? "Pact controlled by the server"),
    card("Invited by", `${record.inviterName} · ${record.inviterEmail} (provided, not verified)`),
    card("Proposed role", roleName(proposed)),
    card("Requested task", record.task),
    card("Permission boundary", record.permissionBoundary ?? role?.boundary ?? "The server checks pact authorization separately."),
    card("Expiry", date(record.expiresAt))
  );
  if (record.status === "pending" && !walletContext().session && role) $("role").value = proposed;
  renderBoard();
}

async function invitationPost(path, body, context = null) {
  if (context?.session) return context.json("/api/invitations/"+path, body);
  const response = await fetch("/api/invitations/"+path, {
    method:"POST", headers:{"Content-Type":"application/json"}, cache:"no-store", body:JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Invitation unavailable.");
  return data;
}

async function reviewLink() {
  if (!activeInviteToken) return;
  const epoch = ++claimEpoch;
  text("invite-claim-status","Checking your invitation…");
  try {
    const {invitation} = await invitationPost("claim", {invitationToken:activeInviteToken});
    if (epoch !== claimEpoch) return;
    displayClaim(invitation);
    text("invite-claim-status", invitation.status === "pending" ?
      `Invitation pending. Select ${roleName(invitation.role ?? invitation.proposedRole)}, connect your own wallet and enter the destination email. Decline does not require a wallet.` :
      `This invitation is ${invitation.status}. No new access was granted.`);
  } catch(error) {
    if (epoch !== claimEpoch) return;
    displayClaim(null);
    text("invite-claim-status", error.message);
  }
  $("invite-claim-title").focus();
}

async function refreshInbox() {
  const epoch = ++inboxEpoch, context = walletContext(), list = $("invite-inbox-list");
  list.replaceChildren();
  if (!context.session) { text("invite-inbox-status","Connect a wallet to view links explicitly remembered with it."); return; }
  text("invite-inbox-status","Loading remembered invitations…");
  try {
    const {invitations} = await context.json("/api/invitations/inbox", {});
    if (epoch !== inboxEpoch || walletContext().session !== context.session) return;
    const records = invitations ?? [];
    text("invite-inbox-status", records.length ? `${records.length} remembered invitation(s).` :
      "No remembered invitations. Open a link from your mailbox to review it.");
    for (const record of records) {
      const li = document.createElement("li");
      li.append(card(roleName(record.role ?? record.proposedRole),
        `${record.pactPeriod ?? "Shared pact"} · ${record.status} · expires ${date(record.expiresAt)}`));
      if (record.status === "pending" && (record.claimId || record.id)) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Review remembered invitation";
        button.onclick = () => {
          if (walletContext().session !== context.session) return;
          ++claimEpoch;
          claimHandle = record.claimId ?? record.id;
          activeInviteToken = null;
          $("invite-claim").hidden = false;
          $("invite-claim-email").value = "";
          displayClaim(record);
          text("invite-claim-status", "Remembered link. Use the matching wallet session and the destination email to accept.");
          $("invite-claim-title").focus();
        };
        li.append(button);
      }
      list.append(li);
    }
  } catch (error) {
    if (epoch === inboxEpoch) text("invite-inbox-status", `Remembered invitations unavailable: ${error.message}`);
  }
}

$("invite-claim-remember").onclick = async () => {
  const context = walletContext(), invitationToken = activeInviteToken, epoch = claimEpoch;
  if (!context.session || !invitationToken || busyClaim) return;
  busyClaim = true;
  renderBoard();
  try {
    await invitationPost("claim",{invitationToken,remember:true},context);
    if (walletContext().session !== context.session || epoch !== claimEpoch) return;
    text("invite-claim-status","This link was remembered with the connected wallet. No membership was granted.");
    await refreshInbox();
  } catch(error) {
    if (walletContext().session === context.session && epoch === claimEpoch) text("invite-claim-status",error.message);
  } finally { busyClaim = false; renderBoard(); }
};

async function decide(accept) {
  const context = walletContext(), token = activeInviteToken, remembered = claimHandle, epoch = claimEpoch, invite = claim;
  if (!invite || invite.status !== "pending" || (!token && !remembered) || busyClaim) return;
  const proposed = invite.role ?? invite.proposedRole;
  const recipientEmail = $("invite-claim-email").value.trim();
  if (accept && (!context.session || context.session.role !== proposed)) {
    text("invite-claim-status", `Connect your own wallet with the ${roleName(proposed)} role to accept.`);
    return;
  }
  if (accept && (!recipientEmail || !$("invite-claim-email").checkValidity())) {
    text("invite-claim-status","Enter the email address that received the invitation.");
    $("invite-claim-email").focus();
    return;
  }
  const body = token ? {invitationToken:token} : {claimId:remembered};
  if (accept) Object.assign(body, {pactId:invite.pactId,role:proposed,recipientEmail});
  busyClaim = true;
  renderBoard();
  try {
    const result = await invitationPost(accept ? "accept" : "decline", body, accept || remembered ? context : null);
    if (epoch !== claimEpoch || (accept && walletContext().session !== context.session)) return;
    activeInviteToken = null;
    claimHandle = null;
    $("invite-claim-email").value = "";
    displayClaim(null);
    text("invite-claim-status", accept ? "Invitation accepted. Membership was recorded for this wallet; transaction permissions are checked separately." :
      "Invitation declined. No membership or action authority was granted.");
    if (accept && result.pact?.id) await openSavedPact(result.pact.id);
    await refreshInbox();
  } catch(error) {
    if (epoch === claimEpoch && (!accept || walletContext().session === context.session)) text("invite-claim-status",error.message);
  } finally { busyClaim = false; renderBoard(); }
}
$("invite-claim-accept").onclick = () => void decide(true);
$("invite-claim-decline").onclick = () => void decide(false);

window.addEventListener("daopact-wallet", () => {
  clearEditor();
  if (!walletContext().session) {
    $("invite-claim-email").value = "";
    if (claimHandle) {
      ++claimEpoch;
      claimHandle = null;
      $("invite-claim").hidden = true;
      displayClaim(null);
    }
  }
  void refreshInbox();
  void refreshInvitations();
});
window.addEventListener("daopact-pact-switch", () => {
  clearEditor();
  sent = [];
  progress = null;
  renderSent();
});
window.addEventListener("daopact-pact-opened", () => void refreshInvitations());
window.addEventListener("daopact-pact-state", renderBoard);
window.addEventListener("daopact-progress", event => { progress = event.detail; renderBoard(); });
window.addEventListener("daopact-receipt", event => { publicReceipt = event.detail; renderBoard(); });
window.addEventListener("hashchange", () => { if (parseLink()) void reviewLink(); });
$("draft").addEventListener("input", () => { clearPreview(); renderBoard(); });
for (const id of ["review-status","missing-signers"]) new MutationObserver(renderBoard).observe($(id),{childList:true,characterData:true,subtree:true});
syncTask();
renderBoard();
void invitationPost("config",{}).then(({mode})=>{
  mailMode=mode ?? "disabled";
  text("invite-config-status", ({
    mock:"Local mock sender enabled. No email will leave this instance.",
    graph:"Server mail delivery enabled. Provider acceptance will not prove inbox arrival.",
    disabled:"Mail delivery is disabled. You can still preview an invitation."
  })[mailMode] ?? "Mail delivery is unavailable.");
  renderBoard();
}).catch(()=>{
  mailMode="disabled";
  text("invite-config-status","Mail delivery is unavailable. You can still preview an invitation.");
  renderBoard();
});
void refreshInvitations();
void refreshInbox();
if (parseLink()) void reviewLink();
