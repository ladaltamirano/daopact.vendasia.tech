import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export function permittedRole(draft,role,keyHash,treasurerKeyHash) {
  if(role==="founder")return draft.founders?.some(founder=>founder.keyHash===keyHash)===true;
  if(role==="accreditor")return draft.accreditor===keyHash;
  if(role==="treasurer")return keyHash===treasurerKeyHash && draft.accreditor!==keyHash && !draft.founders?.some(founder=>founder.keyHash===keyHash);
  return role==="observer";
}

export class IdentityRepository {
  constructor(path=process.env.DAOPACT_IDENTITY_DB??"./.state/identities.sqlite") {
    this.path=resolve(path);
    mkdirSync(dirname(this.path),{recursive:true,mode:0o700});
    this.db=new DatabaseSync(this.path);
    chmodSync(this.path,0o600);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS identities (id TEXT PRIMARY KEY, network TEXT NOT NULL, key_hash TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(network,key_hash));");
    this.db.exec("PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS pacts (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES identities(id), draft TEXT NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS pact_memberships (pact_id TEXT NOT NULL REFERENCES pacts(id), identity_id TEXT NOT NULL REFERENCES identities(id), role TEXT NOT NULL, PRIMARY KEY(pact_id,identity_id,role)); CREATE INDEX IF NOT EXISTS memberships_identity ON pact_memberships(identity_id);");
    this.ensureProgressColumns();
  }
  ensureProgressColumns() {
    const columns=new Set(this.db.prepare("PRAGMA table_info(pacts)").all().map(row=>row.name));
    if(!columns.has("progress_id"))this.db.exec("ALTER TABLE pacts ADD COLUMN progress_id TEXT");
    if(!columns.has("treasurer_key_hash"))this.db.exec("ALTER TABLE pacts ADD COLUMN treasurer_key_hash TEXT");
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS pacts_progress ON pacts(progress_id) WHERE progress_id IS NOT NULL");
  }
  resolveVerifiedIdentity(network,keyHash) {
    if(typeof network!=="string"||!network||! /^[a-f0-9]{56}$/.test(keyHash))throw new Error("Invalid verified wallet identity.");
    this.db.prepare("INSERT INTO identities(id,network,key_hash,created_at) VALUES(?,?,?,?) ON CONFLICT(network,key_hash) DO NOTHING").run(randomUUID(),network,keyHash,Date.now());
    return this.db.prepare("SELECT id,network,key_hash AS keyHash FROM identities WHERE network=? AND key_hash=?").get(network,keyHash);
  }
  createDraft(ownerId,draft) {
    this.ensureProgressColumns();
    const id=randomUUID();
    this.db.prepare("INSERT INTO pacts(id,owner_id,draft,updated_at) VALUES(?,?,?,?)").run(id,ownerId,JSON.stringify(draft),Date.now());
    return this.getPact(id,ownerId);
  }
  updateDraft(id,ownerId,draft) {
    const result=this.db.prepare("UPDATE pacts SET draft=?,updated_at=? WHERE id=? AND owner_id=? AND progress_id IS NULL").run(JSON.stringify(draft),Date.now(),id,ownerId);
    if(result.changes!==1)throw new Error("Pact not found or unavailable.");
    return this.getPact(id,ownerId);
  }
  getPact(id,identityId) {
    this.ensureProgressColumns();
    const row=this.db.prepare("SELECT id,owner_id AS ownerId,draft,updated_at AS updatedAt,progress_id AS progressId,treasurer_key_hash AS treasurerKeyHash FROM pacts WHERE id=? AND (owner_id=? OR EXISTS(SELECT 1 FROM pact_memberships WHERE pact_id=pacts.id AND identity_id=?))").get(id,identityId,identityId);
    if(!row)return null;
    const roles=this.db.prepare("SELECT role FROM pact_memberships WHERE pact_id=? AND identity_id=? ORDER BY role").all(id,identityId).map(item=>item.role);
    return {...row,draft:JSON.parse(row.draft),isOwner:row.ownerId===identityId,roles};
  }
  listPacts(identityId) {
    return this.db.prepare("SELECT id FROM pacts WHERE owner_id=? OR EXISTS(SELECT 1 FROM pact_memberships WHERE pact_id=pacts.id AND identity_id=?) ORDER BY updated_at DESC").all(identityId,identityId).map(row=>this.getPact(row.id,identityId));
  }
  pactIdForProgress(id) {
    this.ensureProgressColumns();
    return this.db.prepare("SELECT id FROM pacts WHERE progress_id=?").get(id)?.id??null;
  }
  reserveProgress(pact,identity,keyHash) {
    const permitted=pact.isOwner||pact.roles.includes("treasurer");
    if(!permitted||!permittedRole(pact.draft,"treasurer",keyHash,pact.treasurerKeyHash??keyHash))
      throw new Error("Only the authorized distinct fee payer can prepare this pact.");
    const progressId=randomBytes(24).toString("hex");
    const result=this.db.prepare("UPDATE pacts SET progress_id=?,treasurer_key_hash=? WHERE id=? AND progress_id IS NULL AND (treasurer_key_hash IS NULL OR treasurer_key_hash=?)").run(progressId,keyHash,pact.id,keyHash);
    if(result.changes!==1)throw new Error("Pact progress changed. Reopen the pact.");
    return this.getPact(pact.id,identity);
  }
  releaseProgress(pactId,progressId,priorTreasurer) {
    this.db.prepare("UPDATE pacts SET progress_id=NULL,treasurer_key_hash=? WHERE id=? AND progress_id=?").run(priorTreasurer??null,pactId,progressId);
  }
  acceptInvitation(tokenHash,identityId,now=Date.now(),options={}) {
    this.ensureProgressColumns();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const invite=this.db.prepare("SELECT * FROM invitations WHERE token_hash=?").get(tokenHash);
      const identity=this.db.prepare("SELECT key_hash FROM identities WHERE id=?").get(identityId);
      if(!invite||!identity||invite.status!=="pending"||invite.expires_at<=now)throw new Error("Invitation is invalid, expired or unavailable.");
      if(options.requireDelivery&&!["provider-accepted","mock-accepted","unknown"].includes(invite.delivery_status))
        throw new Error("Invitation delivery is not available.");
      if((options.pactId!==undefined&&options.pactId!==invite.pact_id)||
         (options.role!==undefined&&options.role!==invite.proposed_role)||
         (options.sessionRole!==undefined&&options.sessionRole!==invite.proposed_role)||
         (options.recipientEmail!==undefined&&String(options.recipientEmail).trim().toLowerCase()!==invite.recipient_email.toLowerCase()))
        throw new Error("The invitation does not match this pact, role, or recipient.");
      if(invite.target_key_hash&&invite.target_key_hash!==identity.key_hash)
        throw new Error("The connected wallet is not the intended wallet for this invitation.");
      const pact=this.db.prepare("SELECT draft,treasurer_key_hash AS treasurerKeyHash FROM pacts WHERE id=?").get(invite.pact_id);
      if(!pact)throw new Error("Pact is unavailable.");
      const draft=JSON.parse(pact.draft);
      const authorized=permittedRole(draft,invite.proposed_role,identity.key_hash,pact.treasurerKeyHash??invite.target_key_hash);
      if(invite.proposed_role==="treasurer"&&!invite.target_key_hash)throw new Error("Treasurer authorization is missing.");
      if(invite.proposed_role==="treasurer"&&!pact.treasurerKeyHash)
        this.db.prepare("UPDATE pacts SET treasurer_key_hash=? WHERE id=? AND treasurer_key_hash IS NULL").run(identity.key_hash,invite.pact_id);
      if(this.db.prepare("SELECT 1 FROM pact_memberships WHERE pact_id=? AND identity_id=? AND role=?").get(invite.pact_id,identityId,invite.proposed_role))
        throw new Error("This wallet already holds the proposed role.");
      if(!authorized)throw new Error("The proposed role is not authorized by this pact.");
      this.db.prepare("INSERT INTO pact_memberships(pact_id,identity_id,role) VALUES(?,?,?)").run(invite.pact_id,identityId,invite.proposed_role);
      const result=this.db.prepare("UPDATE invitations SET status='accepted',accepted_key_hash=?,updated_at=? WHERE id=? AND status='pending'").run(identity.key_hash,now,invite.id);
      if(result.changes!==1)throw new Error("Invitation is no longer available.");
      this.db.exec("COMMIT");return this.getPact(invite.pact_id,identityId);
    } catch(error){this.db.exec("ROLLBACK");throw error;}
  }
  close(){this.db.close();}
}
