import path from "node:path";

const SECRET_FILES = new Set([".env", ".envrc", ".npmrc", ".netrc", ".dev.vars", ".pypirc", ".pgpass", ".git-credentials"]);

// A secret by the name of the file or directory, never by a fragment in the middle of the path: `.env`,
// `.env.*` (except `.env.example`), `*.pem`, `*.key`, `id_rsa*`, `credentials*`, `secrets*`...
export function isSecret(rel) {
  const base = path.basename(String(rel)).toLowerCase();
  if (SECRET_FILES.has(base)) return true;
  if (base.startsWith(".env.") && base !== ".env.example") return true;
  if (/\.(pem|key|p12|pfx)$/.test(base)) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)/.test(base)) return true;
  return /^(credentials?|secrets?|client_secrets?)([._-]|$)/.test(base);
}

// Known shapes of keys, tokens and passwords inside a text. An unknown shape passes: whoever writes the text
// still has to leave secrets out.
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY/, /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bglpat-[A-Za-z0-9_-]{16,}/,
  /\bnpm_[A-Za-z0-9]{30,}/, /\b[sr]k[-_][A-Za-z0-9_-]{20,}/, /\bxox[abeprs]-[A-Za-z0-9-]{10,}/, /\bAIza[0-9A-Za-z_-]{30,}/, /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]+/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i, /\bbearer\s+(?=\S*\d)[\w.~+/-]{16,}/i,
  /(?:password|passwd|senha|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?(?=[^\s"']*\d)[^\s"']{8,}/i,
];

export const hasSecret = (text) => SECRETS.some((shape) => shape.test(text));
export const maskSecrets = (text) => SECRETS.reduce((out, shape) => out.replace(new RegExp(shape.source, `${shape.flags}g`), "[secret]"), text);
