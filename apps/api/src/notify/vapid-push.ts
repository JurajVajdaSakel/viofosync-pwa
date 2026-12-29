import crypto from 'node:crypto';
import { request as undiciRequest } from 'undici';

export interface VapidKeyPair {
  publicKeyB64: string;
  privateKeyJwk: crypto.JsonWebKey;
}

export interface PushSubscriptionRecord {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface EncryptedWebPushPayload {
  body: Buffer;
  salt: Buffer;
  asPublicKey: Buffer;
}

function toB64Url(buf: Buffer): string {
  return buf.toString('base64url');
}

export function generateVapidKeys(): VapidKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const rawPub = publicKey.export({ type: 'spki', format: 'der' }).subarray(-65);
  const privateKeyJwk = privateKey.export({ format: 'jwk' });
  return { publicKeyB64: toB64Url(rawPub), privateKeyJwk };
}

export function signVapidJwt(audience: string, keys: VapidKeyPair, subject = 'mailto:admin@viofosync.local'): string {
  const header = toB64Url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const payload = toB64Url(Buffer.from(JSON.stringify({ aud: audience, exp, sub: subject })));
  const signingInput = `${header}.${payload}`;
  const keyObj = crypto.createPrivateKey({ key: keys.privateKeyJwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(signingInput), { key: keyObj, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${toB64Url(sig)}`;
}

/**
 * RFC 8291 (`aes128gcm`) Web Push payload encryption using pure Node crypto.
 */
export function encryptWebPushPayload(sub: PushSubscriptionRecord, plaintext: Buffer): EncryptedWebPushPayload {
  const uaPub = Buffer.from(sub.p256dh, 'base64url');
  const authSecret = Buffer.from(sub.auth, 'base64url');
  const salt = crypto.randomBytes(16);

  const asEcdh = crypto.createECDH('prime256v1');
  asEcdh.generateKeys();
  const asPublicKey = asEcdh.getPublicKey();
  const sharedSecret = asEcdh.computeSecret(uaPub);

  const ikmInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPublicKey]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, ikmInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  const padded = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rs, Buffer.from([asPublicKey.length]), asPublicKey]);
  return { body: Buffer.concat([header, encrypted]), salt, asPublicKey };
}

export async function sendWebPushNotification(
  sub: PushSubscriptionRecord,
  payloadJson: string,
  keys: VapidKeyPair,
): Promise<{ ok: boolean; status: number; gone: boolean }> {
  const url = new URL(sub.endpoint);
  const jwt = signVapidJwt(`${url.protocol}//${url.host}`, keys);
  const enc = encryptWebPushPayload(sub, Buffer.from(payloadJson, 'utf8'));
  const res = await undiciRequest(sub.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      TTL: '86400',
      Authorization: `vapid t=${jwt}, k=${keys.publicKeyB64}`,
    },
    body: enc.body,
    headersTimeout: 10_000,
    bodyTimeout: 10_000,
  });
  await res.body.dump();
  return {
    ok: res.statusCode >= 200 && res.statusCode < 300,
    status: res.statusCode,
    gone: res.statusCode === 404 || res.statusCode === 410,
  };
}
