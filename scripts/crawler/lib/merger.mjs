import { evaluateNotability, extractMentionedModels } from "./notability-filter.mjs";
import { cleanDisplayName, inferMetadata, toCanonicalKey, toLooseModelKey } from "./normalizer.mjs";
import { localizeCandidate } from "./localizer.mjs";

const SOURCE_URL_PRIORITY = {
  rss: 4,
  github: 3,
  huggingface: 2,
  openrouter: 1,
};

const LOOSE_MATCH_WINDOW_DAYS = 35;

function makeUniqueId(baseSlug, usedIds) {
  let slug = baseSlug.replace(/:/g, "-");
  if (!usedIds.has(slug)) {
    usedIds.add(slug);
    return slug;
  }
  let idx = 2;
  while (usedIds.has(`${slug}-${idx}`)) {
    idx += 1;
  }
  const unique = `${slug}-${idx}`;
  usedIds.add(unique);
  return unique;
}

function daysBetween(dateA, dateB) {
  if (!dateA || !dateB) return Number.POSITIVE_INFINITY;
  const tA = Date.parse(`${dateA}T00:00:00Z`);
  const tB = Date.parse(`${dateB}T00:00:00Z`);
  if (!Number.isFinite(tA) || !Number.isFinite(tB)) return Number.POSITIVE_INFINITY;
  return Math.abs(tA - tB) / (24 * 60 * 60 * 1000);
}

function mergeDiscoveredFrom(...values) {
  const parts = [];
  for (const val of values) {
    if (!val) continue;
    for (const seg of String(val).split(/\s*,\s*/)) {
      const trimmed = seg.trim();
      if (trimmed) parts.push(trimmed);
    }
  }
  return Array.from(new Set(parts)).join(", ");
}

function inferSourceType(model) {
  if (model.sourceType) return model.sourceType;
  const from = String(model.discoveredFrom || "").toLowerCase();
  if (from.includes("rss") || from.includes("feed")) return "rss";
  if (from.includes("github")) return "github";
  if (from.includes("hugging face") || from.includes("huggingface")) return "huggingface";
  if (from.includes("openrouter")) return "openrouter";
  return "openrouter";
}

/**
 * Lower score = cleaner, more canonical base display name.
 */
function nameVariantPenalty(orgId, name) {
  const s = String(name || "");
  let penalty = 0;
  if (/\((?:batch|free|beta|preview|0\d{3}|1\d{3}|\d{2}-\d{4})\)/i.test(s)) penalty += 30;
  if (/\b(?:preview|custom tools|assistant|original|exp|experimental)\b/i.test(s)) penalty += 20;
  if (orgId === "openai" && /\bgpt-[456].*\bpro\b/i.test(s)) penalty += 25;
  if (/[-_\s](?:\d{4}|(?:0[1-9]|1[0-2])-202\d)$/.test(s)) penalty += 15;
  if (/\b\d+(?:\.\d+)?[bm]\b/i.test(s)) penalty += 10;
  if (/-it\b|-instruct\b|-chat\b|-base\b/i.test(s)) penalty += 10;
  return penalty * 1000 + s.length;
}

/**
 * Deduplicate and merge curated models, existing crawled models, and new candidate detections.
 */
export async function mergeModels({
  curatedModels = [],
  existingCrawledModels = [],
  incomingCandidates = [],
  orgs = [],
  now = new Date(),
  fetchFn = null,
}) {
  const orgMap = new Map(orgs.map((o) => [o.id, o]));
  const orgOrderMap = new Map(orgs.map((o, idx) => [o.id, o.order ?? idx + 1]));

  const knownKeys = new Set();
  const knownLooseDates = new Map();
  const usedIds = new Set();

  const addLooseDate = (looseKey, releaseDate) => {
    if (!looseKey || !releaseDate) return;
    if (!knownLooseDates.has(looseKey)) {
      knownLooseDates.set(looseKey, []);
    }
    knownLooseDates.get(looseKey).push(releaseDate);
  };

  const hasLooseMatchNear = (looseKey, releaseDate, windowDays = LOOSE_MATCH_WINDOW_DAYS) => {
    const dates = knownLooseDates.get(looseKey);
    if (!dates || dates.length === 0) return false;
    return dates.some((d) => daysBetween(d, releaseDate) <= windowDays);
  };

  const registerModelKeys = (model) => {
    if (model.id) usedIds.add(model.id);
    const exact = toCanonicalKey(model.orgId, model.name);
    knownKeys.add(exact);
    addLooseDate(toLooseModelKey(model.orgId, model.name), model.releaseDate);

    if (Array.isArray(model.aliases)) {
      for (const alias of model.aliases) {
        knownKeys.add(toCanonicalKey(model.orgId, alias));
        addLooseDate(toLooseModelKey(model.orgId, alias), model.releaseDate);
      }
    }
  };

  const isAlreadyKnown = (orgId, displayName, rawName, releaseDate, sourceType = "") => {
    const key = toCanonicalKey(orgId, displayName);
    const altKey = toCanonicalKey(orgId, rawName);
    if (knownKeys.has(key) || knownKeys.has(altKey)) return true;

    const looseKey = toLooseModelKey(orgId, displayName);
    const altLooseKey = toLooseModelKey(orgId, rawName);
    if (
      hasLooseMatchNear(looseKey, releaseDate) ||
      hasLooseMatchNear(altLooseKey, releaseDate)
    ) {
      return true;
    }

    // For RSS or compound announcement titles (e.g. "GPT-6.2 Astra and Sol",
    // "Claude 3.7 Sonnet and Claude Code"), if EVERY mentioned model is already covered
    // by known entries (exact or within the loose date window), skip as a duplicate.
    const isCompoundTitle =
      sourceType === "rss" || /\s(?:and|&)\s/i.test(String(rawName || ""));
    if (isCompoundTitle) {
      const mentioned = extractMentionedModels(orgId, rawName);
      if (mentioned.length > 0) {
        const allCovered = mentioned.every((mName) => {
          const mExact = toCanonicalKey(orgId, mName);
          if (knownKeys.has(mExact)) return true;
          const mLoose = toLooseModelKey(orgId, mName);
          return hasLooseMatchNear(mLoose, releaseDate);
        });
        if (allCovered) return true;
      }
    }

    return false;
  };

  for (const m of curatedModels) {
    registerModelKeys(m);
  }

  // Re-sanitize existing crawled models (migrating orgs, stripping newly blocked noise & duplicates)
  const normalizedExisting = existingCrawledModels
    .map((m) => {
      // Migrate legacy Amazon entries from "others" to dedicated "amazon" org if present
      let orgId = m.orgId;
      let creator = m.creator;
      if (orgId === "others" && creator === "Amazon" && orgMap.has("amazon")) {
        orgId = "amazon";
        creator = undefined;
      }
      return {
        ...m,
        orgId,
        ...(creator ? { creator } : {}),
        _cleanedName: cleanDisplayName(m.name),
      };
    })
    .sort((a, b) => {
      const pDiff =
        nameVariantPenalty(a.orgId, a._cleanedName) - nameVariantPenalty(b.orgId, b._cleanedName);
      if (pDiff !== 0) return pDiff;
      return String(a.releaseDate || "").localeCompare(String(b.releaseDate || ""));
    });

  const sanitizedExistingCrawled = [];
  for (const item of normalizedExisting) {
    const { _cleanedName, ...m } = item;
    if (!orgMap.has(m.orgId)) continue;

    const sourceType = inferSourceType(m);
    const verdict = evaluateNotability(
      {
        orgId: m.orgId,
        name: _cleanedName || m.name,
        releaseDate: m.releaseDate,
        description: "",
        sourceType,
        skipPopularityGate: true,
      },
      { now },
    );
    if (!verdict.accepted) continue;

    const finalName = verdict.canonicalName || _cleanedName || m.name;
    if (isAlreadyKnown(m.orgId, finalName, m.name, m.releaseDate, sourceType)) continue;

    const cleanedRecord = {
      ...m,
      name: finalName,
      discoveredFrom: mergeDiscoveredFrom(m.discoveredFrom) || m.discoveredFrom || "crawler",
      aliases: Array.from(new Set([...(m.aliases || []), finalName.toLowerCase()])),
    };
    if (!cleanedRecord.creator) {
      delete cleanedRecord.creator;
    }

    registerModelKeys(cleanedRecord);
    sanitizedExistingCrawled.push(cleanedRecord);
  }

  // Group and deduplicate incoming candidates that pass notability filter
  const pendingCandidates = [];
  let skippedCount = 0;

  for (const raw of incomingCandidates) {
    const verdict = evaluateNotability(raw, { now });
    if (!verdict.accepted) {
      skippedCount += 1;
      continue;
    }

    const displayName = verdict.canonicalName || raw.name;
    if (isAlreadyKnown(raw.orgId, displayName, raw.name, raw.releaseDate, raw.sourceType)) {
      skippedCount += 1;
      continue;
    }

    const key = toCanonicalKey(raw.orgId, displayName);
    const looseKey = toLooseModelKey(raw.orgId, displayName);

    const existingIdx = pendingCandidates.findIndex(
      (c) =>
        c.canonicalKey === key ||
        (c.looseKey === looseKey &&
          daysBetween(c.releaseDate, raw.releaseDate) <= LOOSE_MATCH_WINDOW_DAYS),
    );

    if (existingIdx === -1) {
      pendingCandidates.push({
        ...raw,
        name: displayName,
        canonicalKey: key,
        looseKey,
        discoveredFrom: mergeDiscoveredFrom(raw.discoveredFrom),
      });
    } else {
      // Merge attributes from multiple adapters or simultaneous variants
      const existing = pendingCandidates[existingIdx];
      const incomingPriority = SOURCE_URL_PRIORITY[raw.sourceType] || 0;
      const existingPriority = SOURCE_URL_PRIORITY[existing.sourceType] || 0;
      const bestUrl =
        incomingPriority > existingPriority && raw.officialUrl
          ? raw.officialUrl
          : existing.officialUrl || raw.officialUrl;

      const preferIncomingName =
        nameVariantPenalty(raw.orgId, displayName) <
        nameVariantPenalty(existing.orgId, existing.name);
      const bestName = preferIncomingName ? displayName : existing.name;
      const bestKey = toCanonicalKey(existing.orgId, bestName);

      pendingCandidates[existingIdx] = {
        ...existing,
        ...(existing.creator || raw.creator ? { creator: existing.creator || raw.creator } : {}),
        name: bestName,
        canonicalKey: bestKey,
        looseKey: toLooseModelKey(existing.orgId, bestName),
        officialUrl: bestUrl,
        sourceType: incomingPriority > existingPriority ? raw.sourceType : existing.sourceType,
        contextTokens:
          Math.max(Number(existing.contextTokens || 0), Number(raw.contextTokens || 0)) || null,
        openWeights: Boolean(existing.openWeights || raw.openWeights),
        description:
          (existing.description || "").length >= (raw.description || "").length
            ? existing.description
            : raw.description,
        releaseDate:
          raw.releaseDate < existing.releaseDate ? raw.releaseDate : existing.releaseDate,
        discoveredFrom: mergeDiscoveredFrom(existing.discoveredFrom, raw.discoveredFrom),
      };
    }
  }

  // Second pass: collapse any pending candidates whose looseKey & releaseDate now overlap
  // (e.g. after RSS pulls a GA candidate's date earlier to match an OpenRouter Preview candidate)
  const consolidatedCandidates = [];
  for (const cand of pendingCandidates) {
    const matchIdx = consolidatedCandidates.findIndex(
      (c) =>
        c.canonicalKey === cand.canonicalKey ||
        (c.looseKey === cand.looseKey &&
          daysBetween(c.releaseDate, cand.releaseDate) <= LOOSE_MATCH_WINDOW_DAYS),
    );
    if (matchIdx === -1) {
      consolidatedCandidates.push(cand);
    } else {
      const existing = consolidatedCandidates[matchIdx];
      const incomingPriority = SOURCE_URL_PRIORITY[cand.sourceType] || 0;
      const existingPriority = SOURCE_URL_PRIORITY[existing.sourceType] || 0;
      const bestUrl =
        incomingPriority > existingPriority && cand.officialUrl
          ? cand.officialUrl
          : existing.officialUrl || cand.officialUrl;
      const preferIncomingName =
        nameVariantPenalty(cand.orgId, cand.name) <
        nameVariantPenalty(existing.orgId, existing.name);
      const bestName = preferIncomingName ? cand.name : existing.name;
      consolidatedCandidates[matchIdx] = {
        ...existing,
        ...(existing.creator || cand.creator ? { creator: existing.creator || cand.creator } : {}),
        name: bestName,
        canonicalKey: toCanonicalKey(existing.orgId, bestName),
        looseKey: toLooseModelKey(existing.orgId, bestName),
        officialUrl: bestUrl,
        sourceType: incomingPriority > existingPriority ? cand.sourceType : existing.sourceType,
        contextTokens:
          Math.max(Number(existing.contextTokens || 0), Number(cand.contextTokens || 0)) || null,
        openWeights: Boolean(existing.openWeights || cand.openWeights),
        description:
          (existing.description || "").length >= (cand.description || "").length
            ? existing.description
            : cand.description,
        releaseDate:
          cand.releaseDate < existing.releaseDate ? cand.releaseDate : existing.releaseDate,
        discoveredFrom: mergeDiscoveredFrom(existing.discoveredFrom, cand.discoveredFrom),
      };
    }
  }

  const addedModels = [];
  for (const cand of consolidatedCandidates) {
    const meta = inferMetadata({
      orgId: cand.orgId,
      name: cand.name,
      description: cand.description,
      modality: cand.modality,
      openWeights: cand.openWeights,
      contextTokens: cand.contextTokens,
    });

    const enriched = {
      ...cand,
      ...meta,
      releaseMonth: cand.releaseDate.slice(0, 7),
    };

    const localized = await localizeCandidate(enriched, orgMap.get(cand.orgId), { fetchFn });

    const record = {
      id: makeUniqueId(cand.canonicalKey, usedIds),
      orgId: cand.orgId,
      ...(cand.creator ? { creator: cand.creator } : {}),
      name: cand.name,
      releaseDate: cand.releaseDate,
      releaseMonth: cand.releaseDate.slice(0, 7),
      tier: meta.tier,
      categories: meta.categories,
      openWeights: meta.openWeights,
      contextWindow: meta.contextWindow,
      summary: localized.summary,
      highlights: localized.highlights,
      officialUrl: cand.officialUrl?.startsWith("https://")
        ? cand.officialUrl
        : orgMap.get(cand.orgId)?.website || "https://openrouter.ai/models",
      source: "crawled",
      discoveredFrom: cand.discoveredFrom || cand.sourceType || "crawler",
      aliases: [cand.name.toLowerCase()],
    };

    registerModelKeys(record);
    addedModels.push(record);
  }

  const crawledModels = [...sanitizedExistingCrawled, ...addedModels];
  const mergedModels = [...curatedModels, ...crawledModels].sort((a, b) => {
    const dateDiff = b.releaseDate.localeCompare(a.releaseDate);
    if (dateDiff !== 0) return dateDiff;
    const orderDiff = (orgOrderMap.get(a.orgId) ?? 99) - (orgOrderMap.get(b.orgId) ?? 99);
    if (orderDiff !== 0) return orderDiff;
    return a.name.localeCompare(b.name);
  });

  return {
    crawledModels,
    mergedModels,
    addedModels,
    skippedCount,
  };
}
