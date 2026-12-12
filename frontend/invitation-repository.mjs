import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const transitions={pending:new Set(["accepted","declined","revoked","expired"]),accepted:new Set(),declined:new Set(),revoked:new Set(),expired:new Set()};
export class InvitationRepository {
  constructor(path=process.env.DAOPACT_INVITATIONS_DB??"./.state/invitations.sqlite") {
    this.path=resolve(path);mkdirSync(dirname(this.path),{recursive:true,mode:0o700});
    this.db=new DatabaseSync(this.path);chmodSync(this.path,0o600);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
    this.db.exec(`CREATE TABLE IF NOT EXISTS invitations (
      id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, pact_id TEXT NOT NULL,
      recipient_email TEXT NOT NULL, proposed_role TEXT NOT NULL, task TEXT NOT NULL,
      inviter_key_hash TEXT NOT NULL, inviter_name TEXT NOT NULL, inviter_email TEXT NOT NULL,
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      accepted_key_hash TEXT, updated_at INTEGER NOT NULL
    ); CREATE INDEX IF NOT EXISTS invitations_pact_status ON invitations(pact_id,status); CREATE INDEX IF NOT EXISTS invitations_expiry ON invitations(expires_at,status);
    CREATE UNIQUE INDEX IF NOT EXISTS invitations_accepted_role ON invitations(pact_id,proposed_role,accepted_key_hash) WHERE status='accepted';`);
    const columns=new Set(this.db.prepare("PRAGMA table_info(invitations)").all().map(row=>row.name));
    if(!columns.has("delivery_status"))this.db.exec("ALTER TABLE invitations ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'unobserved'");
    if(!columns.has("target_key_hash"))this.db.exec("ALTER TABLE invitations ADD COLUMN target_key_hash TEXT");
    this.db.exec("CREATE TABLE IF NOT EXISTS invitation_claims (invitation_id TEXT NOT NULL REFERENCES invitations(id), identity_id TEXT NOT NULL, PRIMARY KEY(invitation_id,identity_id))");
  }
  create(invite){
    if(!/^[a-f0-9]{64}$/.test(invite.tokenHash??""))throw new Error("A SHA-256 token hash is required.");
    const q=this.db.prepare(`INSERT INTO invitations(id,token_hash,pact_id,recipient_email,proposed_role,task,inviter_key_hash,inviter_name,inviter_email,created_at,expires_at,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending',?)`);
    q.run(invite.id,invite.tokenHash,invite.pactId,invite.recipientEmail,invite.role,invite.task,invite.inviterKeyHash,invite.inviterName,invite.inviterEmail,invite.createdAt,invite.expiresAt,invite.createdAt);
    return this.getById(invite.id);
  }
  createForDelivery(invite){
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const since=invite.createdAt-3600000;
      const actor=this.db.prepare("SELECT COUNT(*) AS n FROM invitations WHERE inviter_key_hash=? AND created_at>=?").get(invite.inviterKeyHash,since).n;
      const recipient=this.db.prepare("SELECT COUNT(*) AS n FROM invitations WHERE recipient_email=? COLLATE NOCASE AND created_at>=?").get(invite.recipientEmail,since).n;
      if(actor>=10||recipient>=3)throw new Error("Invitation rate limit reached. Try later.");
      const duplicate=this.db.prepare("SELECT 1 FROM invitations WHERE pact_id=? AND recipient_email=? COLLATE NOCASE AND proposed_role=? AND (status='accepted' OR (status='pending' AND expires_at>? AND delivery_status!='failed'))").get(invite.pactId,invite.recipientEmail,invite.role,invite.createdAt);
      if(duplicate)throw new Error("A matching invitation is already active or accepted.");
      this.create(invite);
      this.db.prepare("UPDATE invitations SET delivery_status='sending',target_key_hash=? WHERE id=?").run(invite.targetKeyHash??null,invite.id);
      this.db.exec("COMMIT");
      return this.getById(invite.id);
    }catch(error){this.db.exec("ROLLBACK");throw error;}
  }
  recordDelivery(id,status,now){
    if(!["provider-accepted","mock-accepted","unknown","failed"].includes(status))throw new Error("Invalid delivery status.");
    this.db.prepare("UPDATE invitations SET delivery_status=?,updated_at=? WHERE id=? AND delivery_status='sending'").run(status,now,id);
    return this.getById(id);
  }
  refreshStates(now){
    this.db.prepare("UPDATE invitations SET status='expired',updated_at=? WHERE status='pending' AND expires_at<=?").run(now,now);
    this.db.prepare("UPDATE invitations SET delivery_status='unknown',updated_at=? WHERE delivery_status='sending' AND updated_at<=?").run(now,now-60000);
  }
  recordClaim(id,identityId){
    this.db.prepare("INSERT OR IGNORE INTO invitation_claims(invitation_id,identity_id) VALUES(?,?)").run(id,identityId);
  }
  hashForClaim(id,identityId){
    return this.db.prepare("SELECT token_hash AS hash FROM invitations JOIN invitation_claims ON invitation_id=invitations.id WHERE invitations.id=? AND identity_id=?").get(id,identityId)?.hash??null;
  }
  listClaimed(identityId){
    return this.db.prepare("SELECT invitation_id AS id FROM invitation_claims WHERE identity_id=? ORDER BY rowid DESC LIMIT 100").all(identityId).map(row=>this.getById(row.id));
  }
  getById(id){return this.db.prepare("SELECT id,pact_id AS pactId,recipient_email AS recipientEmail,proposed_role AS role,task,inviter_key_hash AS inviterKeyHash,inviter_name AS inviterName,inviter_email AS inviterEmail,created_at AS createdAt,expires_at AS expiresAt,status,accepted_key_hash AS acceptedKeyHash,updated_at AS updatedAt,delivery_status AS deliveryStatus,target_key_hash AS targetKeyHash FROM invitations WHERE id=?").get(id)??null;}
  getByTokenHash(hash){const row=this.db.prepare("SELECT id FROM invitations WHERE token_hash=?").get(hash);return row?this.getById(row.id):null;}
  listByPact(pactId){return this.db.prepare("SELECT id FROM invitations WHERE pact_id=? ORDER BY created_at DESC LIMIT 100").all(pactId).map(row=>this.getById(row.id));}
  transition(id,status,now,acceptedKeyHash=null){
    if(!transitions[status])throw new Error("Invalid invitation state.");
    if(status==="accepted"&&!acceptedKeyHash)throw new Error("An accepted wallet identity is required.");
    this.db.exec("BEGIN IMMEDIATE");
    let expired=false;
    try {
      const row=this.db.prepare("SELECT status,expires_at AS expiresAt FROM invitations WHERE id=?").get(id);
      if(!row)throw new Error("Invitation not found.");
      if(row.status!=="pending")throw new Error(`Invitation is ${row.status}.`);
      expired=row.expiresAt<=now;
      if(!expired&&!transitions.pending.has(status))throw new Error("Invalid invitation transition.");
      this.db.prepare("UPDATE invitations SET status=?,accepted_key_hash=?,updated_at=? WHERE id=? AND status='pending'").run(expired?"expired":status,expired?null:acceptedKeyHash,now,id);
      this.db.exec("COMMIT");
    }catch(error){this.db.exec("ROLLBACK");throw error;}
    if(expired)throw new Error("Invitation is expired.");
    return this.getById(id);
  }
  close(){this.db.close();}
}
