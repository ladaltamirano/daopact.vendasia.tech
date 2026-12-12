import {
  constants,
  createHash,
  createPrivateKey,
  randomUUID,
  sign,
  X509Certificate,
} from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";

export const INVITATION_MAIL_SENDER = "dao.pact.invitation@vendasia.tech";

const GRAPH_SEND_URL = "https://graph.microsoft.com/v1.0/users/" +
  encodeURIComponent(INVITATION_MAIL_SENDER) + "/sendMail";
const ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
const GRAPH_SCOPE = "https://graph.microsoft.com/.default";
const TIMEOUT_MS = 10_000;
const GUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const ERRORS = {
  mail_disabled: [503, "Invitation delivery is not enabled. No email was sent."],
  mail_configuration_invalid: [503, "The server invitation mail configuration is incomplete or invalid."],
  mail_input_invalid: [400, "Enter one valid recipient, reply-to address, subject and invitation message."],
  mail_authentication_failed: [503, "The server could not authenticate its invitation sender. No email was sent."],
  mail_provider_rejected: [502, "The invitation mail provider rejected the submission."],
  mail_submission_unknown: [502, "The invitation mail submission outcome is unknown. Do not retry automatically."],
};

export class InvitationMailError extends Error {
  constructor(code) {
    const [status, message] = ERRORS[code];
    super(message);
    this.name = "InvitationMailError";
    this.code = code;
    this.status = status;
    this.statusCode = status;
  }
}

const fail = code => new InvitationMailError(code);
const encode = data => Buffer.from(JSON.stringify(data)).toString("base64url");

function email(value) {
  if (typeof value !== "string") throw fail("mail_input_invalid");
  const address = value.trim();
  const parts = address.split("@");
  if (
    address.length > 254 || parts.length !== 2 || parts[0].length > 64 ||
    !/^[A-Za-z0-9.!#$%&'*+/=?^_{|}~\x60-]+$/.test(parts[0]) ||
    /^\.|\.$|\.\./.test(parts[0]) ||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(parts[1])
  ) throw fail("mail_input_invalid");
  return address;
}

function envelope({ to, subject, text, replyTo } = {}) {
  if (
    typeof subject !== "string" || !subject.trim() || subject.length > 200 ||
    /[\u0000-\u001f\u007f]/.test(subject) ||
    typeof text !== "string" || !text.trim() || text.length > 20_000 || text.includes("\0")
  ) throw fail("mail_input_invalid");
  return { from: INVITATION_MAIL_SENDER, to: email(to), subject, text, replyTo: email(replyTo) };
}

function graphConfig(env) {
  const tenantId = env.DAOPACT_MAIL_TENANT_ID;
  const clientId = env.DAOPACT_MAIL_CLIENT_ID;
  const certFile = env.DAOPACT_MAIL_CERT_FILE;
  const keyFile = env.DAOPACT_MAIL_KEY_FILE;
  if (!GUID.test(tenantId ?? "") || !GUID.test(clientId ?? "")) return null;
  if (!isAbsolute(certFile ?? "") || !isAbsolute(keyFile ?? "")) return null;
  const tokenUrl = "https://login.microsoftonline.com/" + tenantId + "/oauth2/v2.0/token";
  return { clientId, certFile, keyFile, tokenUrl };
}

async function clientAssertion(config, timestamp) {
  let keyBytes;
  try {
    const cert = new X509Certificate(await readFile(config.certFile));
    keyBytes = await readFile(config.keyFile);
    const key = createPrivateKey(keyBytes);
    if (key.asymmetricKeyType !== "rsa" || !cert.checkPrivateKey(key) ||
      !Number.isFinite(Date.parse(cert.validFrom)) || !Number.isFinite(Date.parse(cert.validTo)) ||
      timestamp < Date.parse(cert.validFrom) || timestamp >= Date.parse(cert.validTo)) {
      throw fail("mail_configuration_invalid");
    }
    const seconds = Math.floor(timestamp / 1000);
    const header = encode({
      alg: "PS256",
      typ: "JWT",
      "x5t#S256": createHash("sha256").update(cert.raw).digest("base64url"),
    });
    const payload = encode({
      aud: config.tokenUrl,
      iss: config.clientId,
      sub: config.clientId,
      jti: randomUUID(),
      nbf: seconds,
      iat: seconds,
      exp: seconds + 300,
    });
    const assertion = header + "." + payload;
    const signature = sign("sha256", Buffer.from(assertion), {
      key,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
    });
    return assertion + "." + signature.toString("base64url");
  } catch {
    throw fail("mail_configuration_invalid");
  } finally {
    keyBytes?.fill(0);
  }
}

function post(headers, body) {
  return {
    method: "POST",
    headers,
    body,
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  };
}

/**
 * The mock is supplied explicitly by the isolated local caller; it cannot be
 * selected by a browser request. Otherwise sending requires the server opt-in.
 * A successful result means acceptance by the configured provider, not delivery.
 */
export function createInvitationMailer({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  mockSend,
} = {}) {
  const make = (mode, sendInvitation) => Object.freeze({ mode, sendInvitation });
  if (typeof mockSend === "function") return make("mock", async input => {
    const message = envelope(input);
    try {
      await mockSend(message);
    } catch {
      throw fail("mail_provider_rejected");
    }
    return { status: "accepted", provider: "mock" };
  });

  const mode = env.DAOPACT_MAIL_MODE ?? "";
  if (mode === "" || mode === "disabled") return make("disabled", async () => {
    throw fail("mail_disabled");
  });
  const config = mode === "graph" && typeof fetchImpl === "function" ? graphConfig(env) : null;
  if (!config) return make("misconfigured", async () => {
    throw fail("mail_configuration_invalid");
  });

  let cached;
  let fetching;
  async function fetchAccessToken() {
    const assertion = await clientAssertion(config, now());
    try {
      const res = await fetchImpl(config.tokenUrl, post({
        "Content-Type": "application/x-www-form-urlencoded",
      }, new URLSearchParams({
        client_id: config.clientId,
        scope: GRAPH_SCOPE,
        grant_type: "client_credentials",
        client_assertion_type: ASSERTION_TYPE,
        client_assertion: assertion,
      })));
      if (res.status !== 200) throw fail("mail_authentication_failed");
      const data = await res.json();
      if (typeof data.access_token !== "string" || data.access_token.length > 16_384 ||
        !/^[A-Za-z0-9._~+/-]+={0,2}$/.test(data.access_token) ||
        typeof data.token_type !== "string" || data.token_type.toLowerCase() !== "bearer") {
        throw fail("mail_authentication_failed");
      }
      const expiresIn = Number(data.expires_in);
      const ttl = Number.isFinite(expiresIn) && expiresIn > 60 ? Math.min(expiresIn, 3600) - 60 : 0;
      cached = { token: data.access_token, expires: now() + ttl * 1000 };
      return cached.token;
    } catch {
      throw fail("mail_authentication_failed");
    }
  }

  function accessToken() {
    if (cached && cached.expires > now()) return cached.token;
    return fetching ??= fetchAccessToken().finally(() => { fetching = undefined; });
  }

  return make("graph", async input => {
    const mail = envelope(input);
    const token = await accessToken();
    let res;
    try {
      res = await fetchImpl(GRAPH_SEND_URL, post({
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      }, JSON.stringify({
        message: {
          subject: mail.subject,
          body: { contentType: "Text", content: mail.text },
          toRecipients: [{ emailAddress: { address: mail.to } }],
          replyTo: [{ emailAddress: { address: mail.replyTo } }],
        },
        saveToSentItems: false,
      })));
    } catch {
      // An interrupted request can already have been accepted by the provider.
      throw fail("mail_submission_unknown");
    }
    if (res.status === 202) return { status: "accepted", provider: "graph" };
    if (res.status === 401 && cached?.token === token) cached = undefined;
    if (res.status >= 500 || (res.status >= 200 && res.status < 300)) {
      throw fail("mail_submission_unknown");
    }
    throw fail("mail_provider_rejected");
  });
}
