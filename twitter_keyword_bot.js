require("dotenv").config();
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
let cookieLoadLogged = false;

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const part = argv[i];
    if (!part.startsWith("--")) continue;
    const key = part.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

function readConfig(filePath) {
  if (!fs.existsSync(filePath)) return {};
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function loadCookiesFromFile(filePath) {
  if (!filePath) return [];
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`cookies-file not found: ${resolved}`);
  }
  const raw = JSON.parse(fs.readFileSync(resolved, "utf8"));
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.cookies) ? raw.cookies : [];
  if (!Array.isArray(list) || list.length === 0) return [];

  return list
    .map((c) => {
      const domain = c.domain || ".x.com";
      const pathValue = c.path || "/";
      const expires =
        typeof c.expires === "number"
          ? c.expires
          : typeof c.expirationDate === "number"
            ? c.expirationDate
            : -1;
      return {
        name: c.name,
        value: c.value,
        domain,
        path: pathValue,
        expires,
        httpOnly: Boolean(c.httpOnly),
        secure: c.secure !== false,
        sameSite: c.sameSite === "Strict" || c.sameSite === "Lax" ? c.sameSite : "None"
      };
    })
    .filter((c) => c.name && c.value);
}

function toIsoUtc(input) {
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) throw new Error(`Could not parse datetime: ${input}`);
  return d.toISOString();
}

function computeWindow(anchorTime, durationHours) {
  const end = new Date(anchorTime);
  const hours = Number(durationHours);
  if (!Number.isFinite(hours) || hours <= 0) {
    throw new Error("duration-hours must be a positive number");
  }
  const start = new Date(end.getTime() - hours * 60 * 60 * 1000);
  return { startTime: start.toISOString(), endTime: end.toISOString() };
}

function toDateOnly(iso) {
  return iso.slice(0, 10);
}

function addDays(isoOrDate, days) {
  const d = new Date(isoOrDate);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

function normalizeKeywords(rawKeywords) {
  const list = String(rawKeywords || "")
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean);
  if (list.length === 0) throw new Error("keywords is required");
  return list;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildMatchers(keywords) {
  return keywords.map((keyword) => {
    const singleWord = /^[A-Za-z0-9_]+$/.test(keyword);
    const pattern = singleWord
      ? new RegExp(`\\b${escapeRegExp(keyword)}\\b`, "gi")
      : new RegExp(escapeRegExp(keyword), "gi");
    return { keyword, pattern };
  });
}

function countOccurrences(text, regex) {
  let count = 0;
  for (;;) {
    const m = regex.exec(text);
    if (!m) break;
    count += 1;
    if (m[0].length === 0) regex.lastIndex += 1;
  }
  regex.lastIndex = 0;
  return count;
}

function initCountMap(keywords) {
  const map = {};
  for (const k of keywords) map[k] = 0;
  return map;
}

function trimTo280(text) {
  if (text.length <= 280) return text;
  return `${text.slice(0, 277)}...`;
}

function buildPostText({ keywords, durationHours, result }) {
  const primaryKeyword = keywords[0] || "Milady";
  const saidCount = result.keyword_totals?.[primaryKeyword] || 0;
  const topUser = result.leaderboard?.top_overall?.[0]?.username || "No one";
  const lines = [
    "Milady Stats Of the DAY",
    "",
    `${primaryKeyword} Was Said ${saidCount} times`,
    `The Person Who said ${primaryKeyword} is ${topUser}`,
    `Congrats ${topUser},`,
    "",
    primaryKeyword
  ];
  const _ = durationHours;
  void _;
  return trimTo280(lines.join("\n"));
}

async function maybeLoadCookies(context, cookiesFile) {
  if (!cookiesFile) return;
  const cookies = loadCookiesFromFile(cookiesFile);
  if (cookies.length === 0) return;
  await context.addCookies(cookies);
  if (!cookieLoadLogged) {
    console.log(`Loaded ${cookies.length} cookies from ${cookiesFile}`);
    cookieLoadLogged = true;
  }
}

async function postViaPlaywright({
  text,
  headless,
  userDataDir,
  browserChannel,
  cookiesFile
}) {
  const profileDir = path.resolve(userDataDir);
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: browserChannel || "chrome",
    headless: Boolean(headless),
    viewport: { width: 1366, height: 900 },
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
  });
  const page = context.pages()[0] || (await context.newPage());
  try {
    await maybeLoadCookies(context, cookiesFile);
    await page.goto("https://x.com/home", { waitUntil: "domcontentloaded", timeout: 120000 });
    if (await isLoginRequired(page)) {
      throw new Error("Not logged in for Playwright posting. Refresh cookies/profile.");
    }
    const newPostButtons = [
      "[data-testid='SideNav_NewTweet_Button']",
      "[data-testid='SideNav_NewTweet_Button_Mobile']",
      "a[href='/compose/post']",
      "a[href='/compose/tweet']"
    ];
    for (const selector of newPostButtons) {
      const btn = page.locator(selector).first();
      if (await btn.count()) {
        await btn.click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(800);
        break;
      }
    }

    const editorSelectors = [
      "[data-testid='tweetTextarea_0']",
      "div[role='dialog'] [data-testid='tweetTextarea_0']",
      "div[aria-label='Post text']",
      "div[aria-label='Tweet text']",
      "div[role='textbox'][contenteditable='true']"
    ];

    let editor = null;
    for (let i = 0; i < 8 && !editor; i += 1) {
      for (const selector of editorSelectors) {
        const loc = page.locator(selector).first();
        if (await loc.count()) {
          editor = loc;
          break;
        }
      }
      if (!editor) {
        // Fallback: go directly to compose page and retry selectors.
        if (i === 3) {
          await page.goto("https://x.com/compose/post", {
            waitUntil: "domcontentloaded",
            timeout: 120000
          }).catch(() => {});
        }
        await page.waitForTimeout(700);
      }
    }
    if (!editor) throw new Error("Could not find post composer textbox.");

    await editor.click({ timeout: 10000 });
    await page.keyboard.press("Control+A").catch(() => {});
    await page.keyboard.type(text, { delay: 8 });

    const postSelectors = [
      "[data-testid='tweetButtonInline']",
      "[data-testid='tweetButton']",
      "div[data-testid='tweetButtonInline']",
      "div[role='dialog'] [data-testid='tweetButtonInline']"
    ];
    let clicked = false;
    for (const selector of postSelectors) {
      const btn = page.locator(selector).first();
      if (await btn.count()) {
        const disabled = await btn.getAttribute("aria-disabled");
        if (disabled === "true") continue;
        await btn.click({ timeout: 10000 });
        clicked = true;
        break;
      }
    }
    if (!clicked) throw new Error("Could not click Post button.");

    await page.waitForTimeout(4000);
    return true;
  } finally {
    await context.close();
  }
}

function buildSearchQuery({ keywords, lang, startTime, endTime, quoted, useDate }) {
  const term = quoted ? keywords.map((w) => `"${w}"`).join(" OR ") : keywords.join(" OR ");
  let q = `(${term})`;
  if (useDate) {
    const untilExclusive = addDays(endTime, 1);
    q += ` since:${toDateOnly(startTime)} until:${toDateOnly(untilExclusive)}`;
  }
  if (lang) q += ` lang:${lang}`;
  return q;
}

function buildSearchUrl(query, mode) {
  const f = mode === "live" ? "&f=live" : "";
  return `https://x.com/search?q=${encodeURIComponent(query)}&src=typed_query${f}`;
}

function buildSearchCandidates({ keywords, lang, startTime, endTime }) {
  const candidates = [
    { query: buildSearchQuery({ keywords, lang, startTime, endTime, quoted: true, useDate: true }), mode: "live" },
    { query: buildSearchQuery({ keywords, lang, startTime, endTime, quoted: true, useDate: true }), mode: "top" },
    { query: buildSearchQuery({ keywords, lang, startTime, endTime, quoted: false, useDate: true }), mode: "live" },
    { query: buildSearchQuery({ keywords, lang, startTime, endTime, quoted: false, useDate: true }), mode: "top" },
    { query: buildSearchQuery({ keywords, lang, startTime, endTime, quoted: true, useDate: false }), mode: "live" },
    { query: buildSearchQuery({ keywords, lang, startTime, endTime, quoted: true, useDate: false }), mode: "top" }
  ];

  const seen = new Set();
  const urls = [];
  for (const c of candidates) {
    const url = buildSearchUrl(c.query, c.mode);
    if (!seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  }
  return urls;
}

async function extractTweets(page) {
  return page.$$eval("article", (articles) =>
    articles.map((article) => {
      const timeEl = article.querySelector("time");
      const permalink = timeEl ? timeEl.closest("a") : null;
      const statusLink = permalink || article.querySelector('a[href*="/status/"]');
      const href = statusLink ? statusLink.getAttribute("href") || "" : "";
      const idMatch = href.match(/status\/(\d+)/);
      const id = idMatch ? idMatch[1] : null;
      const userMatch = href.match(/^\/([^/]+)\/status\/\d+/);
      const username = userMatch ? userMatch[1] : null;

      const textNode = article.querySelector('[data-testid="tweetText"]');
      const text = (textNode ? textNode.innerText : article.innerText || "").trim();

      const datetime = timeEl ? timeEl.getAttribute("datetime") : null;

      return { id, username, text, datetime };
    })
  );
}

async function ensureSearchLoaded(page, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const hasArticle = (await page.locator("article").count()) > 0;
    if (hasArticle) return;
    await page.waitForTimeout(800);
  }
}

async function clickRetryIfPresent(page) {
  const retrySelectors = [
    "button:has-text('Retry')",
    "button:has-text('Try again')",
    "button:has-text('Reload')",
    "div[role='button']:has-text('Retry')",
    "div[role='button']:has-text('Try again')"
  ];
  for (const selector of retrySelectors) {
    const el = page.locator(selector).first();
    if (await el.count()) {
      await el.click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(1500);
      return true;
    }
  }
  return false;
}

async function isLoginRequired(page) {
  const url = page.url();
  const onLoginPage =
    url.includes("/i/flow/login") ||
    url.includes("/login") ||
    url.includes("/i/flow/signup");
  const hasLoginInputs =
    (await page.locator("input[name='text']").count()) > 0 ||
    (await page.locator("input[name='password']").count()) > 0;
  const hasLoginButtons =
    (await page.locator("a[href*='/i/flow/login']").count()) > 0 ||
    (await page.locator("div[role='button']:has-text('Log in')").count()) > 0 ||
    (await page.locator("span:has-text('Log in')").count()) > 0;
  const hasHomeTab = (await page.locator("[data-testid='AppTabBar_Home_Link']").count()) > 0;
  return (onLoginPage || hasLoginInputs || hasLoginButtons) && !hasHomeTab;
}

async function ensureAuthenticated(page) {
  if (await isLoginRequired(page)) {
    throw new Error("X login required. Run with headless=false, log in, then run again.");
  }
}

async function waitForManualLogin(page, timeoutMs) {
  const start = Date.now();
  console.log("Waiting for manual X login in the opened browser...");
  while (Date.now() - start < timeoutMs) {
    const loggedIn = !(await isLoginRequired(page));
    if (loggedIn) return true;
    await page.waitForTimeout(1000);
  }
  return false;
}

async function openSearchWithRecovery(page, searchUrl) {
  await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 120000 });
  await ensureAuthenticated(page);

  for (let i = 0; i < 8; i += 1) {
    const hasArticle = (await page.locator("article").count()) > 0;
    if (hasArticle) return;

    const clicked = await clickRetryIfPresent(page);
    if (!clicked) {
      await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 }).catch(() => {});
    }
    await ensureAuthenticated(page);
    await page.waitForTimeout(1500);
  }

  await ensureSearchLoaded(page, 30000);
}

async function runPlaywrightCount({
  searchUrl,
  startMs,
  endMs,
  keywords,
  maxTweets,
  enableLeaderboard,
  leaderboardSize,
  headless,
  userDataDir,
  browserChannel,
  cookiesFile,
  scrollDelayMs,
  maxNoNewRounds,
  maxScrolls
}) {
  const profileDir = path.resolve(userDataDir);
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: browserChannel || "chrome",
    headless: Boolean(headless),
    viewport: { width: 1366, height: 900 },
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
  });

  const page = context.pages()[0] || (await context.newPage());
  await maybeLoadCookies(context, cookiesFile);
  try {
    await page.goto("https://x.com/home", { waitUntil: "domcontentloaded", timeout: 120000 });
    if (await isLoginRequired(page)) {
      if (Boolean(headless)) {
        throw new Error("X login required. Set headless=false and log in once.");
      }
      await page.goto("https://x.com/i/flow/login", {
        waitUntil: "domcontentloaded",
        timeout: 120000
      });
      const loggedIn = await waitForManualLogin(page, 600000);
      if (!loggedIn) {
        throw new Error("Login timeout. Complete X login in the opened browser, then rerun.");
      }
      await page.goto("https://x.com/home", { waitUntil: "domcontentloaded", timeout: 120000 });
    }
    await openSearchWithRecovery(page, searchUrl);
  } catch (err) {
    if (!Boolean(headless)) {
      console.error(`Browser kept open for debugging (90s): ${err.message}`);
      await page.waitForTimeout(90000);
    }
    await context.close();
    throw err;
  }

  const matchers = buildMatchers(keywords);
  const keywordTotals = initCountMap(keywords);
  const seenTweetIds = new Set();
  const tweetLimit = Number(maxTweets) > 0 ? Number(maxTweets) : Number.POSITIVE_INFINITY;
  const leaderboardOn = Boolean(enableLeaderboard);
  const userTotals = {};
  const userKeywordTotals = {};

  let tweetsScanned = 0;
  let roundsWithoutNew = 0;

  for (let i = 0; i < Number(maxScrolls); i += 1) {
    const batch = await extractTweets(page);
    let newInRound = 0;

    for (const tweet of batch) {
      if (!tweet.id || seenTweetIds.has(tweet.id)) continue;
      seenTweetIds.add(tweet.id);

      const ts = tweet.datetime ? new Date(tweet.datetime).getTime() : NaN;
      if (!Number.isFinite(ts)) continue;
      if (ts < startMs || ts > endMs) continue;

      tweetsScanned += 1;
      const text = tweet.text || "";
      const username = tweet.username || "unknown";
      let tweetMatchSum = 0;
      for (const { keyword, pattern } of matchers) {
        const hits = countOccurrences(text, pattern);
        if (hits > 0) {
          // Count matched tweets, not repeated occurrences inside same tweet.
          keywordTotals[keyword] += 1;
          tweetMatchSum += 1;
          if (leaderboardOn) {
            if (!userKeywordTotals[username]) userKeywordTotals[username] = initCountMap(keywords);
            userKeywordTotals[username][keyword] += 1;
          }
        }
      }
      if (leaderboardOn && tweetMatchSum > 0) {
        userTotals[username] = (userTotals[username] || 0) + tweetMatchSum;
      }

      newInRound += 1;
      if (tweetsScanned >= tweetLimit) break;
    }

    if (tweetsScanned >= tweetLimit) break;
    if (newInRound === 0) roundsWithoutNew += 1;
    else roundsWithoutNew = 0;
    if (roundsWithoutNew >= Number(maxNoNewRounds)) break;

    await page.mouse.wheel(0, 6000);
    await page.waitForTimeout(Number(scrollDelayMs));
  }

  await context.close();

  const totalMentions = Object.values(keywordTotals).reduce((sum, n) => sum + n, 0);
  const result = {
    tweets_scanned: tweetsScanned,
    total_mentions: totalMentions,
    keyword_totals: keywordTotals
  };

  if (leaderboardOn) {
    const topN = Math.max(1, Number(leaderboardSize) || 10);
    const overallLeaderboard = Object.entries(userTotals)
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN)
      .map(([username, mentions]) => ({ username, mentions }));

    const topUserByKeyword = {};
    for (const keyword of keywords) {
      let bestUser = null;
      let bestCount = 0;
      for (const [username, km] of Object.entries(userKeywordTotals)) {
        const c = km[keyword] || 0;
        if (c > bestCount) {
          bestCount = c;
          bestUser = username;
        }
      }
      topUserByKeyword[keyword] = { username: bestUser, mentions: bestCount };
    }

    result.leaderboard = {
      top_overall: overallLeaderboard,
      top_user_by_keyword: topUserByKeyword
    };
  }

  return result;
}

async function main() {
  const args = parseArgs(process.argv);
  const configPath = args.config || "config.json";
  const config = readConfig(configPath);
  const merged = { ...config, ...args };

  const keywords = normalizeKeywords(merged.keywords);
  const anchorIso = toIsoUtc(new Date().toISOString());
  const { startTime, endTime } = computeWindow(anchorIso, merged["duration-hours"] || 24);
  const startMs = new Date(startTime).getTime();
  const endMs = new Date(endTime).getTime();

  const searchUrls = buildSearchCandidates({
    keywords,
    lang: merged.lang || "",
    startTime,
    endTime
  });
  let usedSearchUrl = searchUrls[0];
  let result = { tweets_scanned: 0, total_mentions: 0, keyword_totals: initCountMap(keywords) };
  const attemptedSearchUrls = [];

  for (const url of searchUrls) {
    usedSearchUrl = url;
    attemptedSearchUrls.push(url);
    result = await runPlaywrightCount({
      searchUrl: url,
      startMs,
      endMs,
      keywords,
      maxTweets: merged["max-tweets"] || 0,
      enableLeaderboard: String(merged["enable-leaderboard"] || "false").toLowerCase() === "true",
      leaderboardSize: Number(merged["leaderboard-size"] || 10),
      headless: String(merged.headless || "false").toLowerCase() === "true",
      userDataDir: merged["user-data-dir"] || ".playwright-profile",
      browserChannel: merged["browser-channel"] || "chrome",
      cookiesFile: merged["cookies-file"] || "",
      scrollDelayMs: Number(merged["scroll-delay-ms"] || 1200),
      maxNoNewRounds: Number(merged["max-no-new-rounds"] || 12),
      maxScrolls: Number(merged["max-scrolls"] || 2000)
    });
    if (result.tweets_scanned > 0) break;
  }

  const shouldPost = String(merged["post-on-run"] || "false").toLowerCase() === "true";
  let postedViaPlaywright = false;
  let postError = "";
  if (shouldPost) {
    const postText = buildPostText({
      keywords,
      durationHours: Number(merged["duration-hours"] || 24),
      result
    });
    try {
      postedViaPlaywright = await postViaPlaywright({
        text: postText,
        headless: String(merged.headless || "false").toLowerCase() === "true",
        userDataDir: merged["user-data-dir"] || ".playwright-profile",
        browserChannel: merged["browser-channel"] || "chrome",
        cookiesFile: merged["cookies-file"] || ""
      });
    } catch (err) {
      postError = err.message || String(err);
    }
  }

  console.log(
    JSON.stringify(
      {
        anchor_time: anchorIso,
        window_start: startTime,
        window_end: endTime,
        search_url: usedSearchUrl,
        search_urls_tried: result.tweets_scanned === 0 ? attemptedSearchUrls : undefined,
        posted_via_playwright: postedViaPlaywright || undefined,
        post_error: postError || undefined,
        ...result
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
