// Pushes to Apple (apns.ts), against a local HTTP/2 server with a certificate made for the test. Nothing here may
// reach Apple: HARMONIA_APNS_HOST always points at the local server.
import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { generateKeyPairSync, verify, type KeyObject } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http2, { type Http2SecureServer, type ServerHttp2Session, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apnsConfig, closePushes, sendPush } from "../apns";
import { DATA } from "../paths";

const openssl = Bun.which("openssl");
const live = test.skipIf(!openssl);
const SETTINGS_FILE = join(DATA, "settings.json");
const TOKEN = "ab12".repeat(16);
const to = { token: TOKEN, env: "production" as const, topic: "local.harmonia.ios" };

type Got = { headers: Record<string, any>; body: string };
let dir = "";
let keyFile = "";
let publicKey: KeyObject;
let server: Http2SecureServer | undefined;
let sessions: ServerHttp2Session[] = [];
let got: Got[] = [];
let answer: (g: Got, n: number) => { status: number; reason?: string } | "hang up" = () => ({ status: 200 });
let before: string | undefined;

const settings = (s: Record<string, unknown>) => writeFileSync(SETTINGS_FILE, JSON.stringify(s));
const newKey = (file: string) => {
  const k = generateKeyPairSync("ec", { namedCurve: "P-256" });
  writeFileSync(file, k.privateKey.export({ type: "pkcs8", format: "pem" }));
  return k.publicKey;
};
const jwtOf = (g: Got) => String(g.headers.authorization).replace(/^bearer /, "");
const jwtPart = (jwt: string, i: number) => JSON.parse(Buffer.from(jwt.split(".")[i], "base64url").toString());

beforeAll(async () => {
  try {
    before = readFileSync(SETTINGS_FILE, "utf8");
  } catch {}
  dir = mkdtempSync(join(tmpdir(), "harmonia-apns-"));
  // Set even without openssl, so that no test can ever reach Apple.
  process.env.HARMONIA_APNS_HOST = "127.0.0.1:1";
  if (!openssl) return;
  const [cert, key] = [join(dir, "cert.pem"), join(dir, "cert.key")];
  // The names come from a config file: macOS's own openssl has no -addext.
  writeFileSync(join(dir, "cert.cnf"), "[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:TRUE\n");
  const r = Bun.spawnSync([openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-config", join(dir, "cert.cnf"), "-keyout", key, "-out", cert]);
  if (r.exitCode) throw new Error(`openssl: ${r.stderr}`);
  // One stream at a time, which is how Apple starts a connection.
  server = http2.createSecureServer({ cert: readFileSync(cert), key: readFileSync(key), settings: { maxConcurrentStreams: 1 } });
  server.on("session", (s) => (sessions.push(s), s.on("error", () => {})));
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    let body = "";
    stream.on("error", () => {});
    stream.on("data", (d) => (body += d));
    stream.on("end", () => {
      const g = { headers: { ...headers }, body };
      got.push(g);
      const a = answer(g, got.length);
      if (a === "hang up") return void sessions.at(-1)!.destroy();
      stream.respond({ ":status": a.status, "apns-id": "x" });
      stream.end(a.reason ? JSON.stringify({ reason: a.reason }) : "");
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  process.env.HARMONIA_APNS_HOST = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.HARMONIA_APNS_CA = cert;
});
beforeEach(() => {
  closePushes();
  [sessions, got] = [[], []];
  answer = () => ({ status: 200 });
  keyFile = join(mkdtempSync(join(dir, "key-")), "AuthKey_TEST.p8");
  publicKey = newKey(keyFile);
  settings({ apnsKeyFile: keyFile, apnsKeyId: "KEY1234567", apnsTeamId: "TEAM123456" });
});
afterEach(() => void setSystemTime());
afterAll(() => {
  closePushes();
  server?.close();
  delete process.env.HARMONIA_APNS_HOST;
  delete process.env.HARMONIA_APNS_CA;
  before === undefined ? rmSync(SETTINGS_FILE, { force: true }) : writeFileSync(SETTINGS_FILE, before);
  rmSync(dir, { recursive: true, force: true });
});

test("the config is read live, and needs all three settings", () => {
  expect(apnsConfig()).toEqual({ keyFile, keyId: "KEY1234567", teamId: "TEAM123456" });
  settings({ apnsKeyFile: keyFile, apnsKeyId: " ", apnsTeamId: "TEAM123456" });
  expect(apnsConfig()).toBeUndefined();
  settings({ apnsKeyFile: "~/keys/a.p8", apnsKeyId: "K", apnsTeamId: "T" });
  expect(apnsConfig()!.keyFile).not.toContain("~");
});

live("a push has Apple's path and headers, and a token the key's public half verifies", async () => {
  const payload = { aps: { alert: { title: "🦁 Leo", body: "Done" } }, channel: "c1" };
  expect(await sendPush(to, payload, { collapseId: "c1", expiresAt: 1_800_000_000_500 })).toEqual({ ok: true });
  const [g] = got;
  expect(g.headers).toMatchObject({
    ":method": "POST",
    ":path": `/3/device/${TOKEN}`,
    "apns-topic": "local.harmonia.ios",
    "apns-push-type": "alert",
    "apns-priority": "10",
    "apns-collapse-id": "c1",
    "apns-expiration": "1800000000",
  });
  expect(JSON.parse(g.body)).toEqual(payload);
  const jwt = jwtOf(g);
  const [head, claims, signature] = jwt.split(".");
  expect(jwtPart(jwt, 0)).toEqual({ alg: "ES256", kid: "KEY1234567" });
  expect(jwtPart(jwt, 1).iss).toBe("TEAM123456");
  expect(Math.abs(jwtPart(jwt, 1).iat - Date.now() / 1000)).toBeLessThan(5);
  expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);
});

live("optional headers are left out, a background push goes at 5, a long collapse id is shortened", async () => {
  await sendPush(to, {}, { pushType: "background" });
  await sendPush(to, {}, { collapseId: "x".repeat(65), priority: 5 });
  expect(got[0].headers).toMatchObject({ "apns-push-type": "background", "apns-priority": "5" });
  expect(got[0].headers["apns-collapse-id"]).toBeUndefined();
  expect(got[0].headers["apns-expiration"]).toBeUndefined();
  expect(got[1].headers["apns-priority"]).toBe("5");
  expect(got[1].headers["apns-collapse-id"]).toMatch(/^[0-9a-f]{64}$/);
});

live("Apple's refusals are mapped, and a dead device token is gone", async () => {
  const cases: [number, string | undefined, string, boolean][] = [
    [410, "Unregistered", "Unregistered", true],
    [410, undefined, "HTTP 410", true],
    [400, "BadDeviceToken", "BadDeviceToken", true],
    [400, "DeviceTokenNotForTopic", "DeviceTokenNotForTopic", true],
    [400, "BadTopic", "BadTopic", false],
    [403, "InvalidProviderToken", "InvalidProviderToken", false],
    [429, "TooManyRequests", "TooManyRequests", false],
    [503, undefined, "HTTP 503", false],
  ];
  for (const [status, reason, said, gone] of cases) {
    answer = () => ({ status, reason });
    expect(await sendPush(to, {})).toEqual({ ok: false, status, reason: said, gone });
  }
  expect(got.length).toBe(cases.length);
});

live("the token is kept for a burst and renewed before it is an hour old", async () => {
  const start = Date.now();
  await sendPush(to, {});
  setSystemTime(start + 45 * 60_000);
  await sendPush(to, {});
  setSystemTime(start + 55 * 60_000);
  await sendPush(to, {});
  const [a, b, c] = got.map(jwtOf);
  expect(b).toBe(a);
  expect(c).not.toBe(a);
  expect(jwtPart(c, 1).iat - jwtPart(a, 1).iat).toBe(55 * 60);
});

live("a token Apple calls expired is made again, once", async () => {
  answer = (_, n) => (n === 1 ? { status: 403, reason: "ExpiredProviderToken" } : { status: 200 });
  expect(await sendPush(to, {})).toEqual({ ok: true });
  expect(jwtOf(got[1])).not.toBe(jwtOf(got[0]));
  answer = () => ({ status: 403, reason: "ExpiredProviderToken" });
  expect(await sendPush(to, {})).toEqual({ ok: false, status: 403, reason: "ExpiredProviderToken", gone: false });
  expect(got.length).toBe(4);
});

live("a burst shares one connection, and a closed one is replaced", async () => {
  const burst = () => Promise.all(Array.from({ length: 8 }, () => sendPush(to, {})));
  expect((await burst()).every((r) => r.ok)).toBe(true);
  expect((await burst()).every((r) => r.ok)).toBe(true);
  expect(sessions.length).toBe(1);
  // Apple says goodbye politely
  sessions[0].goaway(0);
  await Bun.sleep(50);
  expect(await sendPush(to, {})).toEqual({ ok: true });
  expect(sessions.length).toBe(2);
  // and not so politely, with a push under way
  answer = (_, n) => (n === 18 ? "hang up" : { status: 200 });
  expect(await sendPush(to, {})).toEqual({ ok: true });
  expect(sessions.length).toBe(3);
  expect(got.length).toBe(19);
});

live("a server that isn't there gives a plain error, and the next push tries again", async () => {
  const host = process.env.HARMONIA_APNS_HOST;
  process.env.HARMONIA_APNS_HOST = "127.0.0.1:1";
  try {
    const [r, ...rest] = await Promise.all([sendPush(to, {}), sendPush(to, {}), sendPush(to, {})]);
    expect(r).toMatchObject({ ok: false, status: 0, gone: false });
    for (const other of rest) expect(other).toEqual(r);
    expect((r as { reason: string }).reason).toStartWith("Couldn't reach Apple's push server");
  } finally {
    process.env.HARMONIA_APNS_HOST = host;
  }
  expect(await sendPush(to, {})).toEqual({ ok: true });
});

live("a replaced key file is used at once", async () => {
  await sendPush(to, {});
  await Bun.sleep(20); // file times are compared
  publicKey = newKey(keyFile);
  await sendPush(to, {});
  const [head, claims, signature] = jwtOf(got[1]).split(".");
  expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);
});

test("no key, a missing key and a file that isn't one give plain errors", async () => {
  const fails = (reason: string) => ({ ok: false as const, status: 0, reason, gone: false });
  settings({});
  expect(await sendPush(to, {})).toEqual(fails("No Apple push key is set up."));
  const missing = join(dir, "nope.p8");
  settings({ apnsKeyFile: missing, apnsKeyId: "K", apnsTeamId: "T" });
  expect(await sendPush(to, {})).toEqual(fails(`There's no Apple push key at ${missing}.`));
  settings({ apnsKeyFile: dir, apnsKeyId: "K", apnsTeamId: "T" });
  expect(await sendPush(to, {})).toEqual(fails(`The Apple push key at ${dir} can't be read.`));
  writeFileSync(keyFile, "secret words");
  settings({ apnsKeyFile: keyFile, apnsKeyId: "K", apnsTeamId: "T" });
  expect(await sendPush(to, {})).toEqual(fails(`${keyFile} isn't an Apple push key (an AuthKey_….p8 file).`));
});

test("a device token that isn't hex never becomes an address", async () => {
  expect(await sendPush({ ...to, token: "../x" }, {})).toEqual({ ok: false, status: 400, reason: "BadDeviceToken", gone: true });
});
