self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "Our Family", {
    body: d.body || "",
    icon: "apple-touch-icon.png",
    badge: "apple-touch-icon.png",
    tag: d.tag || undefined,
    data: { url: new URL("index.html", self.registration.scope).href }
  }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil((async () => {
    const home = new URL("index.html", self.registration.scope);
    const root = new URL(self.registration.scope);
    const list = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true
    });
    for (const c of list) {
      const url = new URL(c.url);
      if (url.origin === home.origin &&
          (url.pathname === home.pathname ||
           url.pathname === root.pathname)) {
        try { return await c.focus(); } catch {}
      }
    }
    return self.clients.openWindow(home.href);
  })());
});
