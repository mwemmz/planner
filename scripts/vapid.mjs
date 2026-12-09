// Makes the one-time security keys that let your Worker send you notifications.
// node scripts/vapid.mjs   then follow the three commands it prints.
const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const priv = await crypto.subtle.exportKey("jwk", kp.privateKey);
const pubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
const pub = Buffer.from(pubRaw).toString("base64url");
console.log(`
1) Put this public key in wrangler.jsonc under "vars" (replace the VAPID_PUBLIC value; do the same under env.staging if you use it):
   "VAPID_PUBLIC": "${pub}"

2) Store the private key as a secret (run this, then paste the whole line below when asked):
   npx wrangler secret put VAPID_PRIVATE_JWK
   ${JSON.stringify(priv)}

3) Set VAPID_SUBJECT in wrangler.jsonc to your site address, e.g. "https://grand-scheme.YOURNAME.workers.dev"
   (push services use it only as a contact point for the sender).

Keep the private key out of Git and chats. If it leaks, run this script again and replace both values; you will need to turn reminders on again in the app.
`);
