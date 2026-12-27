// Keys like the ones a browser makes when it asks for notifications.
import crypto from 'node:crypto';
export function goodKeys() {
  const ec = crypto.createECDH('prime256v1'); ec.generateKeys();
  return { p256dh: ec.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
}
