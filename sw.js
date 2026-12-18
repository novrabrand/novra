const V='novra-v5',SHELL=['/','/logo-clear.png','/logo.jpg','/icons/icon-192.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET')return;const u=new URL(r.url);if(u.origin!==location.origin||u.pathname.startsWith('/admin')||(u.pathname.startsWith('/api/')&&!/^\/api\/(c\/(site|hero|categories|products|marketing)$|img\/)/.test(u.pathname)))return;
e.respondWith(fetch(r).then(res=>{if(res.ok){const cp=res.clone();caches.open(V).then(c=>c.put(r,cp))}return res}).catch(()=>caches.match(r).then(m=>m||(r.mode==='navigate'?caches.match('/'):Response.error()))))});

// notifications: shown when the store sends a new arrival or a price cut
self.addEventListener('push',e=>{let d={};try{d=e.data?e.data.json():{}}catch(x){d={}}
 const t=d.title||'NOVRA',b=d.body||'Have a look at the new pieces.',u=d.url||'/';
 const base={body:b,icon:'/icons/icon-192.png',badge:'/icons/icon-192.png',data:{url:u},tag:d.tag||('nv'+Date.now())};
 const rich=Object.assign({},base);
 if(d.image)rich.image=d.image;
 if(Array.isArray(d.actions)&&d.actions.length)rich.actions=d.actions.slice(0,2);
 e.waitUntil(self.registration.showNotification(t,rich).catch(()=>self.registration.showNotification(t,base)))});
self.addEventListener('notificationclick',e=>{e.notification.close();const u=(e.notification.data&&e.notification.data.url)||'/';
 e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(l=>{for(const c of l){if(c.url.indexOf(location.origin)===0){c.focus();if(c.navigate)return c.navigate(u);return}}return self.clients.openWindow(u)}))});
