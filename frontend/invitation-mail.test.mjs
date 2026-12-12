import assert from "node:assert/strict";
import { constants, createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  createInvitationMailer,
  InvitationMailError,
  INVITATION_MAIL_SENDER,
} from "./invitation-mail.mjs";

const tenantId = "fa570df9-4b32-4271-a2d1-1fc33fec16dc";
const clientId = "8ddedcdb-5ac6-40e7-950a-de1b305a0a2e";
const tokenUrl = "https://login.microsoftonline.com/" + tenantId + "/oauth2/v2.0/token";
const graphUrl = "https://graph.microsoft.com/v1.0/users/" +
  encodeURIComponent(INVITATION_MAIL_SENDER) + "/sendMail";
const now = () => Date.UTC(2026, 11, 12, 9, 0);
const input = {
  to: "recipient@example.test",
  replyTo: "reply@example.test",
  subject: "Review the proposed founder invitation",
  text: "Fictional pact invitation. This does not grant authority.",
};

let dir;
let certificate;
let publicKey;
let env;

// Generate disposable X509 credentials in temp storage, without a CLI
// dependency or any reusable test private key in the repository.
function der(tag, ...parts) {
  const value = Buffer.concat(parts.map(part => Buffer.from(part)));
  let bytes = value.length;
  let length = [bytes];
  if (bytes >= 128) {
    length = [];
    while (bytes > 0) {
      length.unshift(bytes & 255);
      bytes >>>= 8;
    }
    length.unshift(0x80 | length.length);
  }
  return Buffer.concat([Buffer.from([tag, ...length]), value]);
}
const seq = (...parts) => der(0x30, ...parts);
const oid = hex => der(0x06, Buffer.from(hex, "hex"));
const ascii = value => Buffer.from(value, "ascii");

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "daopact-mail-test-"));
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  publicKey = keys.publicKey;
  const algo = seq(oid("2a864886f70d01010b"), der(0x05));
  const name = seq(der(0x31, seq(oid("550403"), der(0x0c, ascii("DAOPact disposable test")))));
  const valid = seq(der(0x18, ascii("20260101000000Z")), der(0x18, ascii("20270101000000Z")));
  const tbs = seq(der(0x02, [1]), algo, name, valid, name, publicKey.export({ type: "spki", format: "der" }));
  certificate = seq(tbs, algo, der(0x03, [0], sign("sha256", tbs, keys.privateKey)));
  const keyFile = join(dir, "disposable-key.pem");
  const certFile = join(dir, "disposable-cert.der");
  await Promise.all([
    writeFile(keyFile, keys.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 }),
    writeFile(certFile, certificate),
  ]);
  env = {
    DAOPACT_MAIL_MODE: "graph",
    DAOPACT_MAIL_TENANT_ID: tenantId,
    DAOPACT_MAIL_CLIENT_ID: clientId,
    DAOPACT_MAIL_CERT_FILE: certFile,
    DAOPACT_MAIL_KEY_FILE: keyFile,
  };
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

const forbiddenFetch = async () => assert.fail("No network requests are permitted in this test");
const tokenResponse = () => new Response(JSON.stringify({
  access_token: "example-disposable-token",
  token_type: "Bearer",
  expires_in: 3600,
}));

test("disabled by default and invalid configuration cannot initiate authentication", async () => {
  for (const [testEnv, mode, expected] of [
    [{}, "disabled", "mail_disabled"],
    [{ DAOPACT_MAIL_MODE: "mock" }, "misconfigured", "mail_configuration_invalid"],
    [{ ...env, DAOPACT_MAIL_TENANT_ID: "sibling/../common" }, "misconfigured", "mail_configuration_invalid"],
    [{ ...env, DAOPACT_MAIL_KEY_FILE: "relative.pem" }, "misconfigured", "mail_configuration_invalid"],
  ]) {
    const mail = createInvitationMailer({ env: testEnv, fetchImpl: forbiddenFetch, now });
    assert.equal(mail.mode, mode);
    await assert.rejects(mail.sendInvitation(input), { code: expected });
  }
});

test("explicit local mock bypasses Graph and cannot override the sender or send to a list", async () => {
  const handled = [];
  const mock = createInvitationMailer({
    env,
    now,
    fetchImpl: forbiddenFetch,
    mockSend: message => { handled.push(message); },
  });
  assert.equal(mock.mode, "mock");
  assert.deepEqual(await mock.sendInvitation({ ...input, from: "spoof@example.test" }),
    { status: "accepted", provider: "mock" });
  assert.deepEqual(handled, [{ ...input, from: INVITATION_MAIL_SENDER }]);
  for (const bad of [
    { ...input, to: "other@example.test,second@example.test" },
    { ...input, replyTo: "reply@example.test\nBcc: other@example.test" },
    { ...input, subject: "Invite\r\nBcc: other@example.test" },
  ]) await assert.rejects(mock.sendInvitation(bad), { code: "mail_input_invalid" });
  assert.equal(handled.length, 1);
});

test("certificate assertion uses the verified token audience, PS256 and SHA-256 thumbprint", async () => {
  let requestedTokens = 0;
  const submitted = [];
  const fetchImpl = async (url, request) => {
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "error");
    assert.ok(request.signal instanceof AbortSignal);
    if (url === tokenUrl) {
      requestedTokens++;
      assert.equal(request.headers["Content-Type"], "application/x-www-form-urlencoded");
      assert.equal(request.body.get("scope"), "https://graph.microsoft.com/.default");
      assert.equal(request.body.get("grant_type"), "client_credentials");
      assert.equal(request.body.get("client_id"), clientId);
      assert.equal(request.body.get("client_assertion_type"), "urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
      assert.equal(request.body.has("client_secret"), false);
      const [headerEncoded, payloadEncoded, signatureEncoded, ...extras] = request.body.get("client_assertion").split(".");
      const header = JSON.parse(Buffer.from(headerEncoded, "base64url"));
      const claims = JSON.parse(Buffer.from(payloadEncoded, "base64url"));
      assert.equal(extras.length, 0);
      assert.deepEqual(header, {
        alg: "PS256",
        typ: "JWT",
        "x5t#S256": createHash("sha256").update(certificate).digest("base64url"),
      });
      assert.equal(claims.aud, tokenUrl);
      assert.equal(claims.iss, clientId);
      assert.equal(claims.sub, clientId);
      assert.equal(claims.nbf, Math.floor(now() / 1000));
      assert.equal(claims.exp - claims.nbf, 300);
      assert.match(claims.jti, /^[0-9a-f-]{36}$/);
      assert.ok(verify("sha256", ascii(headerEncoded + "." + payloadEncoded), {
        key: publicKey,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
      }, Buffer.from(signatureEncoded, "base64url")));
      return tokenResponse();
    }
    assert.equal(url, graphUrl);
    assert.equal(request.headers.Authorization, "Bearer example-disposable-token");
    submitted.push(JSON.parse(request.body));
    return new Response(null, { status: 202 });
  };
  const mail = createInvitationMailer({ env, now, fetchImpl });
  const accepted = { status: "accepted", provider: "graph" };
  assert.deepEqual(await Promise.all([
    mail.sendInvitation({ ...input, from: "spoof@example.test" }),
    mail.sendInvitation({ ...input, to: "other@example.test" }),
  ]), [accepted, accepted]);
  assert.equal(requestedTokens, 1);
  assert.equal(submitted.length, 2);
  assert.deepEqual(submitted.find(msg => msg.message.toRecipients[0].emailAddress.address === input.to), {
    message: {
      subject: input.subject,
      body: { contentType: "Text", content: input.text },
      toRecipients: [{ emailAddress: { address: input.to } }],
      replyTo: [{ emailAddress: { address: input.replyTo } }],
    },
    saveToSentItems: false,
  });
});

test("credential and authentication errors do not expose filesystem paths or error bodies", async () => {
  const invalid = createInvitationMailer({
    env: { ...env, DAOPACT_MAIL_KEY_FILE: join(dir, "not-a-credential") },
    now,
    fetchImpl: forbiddenFetch,
  });
  await assert.rejects(invalid.sendInvitation(input), {
    name: "InvitationMailError",
    code: "mail_configuration_invalid",
  });

  let calls = 0;
  const unavailable = createInvitationMailer({
    env,
    now,
    fetchImpl: async url => {
      calls++;
      assert.equal(url, tokenUrl);
      return {
        status: 401,
        json() { assert.fail("Provider error body must not be read"); },
      };
    },
  });
  await assert.rejects(unavailable.sendInvitation(input), {
    name: "InvitationMailError",
    code: "mail_authentication_failed",
  });
  assert.equal(calls, 1);
});

test("Graph nonacceptance and ambiguous transport failures are sanitized and not retried", async () => {
  for (const [status, code] of [
    [403, "mail_provider_rejected"],
    [429, "mail_provider_rejected"],
    [500, "mail_submission_unknown"],
    [200, "mail_submission_unknown"],
    [null, "mail_submission_unknown"],
  ]) {
    let sends = 0;
    const fetchImpl = async url => {
      if (url === tokenUrl) return tokenResponse();
      assert.equal(url, graphUrl);
      sends++;
      if (status === null) throw new Error("Internal detail: hidden request body");
      return {
        status,
        text() { assert.fail("Provider error body must not be read"); },
        json() { assert.fail("Provider error body must not be read"); },
      };
    };
    const mail = createInvitationMailer({ env, now, fetchImpl });
    await assert.rejects(mail.sendInvitation(input), error => {
      assert.ok(error instanceof InvitationMailError);
      assert.equal(error.code, code);
      assert.equal(error.cause, undefined);
      assert.doesNotMatch(error.message, /hidden request body|example-disposable-token/);
      return true;
    });
    assert.equal(sends, 1);
  }
});
