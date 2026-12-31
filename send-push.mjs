// Sends family birthday and anniversary notifications. GitHub Actions runs this about hourly (often less); each device gets at most one send per day, any time after 8 AM its local time.
import { pathToFileURL } from "node:url";

const ord = n => { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

export function nowIn(tz, date = new Date()) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23" }).formatToParts(date);
  } catch { return nowIn("America/Indianapolis", date); }
  const g = t => +parts.find(x => x.type === t).value;
  return { y: g("year"), m: g("month"), d: g("day"), h: g("hour") };
}

export function makeLogic(people, marr, links) {
  const P = Object.fromEntries(people.map(p => [p.id, p]));
  const par = i => links.filter(l => l.child == i), kids = i => links.filter(l => l.parent == i);
  const act = i => marr.filter(m => !m.end && (m.p1 == i || m.p2 == i));
  const ended = i => marr.some(m => m.end && (m.p1 == i || m.p2 == i));
  const gone = i => ended(i) && !par(i).length && !kids(i).length && !act(i).length;
  const first = p => p.first.split(" ")[0];
  function eventsFor(y, m, d, memorial) {
    const out = [];
    for (const p of people) {
      if (!p.birth || gone(p.id)) continue;
      const [by, bm, bd] = p.birth.split("-").map(Number);
      if (bm !== m || bd !== d || y < by) continue;
      const n = y - by;
      if (p.death) { if (memorial) out.push({ k: "memorial", t: `Today would have been ${first(p)}'s ${ord(n)} birthday.` }); }
      else out.push({ k: "birthday", t: `Today is ${first(p)}'s birthday! They are turning ${n}.` });
    }
    for (const x of marr) {
      if (x.end || !x.date) continue;
      const [my, mm, md] = x.date.split("-").map(Number);
      if (mm !== m || md !== d || y <= my) continue;
      const a = P[x.p1], c = P[x.p2];
      if (!a || !c || a.death || c.death) continue;
      out.push({ k: "anniversary", t: `${first(a)} and ${first(c)} have been married ${y - my} years today.` });
    }
    return out;
  }
  return { eventsFor, gone };
}

export function messageFor(events) {
  if (events.length === 1) {
    const k = events[0].k;
    return { title: k === "birthday" ? "Birthday today" : k === "memorial" ? "Remembering today" : "Anniversary today", body: events[0].t };
  }
  return { title: "Family today", body: events.map(x => x.t).join("\n") };
}

async function main() {
  const { initializeApp, cert } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  const wp = await import("web-push");
  const webpush = wp.default || wp;
  let account;
  try { account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT); }
  catch { throw new Error("The FIREBASE_SERVICE_ACCOUNT secret is empty or isn't valid JSON. Paste the whole downloaded key file into it."); }
  initializeApp({ credential: cert(account) });
  const db = getFirestore();
  console.log("Connected to Firebase project:", account.project_id);
  const TEST = process.env.TEST === "true";
  const read = async n => (await db.collection(n).get()).docs.map(d => ({ ...d.data(), _id: d.id }));

  // One-time setup: create the notification keys and share the public half with the app.
  let keys = (await db.doc("secrets/vapid").get()).data();
  if (!keys) {
    keys = webpush.generateVAPIDKeys();
    await db.doc("secrets/vapid").set(keys);
    console.log("Created new notification keys.");
  }
  const pub = await db.doc("config/push").get();
  if (!pub.exists || pub.data().publicKey !== keys.publicKey) await db.doc("config/push").set({ publicKey: keys.publicKey });
  webpush.setVapidDetails(process.env.VAPID_CONTACT || "https://github.com/", keys.publicKey, keys.privateKey);
  console.log("Notification keys are ready.");

  const [people, marr, links, devices] = await Promise.all(["people", "marriages", "links", "devices"].map(read));
  const { eventsFor } = makeLogic(people, marr, links);
  console.log(`Loaded ${people.length} people, ${marr.length} marriages, ${devices.length} devices.`);
  let sent = 0, pruned = 0, skipped = 0;

  for (const dv of devices) {
    let payload, today = null;
    if (TEST) payload = { title: "Test notification", body: "If you can read this, family notifications are working." };
    else {
      const t = nowIn(dv.tz || "America/Indianapolis");
      today = `${t.y}-${t.m}-${t.d}`;
      if (t.h < 8 || dv.lastSent === today) { skipped++; continue; }
      const ev = eventsFor(t.y, t.m, t.d, !!dv.memorial);
      if (!ev.length) { await db.doc("devices/" + dv._id).update({ lastSent: today }); continue; }
      payload = { ...messageFor(ev), tag: "family-" + today };
    }
    try {
      await webpush.sendNotification(JSON.parse(dv.sub), JSON.stringify(payload), { TTL: 6 * 3600 });
      sent++;
      if (!TEST) await db.doc("devices/" + dv._id).update({ lastSent: today });
    } catch (x) {
      if (x.statusCode === 404 || x.statusCode === 410) { await db.doc("devices/" + dv._id).delete(); pruned++; }
      else console.error("Send failed for", dv._id.slice(0, 8), x.statusCode, x.body || x.message);
    }
  }
  console.log(`Devices: ${devices.length}. Sent: ${sent}. Not due: ${skipped}. Removed (expired): ${pruned}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(x => { console.error(x); process.exit(1); });
}
