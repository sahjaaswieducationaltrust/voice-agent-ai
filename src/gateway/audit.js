// Audit log: one JSON line per governed event (call started/ended, provider
// used, voice cloned/deleted, guardrail decisions). Transcripts are never
// written here. Files: <DATA_DIR>/audit/YYYY-MM-DD.jsonl, ready for a log shipper.

import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

const DIR = path.resolve(config.dataDir, 'audit');
let ready = false;

export function audit(event, fields = {}) {
  const line = `${JSON.stringify({ t: new Date().toISOString(), event, ...fields })}\n`;
  const file = path.join(DIR, `${new Date().toISOString().slice(0, 10)}.jsonl`);
  try {
    if (!ready) {
      fs.mkdirSync(DIR, { recursive: true });
      ready = true;
    }
    fs.appendFileSync(file, line);
  } catch (err) {
    console.error('[audit] could not write:', err.message);
  }
}
