import { createHash, randomBytes, randomUUID } from "node:crypto";
import { permittedRole } from "./identity-repository.mjs";
import { INVITATION_MAIL_SENDER } from "./invitation-mail.mjs";

const hour=3600000;
const roles={
  founder:["Founder","A session review is not a transaction signature. Only an authorized founder key can sign."],
  treasurer:["Treasurer","Only the authorized fee payer can prepare or submit permitted treasury actions."],
  accreditor:["Accreditor","Attests to submitted sales counts; does not independently verify sales or count for founder approval."],
  observer:["Accountant / observer","Read-only pact and receipt access. No signing or spending authority."]
};
const clean=(value,max)=>typeof value==="string"&&value.trim().length>0&&value.trim().length<=max?value.trim():null;
const email=value=>typeof value==="string"&&/^[^\s@<>(),;]+@[^\s@<>(),;]+\.[^\s@<>(),;]+$/.test(value);
const hexKey=value=>typeof value==="string"&&/^[a-f0-9]{56}$/.test(value);
function hashToken(token) {
  if(typeof token!=="string"||! /^[a-f0-9]{64}$/.test(token))throw new Error("Invitation is invalid or unavailable.");
  return createHash("sha256").update(token).digest("hex");
}
function deliveryReady(invite) {
  return ["provider-accepted","mock-accepted","unknown"].includes(invite.deliveryStatus);
}
function linkFor(mode,host,url,token) {
  let base;
  if(mode==="mock")base=new URL("http://"+host);
  else if(mode==="graph"){
    try {base=new URL(url);}
    catch {throw new Error("Invitation delivery requires a configured HTTPS base URL.");}
    if(base.protocol!=="https:"||base.username||base.password||base.search||base.hash)
      throw new Error("Invitation delivery requires a configured HTTPS base URL.");
  } else throw new Error("Invitation delivery is not configured. No invitation was created.");
  base.hash="invite="+token;
  return base.toString();
}
function roleAllowed(pact,role,targetKeyHash) {
  if(role==="observer")return true;
  if(role==="treasurer")return hexKey(targetKeyHash) &&
    permittedRole(pact.draft,role,targetKeyHash,pact.treasurerKeyHash??targetKeyHash);
  if(targetKeyHash)return permittedRole(pact.draft,role,targetKeyHash);
  if(role==="founder")return Boolean(pact.draft.founders?.length);
  return role==="accreditor"&&hexKey(pact.draft.accreditor);
}
export function createInvitationService({getIdentity,identityStore,invitationStore,mailer,host,baseUrl}) {
  const view=(invite,repo)=> {
    const {inviterKeyHash,acceptedKeyHash,targetKeyHash,...safe}=invite;
    const pactPeriod=repo.db.prepare("SELECT json_extract(draft,'$.period') AS period FROM pacts WHERE id=?").get(safe.pactId)?.period??null;
    if(!pactPeriod)throw new Error("Invitation pact is unavailable.");
    return {...safe,pactPeriod,proposedRole:safe.role,sender:INVITATION_MAIL_SENDER,roleLabel:roles[safe.role]?.[0],permissionBoundary:roles[safe.role]?.[1]};
  };
  const getPact=(store,pactId,identityId)=>{
    const pact=store.getPact(pactId,identityId);
    if(!pact)throw new Error("Pact not found or unavailable.");
    return pact;
  };
  return async function invitationAction(action,body,sessionToken) {
    if(action==="config")return {mode:mailer.mode};
    const requiresWallet=!["claim","decline"].includes(action)||Boolean(sessionToken)||body.claimId!==undefined;
    const identity=requiresWallet?getIdentity(sessionToken):null;
    const repo=invitationStore(), now=Date.now();
    repo.refreshStates(now);
    if(action==="inbox")return {invitations:repo.listClaimed(identity.id).map(invite=>view(invite,repo))};
    if(["claim","decline","accept"].includes(action)){
      const hash=body.claimId!==undefined && !body.invitationToken
        ? repo.hashForClaim(body.claimId,identity?.id)
        : hashToken(body.invitationToken);
      const invite=hash?repo.getByTokenHash(hash):null;
      if(!invite)throw new Error("Invitation is invalid or unavailable.");
      if(body.pactId!==undefined&&body.pactId!==invite.pactId||
         body.role!==undefined&&body.role!==invite.role||
         body.recipientEmail!==undefined&&(!email(body.recipientEmail)||body.recipientEmail.trim().toLowerCase()!==invite.recipientEmail.toLowerCase()))
        throw new Error("The invitation does not match this pact, role, or recipient.");
      if(invite.status!=="pending")throw new Error("Invitation is "+invite.status+".");
      if(!deliveryReady(invite))throw new Error("Invitation delivery is not available.");
      if(action==="claim"){
        if(identity)repo.recordClaim(invite.id,identity.id);
        return {invitation:view(invite,repo)};
      }
      if(action==="decline")return {invitation:view(repo.transition(invite.id,"declined",now),repo)};
      const pact=identityStore().acceptInvitation(hash,identity.id,now,{
        requireDelivery:true,pactId:body.pactId,role:body.role,sessionRole:identity.session.role,recipientEmail:body.recipientEmail
      });
      return {pact};
    }
    const pact=getPact(identityStore(),body.pactId,identity.id);
    if(action==="list")return {invitations:repo.listByPact(pact.id).filter(invite=>invite.inviterKeyHash===identity.keyHash).map(invite=>view(invite,repo))};
    if(action==="revoke"){
      const invite=repo.getById(body.id);
      if(!invite||invite.pactId!==pact.id||invite.inviterKeyHash!==identity.keyHash)
        throw new Error("Invitation not found in this pact.");
      return {invitation:view(repo.transition(invite.id,"revoked",now),repo)};
    }
    if(action!=="create")throw new Error("Invitation action not found.");
    const recipientEmail=clean(body.email,254)?.toLowerCase(),inviterEmail=clean(body.inviterEmail,254);
    const inviterName=clean(body.inviterName,100), task=clean(body.task,500),role=body.role;
    const targetKeyHash=body.targetKeyHash||undefined;
    if(!email(recipientEmail)||!email(inviterEmail)||!inviterName||!task||!Object.hasOwn(roles,role)||
       (targetKeyHash!==undefined&&!hexKey(targetKeyHash)))
      throw new Error("Enter valid invitation details.");
    if((role==="treasurer"&&!pact.isOwner)||!roleAllowed(pact,role,targetKeyHash))
      throw new Error("The proposed role is not authorized by this pact.");
    if(repo.db.prepare("SELECT 1 FROM pact_memberships AS m JOIN identities AS i ON i.id=m.identity_id WHERE m.pact_id=? AND m.role=? AND i.key_hash=?").get(pact.id,role,targetKeyHash??""))
      throw new Error("The wallet already holds the proposed role.");
    const token=randomBytes(32).toString("hex"),url=linkFor(mailer.mode,host,baseUrl,token);
    const invite=repo.createForDelivery({id:randomUUID(),tokenHash:hashToken(token),pactId:pact.id,recipientEmail,role,task,inviterName,
      inviterEmail,inviterKeyHash:identity.keyHash,targetKeyHash,createdAt:now,expiresAt:now+24*hour});
    const [roleLabel,boundary]=roles[role];
    try {
      await mailer.sendInvitation({
        to:recipientEmail,replyTo:inviterEmail,subject:"DAOPact invitation: "+roleLabel,
        text:[
          "You were invited to the DAOPact period "+pact.draft.period+".",
          "From: "+INVITATION_MAIL_SENDER,
          "Invited by (supplied, unverified): "+inviterName+" <"+inviterEmail+">",
          "Recipient: "+recipientEmail,"Proposed role: "+roleLabel,"Task: "+task,
          "Permission boundary: "+boundary,
          "The link does not grant membership, signing, or spending. Acceptance requires your own wallet session and server authorization.",
          "Expires at "+new Date(invite.expiresAt).toISOString()+".",
          "Open to review, accept, or decline: "+url
        ].join("\n")
      });
    } catch(error) {
      const unknown=error.code==="mail_submission_unknown";
      repo.recordDelivery(invite.id,unknown?"unknown":"failed",Date.now());
      throw new Error(unknown?"Delivery is unknown. Check the invitation status before considering a resend.":"Invitation delivery failed. Check the invitation status.");
    }
    const sent=repo.recordDelivery(invite.id,mailer.mode==="mock"?"mock-accepted":"provider-accepted",Date.now());
    return {invitation:view(sent,repo),...(mailer.mode==="mock"?{testInvitationUrl:url}:{})};
  };
}
