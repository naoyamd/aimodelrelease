import assert from "node:assert/strict";
import test from "node:test";
import { crawlGitHubReleases } from "../scripts/crawler/adapters/github.mjs";
import { crawlHuggingFace } from "../scripts/crawler/adapters/huggingface.mjs";
import { crawlOpenRouter } from "../scripts/crawler/adapters/openrouter.mjs";
import { crawlRssFeeds } from "../scripts/crawler/adapters/rss.mjs";
import { localizeCandidate } from "../scripts/crawler/lib/localizer.mjs";
import { mergeModels } from "../scripts/crawler/lib/merger.mjs";
import {
  formatContextWindow,
  toCanonicalKey,
  toIsoDate,
  toLooseModelKey,
} from "../scripts/crawler/lib/normalizer.mjs";
import { evaluateNotability } from "../scripts/crawler/lib/notability-filter.mjs";
import { validateDataset } from "../scripts/crawler/lib/validator.mjs";
import { parseFeedXml } from "../scripts/crawler/lib/xml-parser.mjs";

const NOW = new Date("2026-11-23T12:00:00Z");

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return data;
    },
    async text() {
      return JSON.stringify(data);
    },
  };
}

function textResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return body;
    },
  };
}

test("parseFeedXml parses RSS 2.0 CDATA/entities and Atom entries", () => {
  const rss = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title><![CDATA[Introducing GPT-6.5 &amp; Codex Upgrades]]></title>
        <link>https://openai.com/index/gpt-6-5/</link>
        <pubDate>Tue, 24 Nov 2026 10:00:00 GMT</pubDate>
        <description><![CDATA[<p>Faster <b>multimodal</b> reasoning.</p>]]></description>
      </item>
    </channel></rss>`;

  const atom = `<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title>Claude Opus 6 Release</title>
        <link rel="alternate" href="https://www.anthropic.com/news/claude-opus-6" />
        <updated>2026-11-25T09:00:00Z</updated>
        <summary>Flagship coding &amp; research model.</summary>
      </entry>
    </feed>`;

  const rssItems = parseFeedXml(rss);
  assert.equal(rssItems.length, 1);
  assert.equal(rssItems[0].title, "Introducing GPT-6.5 & Codex Upgrades");
  assert.equal(rssItems[0].link, "https://openai.com/index/gpt-6-5/");
  assert.equal(rssItems[0].summary, "Faster multimodal reasoning.");

  const atomItems = parseFeedXml(atom);
  assert.equal(atomItems.length, 1);
  assert.equal(atomItems[0].title, "Claude Opus 6 Release");
  assert.equal(atomItems[0].link, "https://www.anthropic.com/news/claude-opus-6");
  assert.equal(atomItems[0].summary, "Flagship coding & research model.");
});

test("normalizer strips prefixes/dates and formats context windows", () => {
  assert.equal(toCanonicalKey("openai", "openai/gpt-5.4-2026-03-05"), "openai:gpt-5-4");
  assert.equal(toCanonicalKey("anthropic", "Anthropic: Claude 3.7 Sonnet:beta"), "anthropic:claude-3-7-sonnet");
  assert.equal(toCanonicalKey("glm", "Z.ai: GLM 5.2 (batch)"), "glm:glm-5-2");
  assert.equal(toCanonicalKey("xai", "SpaceXSI: Grok 4.7"), "xai:grok-4-7");
  assert.equal(toCanonicalKey("others", "ByteDance Seed: Seed 2.1 Turbo"), "others:seed-2-1-turbo");
  assert.equal(toCanonicalKey("amazon", "Amazon Ergo"), "amazon:ergo");
  assert.equal(toLooseModelKey("openai", "GPT-6.2 Astra Pro"), "openai:gpt-6-2-astra");
  assert.equal(toLooseModelKey("deepseek", "DeepSeek V4 Pro 0813"), "deepseek:deepseek-v4-pro");
  assert.equal(toLooseModelKey("mistral", "Mistral-Large-4-1T-A52B"), "mistral:mistral-large-4");
  assert.equal(toLooseModelKey("amazon", "Nova Premier 1.0"), "amazon:nova-premier");
  assert.equal(formatContextWindow(1048576), "1M");
  assert.equal(formatContextWindow(128000), "128K");
  assert.equal(formatContextWindow(200000), "200K");
  assert.equal(formatContextWindow(512), null);
  assert.deepEqual(toIsoDate(1735200000), {
    releaseDate: "2024-12-26",
    releaseMonth: "2024-12",
  });
});

test("notability filter accepts landmark models and rejects noise/quantizations", () => {
  const good = evaluateNotability(
    {
      orgId: "openai",
      name: "GPT-6.5",
      releaseDate: "2026-11-20",
      description: "Flagship reasoning and coding upgrade",
      sourceType: "openrouter",
    },
    { now: NOW },
  );
  assert.equal(good.accepted, true);

  for (const notable of [
    { orgId: "openai", name: "gpt-oss-120b", releaseDate: "2026-11-20", sourceType: "openrouter" },
    { orgId: "amazon", name: "Amazon Ergo", releaseDate: "2026-11-20", sourceType: "openrouter" },
    { orgId: "mistral", name: "Pixtral Large", releaseDate: "2026-11-20", sourceType: "openrouter" },
    { orgId: "kimi", name: "Kimi K4", releaseDate: "2026-11-20", sourceType: "openrouter" },
    { orgId: "glm", name: "GLM-5.4", releaseDate: "2026-11-20", sourceType: "openrouter" },
    { orgId: "japan", creator: "PFN", name: "PLaMo 3.0 Prime", releaseDate: "2026-11-20", sourceType: "rss" },
    { orgId: "japan", creator: "Sakana AI", name: "Sakana Namazu Small", releaseDate: "2026-11-20", sourceType: "rss" },
    { orgId: "japan", creator: "Sakana AI", name: "Fugu Ultra v2", releaseDate: "2026-11-20", sourceType: "openrouter" },
    { orgId: "japan", creator: "LLM-jp", name: "LLM-jp-4.1", releaseDate: "2026-11-20", sourceType: "huggingface", likes: 300 },
    { orgId: "others", creator: "Cohere", name: "Command A+", releaseDate: "2026-11-20", sourceType: "openrouter" },
    { orgId: "others", creator: "MiniMax", name: "MiniMax M4", releaseDate: "2026-11-20", sourceType: "openrouter" },
  ]) {
    const res = evaluateNotability(notable, { now: NOW });
    assert.equal(res.accepted, true, `Expected acceptance for ${notable.name}, got ${res.reason}`);
  }

  const noiseCases = [
    { orgId: "meta", name: "Llama-4-Scout-GGUF", releaseDate: "2026-11-20", sourceType: "huggingface", likes: 500 },
    { orgId: "meta", name: "v0.2.0", description: "Llama 4 release tag", releaseDate: "2026-11-20", sourceType: "github" },
    { orgId: "amazon", name: "Ergo-mxfp8", releaseDate: "2026-11-20", sourceType: "huggingface", likes: 500 },
    { orgId: "openai", name: "gpt-4o:free", releaseDate: "2026-11-20", sourceType: "openrouter" },
    { orgId: "openai", name: "GPT-6.2 Astra (batch)", releaseDate: "2026-11-20", sourceType: "openrouter" },
    { orgId: "openai", name: "GPT-5.5 System Card", releaseDate: "2026-11-20", sourceType: "rss" },
    { orgId: "openai", name: "How Cursor uses GPT-5", releaseDate: "2026-11-20", sourceType: "rss" },
    { orgId: "openai", name: "OpenAI Japan", description: "Bringing GPT-4o to Tokyo", releaseDate: "2026-11-20", sourceType: "rss" },
    { orgId: "google", name: "gemma-4-12B-it-qat-w4a16-ct", releaseDate: "2026-11-20", sourceType: "huggingface", likes: 500 },
    { orgId: "others", creator: "Cohere", name: "command-a-plus-05-2026-w4a4", releaseDate: "2026-11-20", sourceType: "huggingface", likes: 500 },
    { orgId: "openai", name: "text-embedding-3-large", releaseDate: "2026-11-20", sourceType: "openrouter" },
    {
      orgId: "openai",
      name: "OpenAI announces new safety board member",
      releaseDate: "2026-11-20",
      sourceType: "rss",
    },
    {
      orgId: "mistral",
      name: "Mistral AI closes Series D funding round",
      releaseDate: "2026-11-20",
      sourceType: "rss",
    },
    {
      orgId: "qwen",
      name: "Qwen4-7B-AWQ",
      releaseDate: "2026-11-20",
      sourceType: "huggingface",
      likes: 900,
    },
  ];

  for (const c of noiseCases) {
    const res = evaluateNotability(c, { now: NOW });
    assert.equal(res.accepted, false, `Expected rejection for ${c.name}, got ${res.reason}`);
  }
});

test("all 4 crawler adapters handle mocked responses and tolerate partial errors", async () => {
  const mockOpenRouter = async () =>
    jsonResponse({
      data: [
        {
          id: "openai/gpt-6.5",
          name: "OpenAI: GPT-6.5",
          created: 1795132800,
          context_length: 1048576,
          description: "Next-gen flagship model",
          architecture: { modality: "text+image->text" },
        },
        {
          id: "openai/gpt-6.5:batch",
          name: "OpenAI: GPT-6.5 (batch)",
          created: 1795132800,
          context_length: 1048576,
        },
        {
          id: "amazon/ergo-1.0",
          name: "Amazon Ergo",
          created: 1795132800,
          context_length: 1048576,
          description: "Open-weights coding MoE model",
          architecture: { modality: "text->text" },
        },
        {
          id: "moonshotai/kimi-k4",
          name: "Moonshot: Kimi K4",
          created: 1795132800,
          context_length: 262144,
          description: "Next-gen MoE model",
          architecture: { modality: "text+image->text" },
        },
        {
          id: "minimax/minimax-m4",
          name: "MiniMax: MiniMax M4",
          created: 1795132800,
          context_length: 1000000,
          description: "Next-gen hybrid agent model",
          architecture: { modality: "text+image->text" },
        },
        {
          id: "some-unknown/model",
          name: "Ignored Org",
          created: 1795132800,
        },
      ],
    });

  const orRes = await crawlOpenRouter({ fetchFn: mockOpenRouter });
  assert.equal(orRes.ok, true);
  assert.equal(orRes.candidates.length, 4);
  assert.equal(orRes.candidates[0].orgId, "openai");
  assert.equal(orRes.candidates[0].name, "GPT-6.5");
  assert.equal(orRes.candidates[1].orgId, "amazon");
  assert.equal(orRes.candidates[1].creator, undefined);
  assert.equal(orRes.candidates[1].name, "Amazon Ergo");
  assert.equal(orRes.candidates[2].orgId, "kimi");
  assert.equal(orRes.candidates[2].creator, undefined);
  assert.equal(orRes.candidates[2].openWeights, true);
  assert.equal(orRes.candidates[2].name, "Kimi K4");
  assert.equal(orRes.candidates[3].orgId, "others");
  assert.equal(orRes.candidates[3].creator, "MiniMax");
  assert.equal(orRes.candidates[3].name, "MiniMax M4");

  const mockRss = async (url) => {
    if (url.includes("anthropic")) return textResponse("Server Error", 500);
    return textResponse(`<rss><channel><item>
      <title>Introducing Gemini 4.5 Pro</title>
      <link>https://deepmind.google/blog/gemini-4-5-pro/</link>
      <pubDate>Fri, 20 Nov 2026 08:00:00 GMT</pubDate>
      <description>New multimodal model.</description>
    </item></channel></rss>`);
  };

  const rssRes = await crawlRssFeeds({
    fetchFn: mockRss,
    feeds: [
      { id: "g", orgId: "google", label: "DeepMind", url: "https://deepmind.google/blog/rss.xml" },
      { id: "a", orgId: "anthropic", label: "Anthropic", url: "https://anthropic.test/rss.xml" },
    ],
  });
  assert.equal(rssRes.ok, true);
  assert.equal(rssRes.candidates.length, 1);
  assert.ok(rssRes.error.includes("HTTP 500"));

  const mockHf = async (url) => {
    if (String(url).includes("author=pfnet")) {
      return jsonResponse([
        {
          id: "pfnet/PLaMo-4-Base",
          createdAt: "2026-11-22T00:00:00.000Z",
          likes: 600,
          downloads: 12000,
          pipeline_tag: "text-generation",
          tags: ["japanese", "apache-2.0"],
        },
      ]);
    }
    return jsonResponse([
      {
        id: "deepseek-ai/DeepSeek-R2",
        createdAt: "2026-11-21T00:00:00.000Z",
        likes: 1200,
        downloads: 50000,
        pipeline_tag: "text-generation",
        tags: ["reasoning", "mit"],
      },
    ]);
  };

  const hfRes = await crawlHuggingFace({
    fetchFn: mockHf,
    orgs: [
      { author: "deepseek-ai", orgId: "deepseek" },
      { author: "pfnet", orgId: "japan", creator: "PFN" },
    ],
  });
  assert.equal(hfRes.ok, true);
  assert.equal(hfRes.candidates[0].name, "DeepSeek-R2");
  assert.equal(hfRes.candidates[1].orgId, "japan");
  assert.equal(hfRes.candidates[1].creator, "PFN");
  assert.equal(hfRes.candidates[1].name, "PLaMo-4-Base");

  const mockGh = async () =>
    jsonResponse([
      {
        tag_name: "v4.5",
        name: "Qwen 4.5 Release",
        published_at: "2026-11-22T00:00:00Z",
        html_url: "https://github.com/QwenLM/Qwen3/releases/tag/v4.5",
        body: "Open weights release",
      },
    ]);

  const ghRes = await crawlGitHubReleases({
    fetchFn: mockGh,
    repos: [{ repo: "QwenLM/Qwen3", orgId: "qwen" }],
    token: "",
  });
  assert.equal(ghRes.ok, true);
  assert.equal(ghRes.candidates[0].name, "Qwen 4.5 Release");
});

test("localizer and merger deduplicate curated/aliases and append new notable discoveries", async () => {
  const orgs = [
    {
      id: "openai",
      order: 1,
      name: { ja: "OpenAI", zh: "OpenAI", en: "OpenAI" },
      website: "https://openai.com/news/",
    },
    {
      id: "deepseek",
      order: 2,
      name: { ja: "DeepSeek", zh: "DeepSeek", en: "DeepSeek" },
      website: "https://www.deepseek.com/",
    },
  ];

  const curatedModels = [
    {
      id: "openai-gpt-5",
      orgId: "openai",
      name: "GPT-5",
      releaseDate: "2025-08-07",
      releaseMonth: "2025-08",
      tier: "flagship",
      categories: ["flagship", "reasoning"],
      openWeights: false,
      contextWindow: "400K",
      summary: { ja: "curated ja", zh: "curated zh", en: "curated en" },
      highlights: { ja: ["a"], zh: ["b"], en: ["c"] },
      officialUrl: "https://openai.com/index/introducing-gpt-5/",
      source: "curated",
      aliases: ["gpt-5", "gpt-5-mini"],
    },
  ];

  const localized = await localizeCandidate(
    {
      orgId: "deepseek",
      name: "DeepSeek-R2",
      releaseDate: "2026-11-21",
      tier: "flagship",
      categories: ["flagship", "reasoning", "open-weights"],
      openWeights: true,
      contextWindow: "512K",
      description: "Next-gen RL reasoning open weights",
    },
    orgs[1],
  );
  assert.ok(localized.summary.ja.length > 5);
  assert.ok(localized.summary.zh.length > 5);
  assert.ok(localized.summary.en.length > 5);

  const merged = await mergeModels({
    curatedModels,
    existingCrawledModels: [],
    orgs,
    now: NOW,
    incomingCandidates: [
      // Duplicate of curated alias -> must NOT duplicate or overwrite curated
      {
        orgId: "openai",
        name: "gpt-5-mini",
        releaseDate: "2025-08-08",
        sourceType: "openrouter",
        officialUrl: "https://openrouter.ai/models/openai/gpt-5-mini",
      },
      // Same new model reported by two sources -> must collapse to 1 record with RSS URL priority
      {
        orgId: "deepseek",
        name: "DeepSeek-R2",
        releaseDate: "2026-11-21",
        contextTokens: 524288,
        openWeights: true,
        sourceType: "openrouter",
        officialUrl: "https://openrouter.ai/models/deepseek/deepseek-r2",
        discoveredFrom: "OpenRouter API",
      },
      {
        orgId: "deepseek",
        name: "Introducing DeepSeek-R2",
        releaseDate: "2026-11-21",
        sourceType: "rss",
        officialUrl: "https://www.deepseek.com/news/r2",
        discoveredFrom: "Official RSS",
      },
    ],
  });

  assert.equal(merged.addedModels.length, 1);
  assert.equal(merged.mergedModels.length, 2);
  assert.equal(merged.mergedModels[0].name, "DeepSeek-R2");
  assert.equal(merged.mergedModels[0].officialUrl, "https://www.deepseek.com/news/r2");
  assert.equal(merged.mergedModels[0].contextWindow, "512K");
  assert.equal(merged.mergedModels[1].summary.ja, "curated ja");

  assert.equal(validateDataset({ orgs, models: merged.mergedModels }), true);
});

test("merger deduplicates GPT Pro/batch/RSS variants, Z.ai/SpaceXSI prefixes, and sanitizes dirty existing crawled records", async () => {
  const orgs = [
    { id: "openai", order: 1, name: { ja: "OpenAI", zh: "OpenAI", en: "OpenAI" }, website: "https://openai.com/news/" },
    { id: "glm", order: 2, name: { ja: "Z.ai (GLM)", zh: "智谱 Z.ai (GLM)", en: "Z.ai (GLM)" }, website: "https://z.ai/" },
    { id: "xai", order: 3, name: { ja: "xAI", zh: "xAI", en: "xAI" }, website: "https://x.ai/news" },
    { id: "amazon", order: 4, name: { ja: "Amazon (AWS)", zh: "Amazon (AWS)", en: "Amazon (AWS)" }, website: "https://aws.amazon.com/ai/" },
    { id: "japan", order: 5, name: { ja: "日本発 AI (Japan)", zh: "日本自研 AI (Japan)", en: "Japan Labs" }, website: "https://llm-jp.nii.ac.jp/" },
  ];

  const curatedModels = [
    {
      id: "openai-gpt-6-2",
      orgId: "openai",
      name: "GPT-6.2 (Astra & Sol)",
      releaseDate: "2026-11-17",
      releaseMonth: "2026-11",
      tier: "flagship",
      categories: ["flagship", "reasoning"],
      openWeights: false,
      contextWindow: "1M",
      summary: { ja: "ja", zh: "zh", en: "en" },
      highlights: { ja: ["a"], zh: ["b"], en: ["c"] },
      officialUrl: "https://openai.com/news/",
      source: "curated",
      aliases: ["gpt-6.2", "gpt-6.2-astra", "gpt-6.2-sol"],
    },
    {
      id: "glm-5-2",
      orgId: "glm",
      name: "GLM-5.2",
      releaseDate: "2026-06-16",
      releaseMonth: "2026-06",
      tier: "flagship",
      categories: ["flagship", "open-weights"],
      openWeights: true,
      contextWindow: "200K",
      summary: { ja: "ja", zh: "zh", en: "en" },
      highlights: { ja: ["a"], zh: ["b"], en: ["c"] },
      officialUrl: "https://z.ai/",
      source: "curated",
      aliases: ["glm-5.2"],
    },
  ];

  const dirtyExisting = [
    {
      id: "openai-gpt-6-2-astra-batch",
      orgId: "openai",
      name: "GPT-6.2 Astra (batch)",
      releaseDate: "2026-11-17",
      releaseMonth: "2026-11",
      tier: "flagship",
      categories: ["flagship"],
      openWeights: false,
      contextWindow: "1M",
      summary: { ja: "ja", zh: "zh", en: "en" },
      highlights: { ja: ["a"], zh: ["b"], en: ["c"] },
      officialUrl: "https://openrouter.ai/models/openai/gpt-6.2-astra:batch",
      source: "crawled",
      discoveredFrom: "OpenRouter API",
    },
    {
      id: "glm-z-ai-glm-5-2",
      orgId: "glm",
      name: "Z.ai: GLM 5.2",
      releaseDate: "2026-06-16",
      releaseMonth: "2026-06",
      tier: "flagship",
      categories: ["flagship"],
      openWeights: true,
      contextWindow: "200K",
      summary: { ja: "ja", zh: "zh", en: "en" },
      highlights: { ja: ["a"], zh: ["b"], en: ["c"] },
      officialUrl: "https://openrouter.ai/models/z-ai/glm-5.2",
      source: "crawled",
      discoveredFrom: "OpenRouter API",
    },
  ];

  const merged = await mergeModels({
    curatedModels,
    existingCrawledModels: dirtyExisting,
    orgs,
    now: new Date("2026-12-03T12:00:00Z"),
    incomingCandidates: [
      // All of these MUST be deduplicated against curated GPT-6.2
      { orgId: "openai", name: "GPT-6.2 Astra Pro", releaseDate: "2026-11-17", sourceType: "openrouter", officialUrl: "https://openrouter.ai/models/openai/gpt-6.2-astra-pro" },
      { orgId: "openai", name: "GPT-6.2 Astra and Sol", releaseDate: "2026-11-17", sourceType: "rss", officialUrl: "https://openai.com/index/gpt-6-2" },
      { orgId: "openai", name: "GPT-6.2 System Card", releaseDate: "2026-11-17", sourceType: "rss", officialUrl: "https://openai.com/index/gpt-6-2-card" },
      // Simultaneous base + Pro for a NEW crawled model -> must collapse to single "GPT-6.1 Terra"
      { orgId: "openai", name: "GPT-6.1 Terra Pro", releaseDate: "2026-10-26", sourceType: "openrouter", officialUrl: "https://openrouter.ai/models/openai/gpt-6.1-terra-pro", discoveredFrom: "OpenRouter API" },
      { orgId: "openai", name: "GPT-6.1 Terra", releaseDate: "2026-10-26", sourceType: "openrouter", officialUrl: "https://openrouter.ai/models/openai/gpt-6.1-terra", discoveredFrom: "OpenRouter API" },
      { orgId: "openai", name: "Introducing GPT-6.1 Terra", releaseDate: "2026-10-26", sourceType: "rss", officialUrl: "https://openai.com/index/gpt-6-1-terra", discoveredFrom: "OpenAI News RSS" },
      // SpaceXSI prefix normalization
      { orgId: "xai", name: "SpaceXSI: Grok 4.5", releaseDate: "2026-07-08", sourceType: "openrouter", officialUrl: "https://openrouter.ai/models/x-ai/grok-4.5" },
      // Sakana AI Japan tracking
      { orgId: "japan", creator: "Sakana AI", name: "Sakana Namazu 2", releaseDate: "2026-12-01", sourceType: "rss", officialUrl: "https://sakana.ai/namazu-2/" },
    ],
  });

  // Dirty existing records were purged, duplicates collapsed, only 3 genuine new models added
  assert.equal(merged.crawledModels.length, 3);
  const names = merged.crawledModels.map((m) => m.name).sort();
  assert.deepEqual(names, ["GPT-6.1 Terra", "Grok 4.5", "Sakana Namazu 2"]);
  const terra = merged.crawledModels.find((m) => m.name === "GPT-6.1 Terra");
  assert.equal(terra.officialUrl, "https://openai.com/index/gpt-6-1-terra");
  assert.equal(terra.discoveredFrom, "OpenRouter API, OpenAI News RSS");
  assert.equal(validateDataset({ orgs, models: merged.mergedModels }), true);
});

test("validator rejects malformed dataset entries", () => {
  const orgs = [{ id: "openai", name: { ja: "OpenAI", zh: "OpenAI", en: "OpenAI" } }];
  assert.throws(() =>
    validateDataset({
      orgs,
      models: [
        {
          id: "bad-1",
          orgId: "unknown-org",
          name: "Bad Model",
          releaseDate: "2026-13-45",
          releaseMonth: "2026-12",
          tier: "weird",
          categories: [],
          openWeights: "yes",
          summary: { ja: "ok", zh: "", en: "ok" },
          highlights: { ja: ["x"], zh: [], en: ["z"] },
          officialUrl: "http://insecure.example.com",
        },
      ],
    }),
  );
});
