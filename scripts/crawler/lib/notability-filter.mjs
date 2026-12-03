import { cleanDisplayName } from "./normalizer.mjs";

const NAME_BLOCKLIST_PATTERNS = [
  // Quantization, distillation, runtime export, benchmark, and helper artifact checkpoints
  /\b(gguf|awq|gptq|exl2|fp8|fp16|fp4|bf16|int4|int8|nvfp4|mxfp8|mxfp4|w\d+a\d+|q4_k|q4_0|q8_0|qat|unquantized|mlx|onnx|lora|qlora|abliterated|uncensored|eagle|dspark|small-decoder|forcedaligner|image-bench|benchmark|mobile-ct|mobile-transformers)\b/i,
  // OpenRouter routing/billing variant suffixes (:batch, :free, (batch), (free), etc.)
  /(?::|\()(?:free|batch|nitro|extended|floor|online|exacto|beta)\b/i,
  // Non-LLM / safety / utility / embedding models
  /\b(embedding|rerank|moderation|guard|safeguard|content\s+safety|shield|classifier|reward|whisper-tiny|bge-|tts-1|dall-e-2)\b/i,
  // Pure semver GitHub release tags without a model name (e.g. v0.2.0)
  /^v?\d+\.\d+(?:\.\d+)?$/i,
];

const TEXT_BLOCKLIST_PATTERNS = [
  /\b(hiring|board member|safety board|partnership|series\s+[a-z]|funding|podcast|summit|webinar|outage|pricing update|deprecat|terms of use|lawsuit|policy update|academy|scholarship|fellowship)\b/i,
];

const RSS_NOISE_TITLE_RE =
  /\b(system\s*card|model\s*card|technical\s*report|addendum|update\s+to\b|safety\s*overview|bug\s*bounty|model\s*guide|prompt\s*caching|fine[- ]?tun(?:e|ing)|first\s*impressions|first\s*look|feed\s*philosophy|responsibly|safely|contributions|govcloud|for\s+work\b|for\s+developers\b|for\s+robotics\b|for\s+financial\b|for\s+excel\b|free\s+users|in\s+the\s+api|on\s+github\s+copilot|on\s+vertex\s+ai|in\s+amazon\s+bedrock|how\s+\S+\s+(?:uses|builds)|using\s+.+\s+for\b|advancing\s+.+\s+with\b|building\s+more\s+with\b|automate\s+.+\s+with\b|collaborate\s+.+\s+with\b|coding\s+(?:and\s+design\s+)?with\b|creative\s+writing\s+with\b|medical\s+research\s+with\b|decoding\s+.+\s+with\b|economics\s+and\s+reasoning\s+with\b|solving\s+complex\s+problems\s+with\b|finding\s+.+\s+mistakes|extracting\s+concepts\s+from|computer\s+use\s+in\b|inside\s+gpt|for\s+everyone\b|says\s+hello\b|live\s+avatar|intelligent\s+ui|cyber\s+defense)\b/i;

export const ORG_NOTABLE_PATTERNS = {
  openai:
    /\b(gpt-[456](?:\.\d+)?(?:[\s-]*(?:o|mini|nano|turbo|codex(?:-spark|-max|-mini)?|image(?:\s*(?:2|mini))?|astra|sol|luna|terra))?|gpt-oss(?:-\d+b)?|openai\s+o[134](?:[\s-]*(?:mini|pro|preview))?|o[134](?:[\s-]*(?:mini|pro|preview))?|sora(?:\s*\d+)?)\b/i,
  anthropic:
    /\b(claude[\s-]*(?:opus|sonnet|haiku|mythos|fable)?[\s-]*(?:3(?:\.[57])?|4(?:\.[15678])?|5(?:\.[125])?|6(?:\.\d+)?)(?:[\s-]*(?:opus|sonnet|haiku))?|claude[\s-]*(?:opus|sonnet|haiku|mythos|fable)[\s-]*\d+(?:\.\d+)?)\b/i,
  google:
    /\b(gemini[\s-]*(?:1\.5|2(?:\.[05])?|3(?:\.\d+)?|4(?:\.\d+)?)(?:[\s-]*(?:pro|flash(?:[\s-]*(?:lite|live|tts))?|ultra|live|argon|carbon|hydrogen|neon))?|gemma[\s-]*[234](?:n)?|veo[\s-]*[234]|imagen[\s-]*[34])\b/i,
  meta: /\b(llama[\s-]*[345](?:\.\d+)?(?:[\s-]*(?:scout|maverick|behemoth))?|meta[\s-]*muse|muse[\s-]*(?:wonder|spark|glimmer))\b/i,
  amazon:
    /\b(amazon[\s-]*(?:ergo|nova|titan)|ergo(?:[\s-]*\d+(?:\.\d+)?)?|nova[\s-]*(?:2(?:\.\d+)?[\s-]*)?(?:micro|lite|pro|premier|sonic|omni)|titan[\s-]*text[\s-]*premier)\b/i,
  deepseek:
    /\b(deepseek[\s-]*(?:v[234](?:\.\d+)?|r[12]|coder-v2)(?:[\s-]*(?:pro|flash|lite|speciale|exp))?)\b/i,
  xai: /\b(grok[\s-]*(?:1\.5|2|3|4(?:\.\d+)?|5(?:\.\d+)?|voice[\s-]*\d(?:\.\d+)?)(?:[\s-]*(?:mini|heavy|fast))?)\b/i,
  mistral:
    /\b(mistral[\s-]*(?:large|medium|small)[\s-]*(?:[2345](?:\.\d+)?)?|mixtral[\s-]*8x(?:7|22)b|pixtral(?:\s*large)?|codestral|devstral(?:\s*\d+)?|magistral|voxtral(?:\s*[23])?|leanstral(?:[\s-]*\d+(?:\.\d+)?)?)\b/i,
  qwen: /\b(qwen[\s-]*[234](?:\.\d+)?(?:[\s-]*(?:max|plus|turbo|coder|vl|omni|next|235b|2\.4t|27b|32b|72b))?|qwq[\s-]*(?:32b|\d+b)|qvq[\s-]*\d+b)\b/i,
  glm: /\b(glm[\s-]*(?:4(?:\.\d+|-\d+b)?|5(?:\.\d+)?|z1))\b/i,
  kimi: /\b(kimi[\s-]*(?:k[12345](?:\.\d+)?(?:\s*thinking)?|vl))\b/i,
  japan:
    /\b(plamo[\s-]*(?:100b|[234](?:\.\d+)?(?:\s*(?:prime|translate))?)|tsuzumi[\s-]*[23]?|sarashina[\s-]*[23](?:\.\d+)?|llm-jp-[345](?:\.\d+)?|rakuten[\s-]*ai[\s-]*[234](?:\.\d+)?|stockmark-[23]|elyza-(?:thinking|shortcut)|(?:llama[\s-]*3|qwen[\s-]*3|gpt-oss)[\s-]*swallow|tinyswallow|evollm-jp|calm[34]|fugaku-llm|(?:sakana[\s-]*)?namazu(?:[\s-]*(?:small|mini|pro|v?\d+(?:\.\d+)?))?|(?:sakana[\s-]*)?fugu(?:[\s-]*(?:ultra|max|pro|mini|v\d+(?:\.\d+)?))*)\b/i,
  others:
    /(?:^|[^a-z0-9])(?:minimax[\s-]*m[1234](?:\.\d+)?|seed[\s-]*[23](?:\.\d+)?|nemotron[\s-]*[345](?:[\s-]*(?:nano|super|ultra|lightning))?|phi[\s-]*[345]|command[\s-]*(?:r(?:\+|-plus)?|a(?:\+|-plus)?)|flux[\s.]*[123]|olmo[\s-]*[234])(?![a-z0-9])/i,
};

const RSS_LAUNCH_TITLE_RE =
  /^(?:introducing|announcing|releasing|launch(?:ing)?|meet|previewing|hello)\b|\b(?:is\s+here|is\s+now\s+available|release)\s*$/i;

const GPT_SHORTHAND_PAIR_RE =
  /\b(gpt-[456](?:\.\d+)?)\s+(astra|sol|luna|terra|mini|nano)\s+(?:and|&)\s+(astra|sol|luna|terra|mini|nano)\b/i;

/**
 * Extract all notable model names mentioned in a candidate title (including shorthand pairs like "GPT-6.2 Astra and Sol").
 */
export function extractMentionedModels(orgId, title) {
  const pattern = ORG_NOTABLE_PATTERNS[orgId];
  if (!pattern || !title) return [];

  const found = [];
  const text = String(title);

  if (orgId === "openai") {
    const pairMatch = text.match(GPT_SHORTHAND_PAIR_RE);
    if (pairMatch) {
      found.push(`${pairMatch[1]} ${pairMatch[2]}`);
      found.push(`${pairMatch[1]} ${pairMatch[3]}`);
    }
  }

  const globalRe = new RegExp(pattern.source, "gi");
  for (const match of text.matchAll(globalRe)) {
    const val = (match[1] || match[0] || "").trim();
    if (val) found.push(val);
  }

  return Array.from(new Set(found));
}

function extractRssCanonicalName(rawName, orgPattern) {
  let cleaned = cleanDisplayName(rawName)
    .replace(/^(?:previewing|hello)\s+/i, "")
    .replace(/\s+(?:is\s+here|is\s+now\s+available|release|announcement)$/i, "")
    .trim();

  // Strip marketing subtitle after colon (e.g. "GPT-6 Astra: A new generation..." -> "GPT-6 Astra")
  const colonIdx = cleaned.indexOf(":");
  if (colonIdx > 0) {
    const head = cleaned.slice(0, colonIdx).trim();
    if (orgPattern.test(head)) {
      cleaned = head;
    }
  }

  // If still a long sentence, extract the crisp model name matched by orgPattern
  if (cleaned.length > 44) {
    const match = cleaned.match(orgPattern);
    if (match) {
      cleaned = (match[1] || match[0]).trim();
    }
  }

  return cleaned;
}

/**
 * Evaluate whether an incoming crawler candidate represents a famous/notable AI model release.
 */
export function evaluateNotability(candidate, { now = new Date() } = {}) {
  if (!candidate || !candidate.orgId || !candidate.name) {
    return { accepted: false, reason: "missing_required_fields", canonicalName: "" };
  }

  const orgPattern = ORG_NOTABLE_PATTERNS[candidate.orgId];
  if (!orgPattern) {
    return { accepted: false, reason: "unsupported_org", canonicalName: "" };
  }

  const nameStr = String(candidate.name).trim();
  const rawText = `${nameStr} ${candidate.description || ""}`;

  for (const blocker of NAME_BLOCKLIST_PATTERNS) {
    if (blocker.test(nameStr)) {
      return { accepted: false, reason: "blocked_noise_pattern", canonicalName: "" };
    }
  }

  for (const blocker of TEXT_BLOCKLIST_PATTERNS) {
    if (blocker.test(rawText)) {
      return { accepted: false, reason: "blocked_noise_pattern", canonicalName: "" };
    }
  }

  // The candidate's own title/name MUST identify a notable model family (never match description alone)
  if (!orgPattern.test(nameStr)) {
    return { accepted: false, reason: "not_in_notable_families", canonicalName: "" };
  }

  if (candidate.sourceType === "rss") {
    if (RSS_NOISE_TITLE_RE.test(nameStr)) {
      return { accepted: false, reason: "rss_non_release_article", canonicalName: "" };
    }

    const extracted = extractRssCanonicalName(nameStr, orgPattern);
    const hasLaunchCue = RSS_LAUNCH_TITLE_RE.test(nameStr);
    const strippedPrefix = nameStr.replace(/^(?:introducing|announcing|releasing|launch(?:ing)?|meet|previewing|hello)\s+/i, "").trim();
    const startsWithModel = new RegExp(
      `^(?:openai|anthropic|google|meta|amazon|mistral|deepseek|sakana(?:\\s+ai)?)?\\s*(?:${orgPattern.source})`,
      "i",
    ).test(strippedPrefix);

    if (!hasLaunchCue && !(startsWithModel && extracted.length <= 40)) {
      return { accepted: false, reason: "rss_missing_release_cue", canonicalName: "" };
    }
  }

  if (candidate.sourceType === "huggingface" && !candidate.skipPopularityGate) {
    const likes = Number(candidate.likes || 0);
    const downloads = Number(candidate.downloads || 0);
    if (likes < 80 && downloads < 5000) {
      return { accepted: false, reason: "hf_below_notability_threshold", canonicalName: "" };
    }
  }

  if (!candidate.releaseDate || !/^\d{4}-\d{2}-\d{2}$/.test(candidate.releaseDate)) {
    return { accepted: false, reason: "invalid_release_date", canonicalName: "" };
  }

  if (candidate.releaseDate < "2022-11-01") {
    return { accepted: false, reason: "before_tracking_window", canonicalName: "" };
  }

  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (candidate.releaseDate > tomorrow) {
    return { accepted: false, reason: "future_date_rejected", canonicalName: "" };
  }

  let canonicalName =
    candidate.sourceType === "rss"
      ? extractRssCanonicalName(nameStr, orgPattern)
      : cleanDisplayName(nameStr);

  return {
    accepted: true,
    reason: "accepted",
    canonicalName,
  };
}
