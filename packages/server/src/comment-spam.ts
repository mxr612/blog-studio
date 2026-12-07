import type { SpamRuleKind } from "@blog-studio/protocol";

export interface SpamRuleInput {
  kind: SpamRuleKind;
  value: string;
  key: string;
}

export interface CommentSpamCandidate {
  email?: string | null;
  url?: string | null;
  body: string;
}

export interface SpamRuleLookup {
  emails: Set<string>;
  domains: Set<string>;
}

const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  "com.cn",
  "net.cn",
  "org.cn",
  "gov.cn",
  "edu.cn",
  "ac.cn",
  "com.hk",
  "org.hk",
  "edu.hk",
  "com.tw",
  "org.tw",
  "edu.tw",
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "me.uk",
  "co.jp",
  "ne.jp",
  "or.jp",
  "go.jp",
  "ac.jp",
  "com.au",
  "net.au",
  "org.au",
  "edu.au",
  "com.sg",
  "com.my",
  "com.br",
  "co.kr",
  "co.in",
  "co.nz",
  "eu.org",
]);

const EMAIL_RE = /^\S+@\S+\.\S+$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const URL_IN_TEXT_RE = /https?:\/\/[^\s<>"'`)\]}\u3000-\u303f\uff00-\uffef]+/gi;
const BARE_WWW_IN_TEXT_RE =
  /(?:^|[\s(>[\]（【「])(www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/:?#][^\s<>"'`)\]}\u3000-\u303f\uff00-\uffef]*)?)/gi;

function isIgnoredHost(hostname: string): boolean {
  return (
    !hostname ||
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "0.0.0.0" ||
    hostname.startsWith("127.")
  );
}

function isValidIpv4(hostname: string): boolean {
  const match = IPV4_RE.exec(hostname);
  if (!match) return false;
  return match.slice(1).every((part) => Number(part) <= 255);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function normalizeSpamEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || !EMAIL_RE.test(trimmed)) return null;
  return trimmed;
}

export function extractRootDomain(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text) return null;

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  if (!hasScheme && text.includes("@")) return null;

  let parsed: URL;
  try {
    parsed = new URL(hasScheme ? text : `https://${text}`);
  } catch {
    return null;
  }

  if (parsed.username || parsed.password) return null;

  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (isIgnoredHost(hostname)) return null;
  if (isValidIpv4(hostname)) return hostname;

  const labels = hostname.split(".");
  if (labels.length < 2) return null;
  if (!labels.every((label) => DOMAIN_LABEL_RE.test(label))) return null;

  const tld = labels[labels.length - 1]!;
  if (tld.length < 2 || !/[a-z]/.test(tld)) return null;

  const suffix2 = `${labels[labels.length - 2]!}.${tld}`;
  if (MULTI_PART_PUBLIC_SUFFIXES.has(suffix2) && labels.length >= 3) {
    return `${labels[labels.length - 3]!}.${suffix2}`;
  }
  return suffix2;
}

export function extractDomainsFromText(body: string): string[] {
  if (!body) return [];
  const seen = new Set<string>();
  const out: string[] = [];

  const addCandidate = (token: string) => {
    const cleaned = token.replace(/[.,;:!?]+$/, "");
    const domain = extractRootDomain(cleaned);
    if (domain && !seen.has(domain)) {
      seen.add(domain);
      out.push(domain);
    }
  };

  for (const match of body.matchAll(URL_IN_TEXT_RE)) {
    addCandidate(match[0]);
  }
  for (const match of body.matchAll(BARE_WWW_IN_TEXT_RE)) {
    if (match[1]) addCandidate(match[1]);
  }

  return out;
}

export function extractSpamSignalsFromComment(
  comment: CommentSpamCandidate,
  options?: { excludeDomains?: (string | null | undefined)[] },
): SpamRuleInput[] {
  const excluded = new Set<string>();
  for (const candidate of options?.excludeDomains ?? []) {
    const root = extractRootDomain(candidate);
    if (root) excluded.add(root);
    if (typeof candidate === "string" && candidate.trim()) {
      excluded.add(candidate.trim().toLowerCase());
    }
  }

  const out: SpamRuleInput[] = [];
  const seenKeys = new Set<string>();

  const pushRule = (kind: SpamRuleKind, value: string | null) => {
    if (!value) return;
    if (kind === "domain" && excluded.has(value)) return;
    const key = `${kind}:${value}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    out.push({ kind, value, key });
  };

  pushRule("email", normalizeSpamEmail(comment.email));
  pushRule("domain", extractRootDomain(comment.url));
  for (const domain of extractDomainsFromText(comment.body)) {
    pushRule("domain", domain);
  }

  return out;
}

export function buildSpamRuleLookup(
  rules: Iterable<{ kind: string; value: string }>,
): SpamRuleLookup {
  const emails = new Set<string>();
  const domains = new Set<string>();

  for (const rule of rules) {
    if (rule.kind === "email") {
      const normalized = normalizeSpamEmail(rule.value);
      if (normalized) emails.add(normalized);
    } else if (rule.kind === "domain") {
      const domain = extractRootDomain(rule.value);
      if (domain) domains.add(domain);
    }
  }

  return { emails, domains };
}

export function bodyContainsDomain(body: string, domain: string): boolean {
  if (!body || !domain) return false;
  const escaped = escapeRegExp(domain.toLowerCase());
  const pattern = new RegExp(
    `(?:^|[^a-z0-9-])(?:[a-z0-9-]+\\.)*${escaped}(?=$|[^a-z0-9-.]|\\.(?=$|[^a-z0-9-]))`,
    "i",
  );
  return pattern.test(body);
}

export function matchesSpamRules(
  comment: CommentSpamCandidate,
  rules: SpamRuleLookup | Iterable<{ kind: string; value: string }>,
): boolean {
  const lookup =
    "emails" in rules && "domains" in rules
      ? rules
      : buildSpamRuleLookup(rules);

  const email = normalizeSpamEmail(comment.email);
  if (email && lookup.emails.has(email)) return true;

  if (lookup.domains.size === 0) return false;

  const urlDomain = extractRootDomain(comment.url);
  if (urlDomain && lookup.domains.has(urlDomain)) return true;

  for (const bodyDomain of extractDomainsFromText(comment.body)) {
    if (lookup.domains.has(bodyDomain)) return true;
  }

  for (const blockedDomain of lookup.domains) {
    if (bodyContainsDomain(comment.body, blockedDomain)) return true;
  }

  return false;
}
