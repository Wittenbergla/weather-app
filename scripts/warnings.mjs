// Collects the South African Weather Service's current warnings into one small JSON file.
// Their site doesn't let a web page read it directly, so a scheduled GitHub job runs this
// and the app reads the result. No keys needed; the feed is marked public domain.
// Usage: node scripts/warnings.mjs <output file>
import { writeFile } from "node:fs/promises";

const FEED = "https://caps.weathersa.co.za/Home/RssFeed", DAY = 86400000;
const now = Date.now();

const get = async url => {
  for (let tries = 1; ; tries++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.text();
    } catch (e) {
      if (tries === 3) throw new Error(url + ": " + e.message);
      await new Promise(done => setTimeout(done, tries * 3000));
    }
  }
};
const plain = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&").trim();
const all = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g"))].map(m => m[1]);
const one = (xml, tag) => plain(all(xml, tag)[0] ?? "");

const feed = await get(FEED);
if (!feed || !feed.includes("<rss")) throw new Error("The warnings feed did not come back as RSS");

// Warnings are issued at most a few days ahead, so older entries have ended.
const recent = new Map();
for (const item of all(feed, "item")) {
  const file = one(item, "link").split("/").pop(), sent = Date.parse(one(item, "pubDate"));
  if (/^[\w.-]+\.xml$/.test(file) && now - sent < 5 * DAY) recent.set(file, { event: one(item, "title"), sent });
}

const found = [], missing = [];
for (const [file, item] of recent) {
  const province = file.split("_")[0];
  const xml = await get("https://www.weathersa.co.za/Documents/Warnings/" + file);
  if (!xml) { missing.push({ province, event: item.event, sent: item.sent }); continue; }   // listed, but never uploaded
  if (one(xml, "status") !== "Actual") continue;
  const sent = Date.parse(one(xml, "sent"));
  for (const info of all(xml, "info")) found.push({
    province, sent, cancel: one(xml, "msgType") === "Cancel", event: one(info, "event"),
    from: Date.parse(one(info, "onset")), to: Date.parse(one(info, "expires")),
    level: Number(all(info, "value").map(plain).join(" ").match(/Level (\d+)/)?.[1]) || null,
    impact: one(info, "description"), advice: one(info, "instruction"),
    areas: all(info, "area").map(a => ({
      name: one(a, "areaDesc"),
      shapes: all(a, "polygon").map(p => p.trim().split(/\s+/).map(pt => pt.split(",").map(v => +Number(v).toFixed(3)))),
    })),
  });
}

// A newer bulletin replaces an older one for the same province, hazard and day.
const dayOf = ms => new Date(ms + 2 * 3600000).toISOString().slice(0, 10);
const live = found.filter(w => !w.cancel && w.to > now
  && !found.some(n => n.sent > w.sent && n.province === w.province && n.event === w.event && dayOf(n.from) === dayOf(w.from)));

await writeFile(process.argv[2], JSON.stringify({
  checked: now,
  warnings: live.map(({ cancel, ...w }) => w),
  missing: missing.filter(m => now - m.sent < 1.5 * DAY),
}));
console.log(`${recent.size} recent bulletins, ${live.length} warnings in force or coming, ${missing.length} without a file`);
