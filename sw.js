/* Bump CACHE whenever you ship. The page loads network-first, so anyone online
   gets the new version next time they open the app; offline falls back to cache. */
var CACHE='solstice-v5';
var ASSETS=['./','index.html','manifest.webmanifest','icon-180.png','icon-192.png','icon-512.png','icon-512-maskable.png'];
self.addEventListener('install',function(e){
  e.waitUntil(caches.open(CACHE).then(function(c){ return c.addAll(ASSETS); }).then(function(){ return self.skipWaiting(); }));
});
self.addEventListener('activate',function(e){
  e.waitUntil(caches.keys().then(function(keys){
    return Promise.all(keys.filter(function(k){ return k.indexOf('solstice-')===0 && k!==CACHE; }).map(function(k){ return caches.delete(k); }));
  }).then(function(){ return self.clients.claim(); }));
});
self.addEventListener('fetch',function(e){
  var req=e.request, url=new URL(req.url);
  if(req.method!=='GET' || url.origin!==self.location.origin) return; /* Supabase calls go straight to the network */
  if(req.mode==='navigate'){
    e.respondWith(fetch(req).then(function(res){
      var copy=res.clone(); caches.open(CACHE).then(function(c){ c.put('index.html',copy); }); return res;
    }).catch(function(){ return caches.match('index.html'); }));
    return;
  }
  e.respondWith(caches.match(req).then(function(hit){ return hit || fetch(req); }));
});
/* reminders pushed by Supabase: always show one (iOS drops silent pushes) */
self.addEventListener('push',function(e){
  var d={};
  try{ d=e.data? e.data.json() : {}; }catch(err){ d={title:'Solstice',body:e.data? e.data.text() : ''}; }
  e.waitUntil(self.registration.showNotification(d.title||'Solstice',{body:d.body||'',tag:d.tag||'solstice',icon:'icon-192.png',badge:'icon-192.png',data:{url:d.url||'./'}}));
});
self.addEventListener('notificationclick',function(e){
  e.notification.close();
  var url=(e.notification.data&&e.notification.data.url)||'./';
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(function(list){
    for(var i=0;i<list.length;i++){ if('focus' in list[i]) return list[i].focus(); }
    return self.clients.openWindow(url);
  }));
});
