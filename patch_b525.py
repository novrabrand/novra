import re, io, sys

f = 'index.html'
t = open(f, encoding='utf-8').read()
orig = t

# ---------- 1. CSS ----------
CSS = """
/* b525 match 80912 */
.hero .sl:before{background:linear-gradient(90deg,rgba(44,14,52,.97) 0%,rgba(44,14,52,.92) 26%,rgba(44,14,52,.55) 52%,rgba(44,14,52,.1) 78%,rgba(44,14,52,0) 100%)!important}
.hero .sl .eb{top:38px!important;left:16px!important;font-size:9px!important;letter-spacing:.22em!important;color:rgba(255,255,255,.92)!important}
.hero .sl h2{top:48px!important;left:16px!important;font-size:19px!important;line-height:22px!important;max-width:214px!important;right:auto!important;color:#fff!important}
.hero .sl p{top:101px!important;left:16px!important;position:absolute!important;background:none!important;border:0!important;padding:0!important;margin:0!important;color:rgba(255,255,255,.92)!important;font-size:12px!important;font-weight:500!important;letter-spacing:.01em!important;border-radius:0!important;display:block!important}
.hero .sl .pill{top:146px!important;bottom:auto!important;left:16px!important;display:inline-block!important;height:22px!important;line-height:22px!important;padding:0 13px!important;border-radius:7px!important;font-size:10.5px!important;font-weight:800!important;letter-spacing:.06em!important;background:#f7d16b!important;color:#2a1030!important;box-shadow:none!important}
.hero .hmeta{bottom:8px!important}
.catrow .tile{border:2px solid #fff!important;border-radius:16px!important;background:#fff!important;box-shadow:0 2px 10px rgba(90,40,70,.10)!important}
.catrow>a.on .tile{border-color:#ff3d7f!important;box-shadow:0 3px 12px rgba(255,61,127,.24)!important}
.catrow b{font-weight:800!important;color:#1a1020!important;font-size:11px!important}
.catrow>a.on b{color:#ff3d7f!important}
.hsec>#bchips,.hsec>#fchips,.hsec>.tabs{display:none!important}
#cpSubs{display:none!important}
#nvcoup{font-family:Inter,Arial,Helvetica,sans-serif}
"""
anchor = "</style>\n</head><body>"
if anchor not in t:
    sys.exit('css anchor missing')
t = t.replace(anchor, CSS + anchor, 1)

# ---------- 2. s6: hero image full bleed ----------
old6 = """ function s6(){try{
   var hi=document.querySelector('.hero .sl img.ph');
   if(hi&&/hood-5/.test(hi.getAttribute('src')||'')){hi.src='/images/pv/hood-hero.jpg';hi.style.setProperty('object-position','50% 0%','important');hi.style.setProperty('transform','scale(1.03)','important')}
 }catch(e){}}"""
new6 = """ function s6(){try{
   document.querySelectorAll('.hero .sl img.ph').forEach(function(hi){
     if(/hood-5/.test(hi.getAttribute('src')||''))hi.src='/images/pv/hood-hero.jpg';
     hi.style.setProperty('width','100%','important');
     hi.style.setProperty('height','205px','important');
     hi.style.setProperty('max-width','none','important');
     hi.style.setProperty('max-height','205px','important');
     hi.style.setProperty('position','absolute','important');
     hi.style.setProperty('inset','0','important');
     hi.style.setProperty('object-fit','cover','important');
     hi.style.setProperty('object-position','56% 50%','important');
     hi.style.setProperty('transform','none','important');
   });
   document.querySelectorAll('.hero .sl video').forEach(function(v){
     v.style.setProperty('width','100%','important');
     v.style.setProperty('height','205px','important');
     v.style.setProperty('position','absolute','important');
     v.style.setProperty('inset','0','important');
     v.style.setProperty('object-fit','cover','important');
   });
 }catch(e){}}"""
if old6 not in t:
    sys.exit('s6 not found')
t = t.replace(old6, new6, 1)

# ---------- 3. s9: tiles by label, Beauty off home, no openAll interception ----------
old9 = """ function s9(){try{
   var tiles=document.querySelectorAll('.catrow>a');
   var imgs=['fashion','beauty','footwear','accessories'];
   for(var i=0;i<tiles.length;i++){
     var a=tiles[i], t=a.querySelector('.tart');
     if(t&&imgs[i]&&!t.querySelector('img')){
       t.innerHTML='<img src="/images/tiles/'+imgs[i]+'.jpg" alt="" style="width:100%;height:100%;object-fit:cover;display:block;border-radius:12px">';
     }
     if(i===0&&a.dataset.fx!=='1'){
       a.dataset.fx='1';
       a.addEventListener('click',function(ev){
         ev.preventDefault();ev.stopImmediatePropagation();
         openAll()
       },true);
     }
   }
   var circ=document.getElementById('circles');
   if(circ){var sec=circ.closest('.hsec')||circ.parentElement;if(sec)sec.style.display='none'}
 }catch(e){}}"""
new9 = """ function s9(){try{
   var IMG={Fashion:'fashion',Beauty:'beauty',Footwear:'footwear',Accessories:'accessories'};
   var tiles=[].slice.call(document.querySelectorAll('.catrow>a'));
   for(var i=0;i<tiles.length;i++){
     var a=tiles[i];
     if(!a.parentNode)continue;
     var lb=((a.querySelector('b')||{}).textContent||'').trim();
     var t=a.querySelector('.tart'), key=IMG[lb];
     if(t&&key){
       var want='/images/tiles/'+key+'.jpg', im=t.querySelector('img');
       if(!im||im.getAttribute('src')!==want){
         t.innerHTML='<img src="'+want+'" alt="" style="width:100%;height:100%;object-fit:cover;display:block;border-radius:12px">';
       }
     }
   }
   var circ=document.getElementById('circles');
   if(circ){var sec=circ.closest('.hsec')||circ.parentElement;if(sec)sec.style.display='none'}
 }catch(e){}}"""
if old9 not in t:
    sys.exit('s9 not found')
t = t.replace(old9, new9, 1)

# ---------- 4. build() includes s14 ----------
oldb = " function build(){s1();s2();s3();s4();s5();s6();s7();s8();s9();s10();s11();s12();s13()}"
newb = """ function s14(){try{
   ['bchips','fchips','cpSubs'].forEach(function(id){var e=document.getElementById(id);if(e)e.style.setProperty('display','none','important')});
   document.querySelectorAll('.hsec>.tabs').forEach(function(e){e.style.setProperty('display','none','important')});
 }catch(e){}}
 function build(){s1();s2();s3();s4();s5();s6();s7();s8();s9();s10();s11();s12();s13();s14()}"""
if oldb not in t:
    sys.exit('build not found')
t = t.replace(oldb, newb, 1)

# ---------- 5. coupons screen script ----------
COUP = """<script>
(function(){
 function esc2(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
 function data(){
   var out={code:'',amt:'',min:''};
   try{
     var el=document.getElementById('flatbar');
     var t=el?String(el.textContent||'').replace(/\\s+/g,' ').trim():'';
     if(t){
       var c=t.match(/\\b[A-Z][A-Z0-9]{3,}\\b/); if(c)out.code=c[0];
       var a=t.match(/(?:\\u20b9|RS\\.?|INR)\\s?([0-9][0-9,]*)/i); if(a)out.amt=a[1];
     }
     var po=document.querySelector('.poff');
     if(po){var m=String(po.textContent||'').match(/(?:over|above)\\s*(?:\\u20b9|RS\\.?)?\\s*([0-9][0-9,]*)/i); if(m)out.min=m[1]}
   }catch(e){}
   return out;
 }
 function body(d){
   if(!d.code)return '<p style="color:#666;font-size:14px;line-height:1.5;padding:6px 2px">No coupons are active right now.</p>';
   var h='<div style="background:#fff;border:1px solid #f3cfe0;border-radius:16px;padding:16px;margin:0 0 12px;box-shadow:0 2px 10px rgba(200,120,160,.08)">';
   h+='<div style="font:800 18px Inter,Arial,sans-serif;color:#c2185b;letter-spacing:-.2px">'+(d.amt?'FLAT \\u20b9'+esc2(d.amt)+' OFF':'COUPON')+'</div>';
   h+='<div style="font-size:13px;color:#555;margin:6px 0 12px">Use code <b>'+esc2(d.code)+'</b> at checkout'+(d.min?' on orders over \\u20b9'+esc2(d.min):'')+'</div>';
   h+='<button type="button" id="nvcopy" style="border:1.5px dashed #c2185b;background:#fff5f9;color:#c2185b;border-radius:10px;padding:9px 14px;font:700 13px Inter,Arial,sans-serif">Copy code</button>';
   h+='</div>';
   return h;
 }
 function open(){
   if(document.getElementById('nvcoup'))return;
   var d=data();
   var o=document.createElement('div');
   o.id='nvcoup';
   o.style.cssText='position:fixed;inset:0;z-index:300;background:#faf7fb;overflow-y:auto;-webkit-overflow-scrolling:touch;color:#241b3a';
   o.innerHTML='<div style="position:sticky;top:0;background:#fff;border-bottom:1px solid #f0e8f2;padding:14px 16px;display:flex;align-items:center;gap:12px;z-index:2">'
     +'<button id="nvcback" type="button" style="border:0;background:none;color:#333;font:600 15px Inter,Arial,sans-serif;padding:0">\\u2039 Account</button>'
     +'<b style="font-size:17px">Coupons</b></div>'
     +'<div style="padding:16px">'+body(d)+'</div>';
   document.body.appendChild(o);
   var bk=o.querySelector('#nvcback'); if(bk)bk.onclick=function(){o.remove()};
   var cp=o.querySelector('#nvcopy');
   if(cp)cp.onclick=function(){
     var c=d.code, done=function(){cp.textContent='Copied'};
     try{ if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(c).then(done,done)} else done() }catch(e){done()}
   };
 }
 document.addEventListener('click',function(ev){
   var b=ev.target&&ev.target.closest?ev.target.closest('.hubl'):null;
   if(!b)return;
   var t=String(b.textContent||'').replace(/\\s+/g,' ').trim();
   if(/^Coupons\\b/.test(t)){ev.preventDefault();ev.stopImmediatePropagation();open()}
 },true);
})();
</script>
"""
idx = t.rfind('</body>')
if idx < 0:
    sys.exit('no body')
t = t[:idx] + COUP + t[idx:]

open(f, 'w', encoding='utf-8').write(t)
print('patched', len(t) - len(orig), 'chars added')
