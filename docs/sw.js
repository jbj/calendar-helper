self.addEventListener("install", e => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("push", event => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { title: "Reminder", body: event.data?.text() || "" }; }
  const chain = d.chain || "";
  event.waitUntil(self.registration.showNotification(d.title || "Reminder", {
    body: d.body || "",
    tag: d.tag || chain || "reminder",     // replaces the previous ping of the same chain
    renotify: true,
    data: { chain, url: "./?chain=" + encodeURIComponent(chain) }
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const chain = event.notification.data?.chain || "";
  const url = new URL("./?chain=" + encodeURIComponent(chain), self.registration.scope).href;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) {
      if (c.url.startsWith(self.registration.scope)) {
        await c.focus();
        c.postMessage({ type: "open-chain", chain });
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
