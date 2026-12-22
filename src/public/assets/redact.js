// Values that look like credentials. Configs are stored in SQLite and shown in the UI, so we refuse them.
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/, // OpenAI / Anthropic style
  /\bsk-ant-[A-Za-z0-9_-]{8,}/,
  /\bahub_(?:ag_)?[a-f0-9]{24,}/, // Agent Hub master & scoped participant tokens
  /\bgh[pousr]_[A-Za-z0-9]{20,}/, // GitHub tokens
  /\bAIza[0-9A-Za-z_-]{30,}/, // Google API keys
  /\bxai-[A-Za-z0-9]{20,}/,
  // The whole key. Without its END line, only the headers and long key lines that follow, plus the shorter last line. Other text stays.
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:(?:(?!-----BEGIN )[\s\S])*?-----END [A-Z ]*PRIVATE KEY-----|(?:(?:\s|\\[nrt])*(?:Proc-Type|DEK-Info):[^\n"\\]*)*(?:(?:(?:\s|\\[nrt])*[\w+/=]{16,})+(?:(?:\s|\\[nrt])+[\w+/=]+)?)?)/,
];

/** Replace secret-shaped substrings (API keys, tokens, private keys) before text is stored or broadcast. */
export function redactSecrets(text) {
  let out = String(text ?? '');
  for (const re of SECRET_PATTERNS) {
    out = out.replace(new RegExp(re.source, 'g'), (m) => `[redacted ${m.slice(0, 4)}…]`);
  }
  return out;
}

export function looksLikeSecret(value) {
  const s = String(value ?? '');
  return SECRET_PATTERNS.some((re) => re.test(s));
}
