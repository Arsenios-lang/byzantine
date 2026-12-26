const C='exis-12',F=['./','manifest.webmanifest','icon-180.png','icon-192.png','geologica-greek-wght-normal.woff2','geologica-latin-wght-normal.woff2'];
self.addEventListener('install',e=>e.waitUntil(caches.open(C).then(c=>c.addAll(F.map(u=>new Request(u,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith('exis-')&&x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
/* network first with a short wait, so updates arrive; saved copy when offline */
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin||u.pathname.endsWith('version.json'))return;
  e.respondWith((async()=>{const c=await caches.open(C),k=e.request.mode==='navigate'?'./':e.request,old=await c.match(k);
    const net=fetch(e.request.url,{cache:'no-cache'}).then(r=>{if(r.ok)c.put(k,r.clone());return r});if(!old)return net;
    return Promise.race([net.catch(()=>old),new Promise(r=>setTimeout(()=>r(old),1500))])})())});
self.addEventListener('push',e=>{let d={};try{d=e.data.json()}catch{}e.waitUntil(Promise.all([self.registration.showNotification((d.title||'Έξις').replace('Έξις','Praxody'),{body:d.body||'',icon:'icon-192.png',badge:'icon-192.png',lang:'el',data:d.go||''}),Number.isInteger(d.n)&&self.navigator.setAppBadge?(d.n?self.navigator.setAppBadge(d.n):self.navigator.clearAppBadge()).catch(()=>{}):0]))});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(w=>{const g=e.notification.data;if(!w.length)return self.clients.openWindow(g?'./#'+g:'./');if(g)w[0].postMessage(g);return w[0].focus()}))});
