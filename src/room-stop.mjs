import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { timingSafeTokenEqual } from './config.mjs';

// Distinct purposes keep the public health response from authorizing a stop.
// The random start ID changes even when every other identifier is reused.
export function roomStopProof(token, purpose, { nonce, instance, port, pid, startId }) {
  return crypto.createHmac('sha256', token.trim())
    .update(`agent-hub:${purpose}:${nonce}:${instance}:${port}:${pid}:${startId}`).digest('hex');
}

export function createRoomStop({ token, instance, port, pid, readPid }) {
  const startId = crypto.randomBytes(16).toString('hex');
  const sign = (purpose, nonce) => roomStopProof(token, purpose, { nonce, instance, port, pid, startId });
  let accepted = false;
  return {
    health(nonce) {
      return { stop_id: startId, owner_proof: sign('owner', nonce) };
    },
    accept(body) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
      const { nonce, proof } = body;
      if (accepted || typeof nonce !== 'string' || !/^[a-f0-9]{32}$/.test(nonce)
          || !timingSafeTokenEqual(proof, sign('stop', nonce))) return null;
      try {
        if (readPid().trim() !== String(pid)) return null;
      } catch { return null; }
      accepted = true;
      return { accepted: true, proof: sign('accepted', nonce) };
    },
  };
}

// Windows can briefly deny deletion while another reader has the file open.
// Keep the room lock and recheck ownership on every attempt.
export async function removeOwnedPidFile(pid, readPid, unlink, wait = delay) {
  for (let attempt = 0; ; attempt++) {
    try {
      if (readPid().trim() !== String(pid)) return;
      unlink();
      return;
    } catch (err) {
      if (attempt >= 3 || !['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) return;
      await wait(50 * (attempt + 1));
    }
  }
}
