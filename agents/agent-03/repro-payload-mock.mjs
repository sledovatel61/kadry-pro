import http from 'node:http';
import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';
process.env.LD_LIBRARY_PATH='/tmp/al2023/lib';

// mock-приёмник: только слушает, ничего не пересылает наружу
const received=[];
const srv=http.createServer((req,res)=>{
  let body='';
  req.on('data',c=>body+=c);
  req.on('end',()=>{
    received.push({method:req.method,url:req.url,body:body.slice(0,2000)});
    res.writeHead(200,{'content-type':'application/json','access-control-allow-origin':'*','access-control-allow-headers':'*'});
    res.end(JSON.stringify({ok:true,id:'mock-1'}));
  });
});
await new Promise(r=>srv.listen(8181,'127.0.0.1',r));
console.log('mock на 127.0.0.1:8181');

const b=await puppeteer.launch({executablePath:await chromium.executablePath(),args:[...chromium.args,'--no-sandbox','--disable-dev-shm-usage'],headless:true});
const p=await b.newPage();
const posts=[];
p.on('request',r=>{ if(r.method()==='POST') posts.push(r.url()); });
// перехватываем любой исходящий POST: отвечаем mock-ом, наружу не уходит
await p.setRequestInterception(true);
p.on('request',req=>{
  if(req.method()==='POST'){
    const payload=req.postData()||'';
    received.push({intercepted:true,url:req.url(),body:payload.slice(0,2000)});
    return req.respond({status:200,contentType:'application/json',headers:{'access-control-allow-origin':'*'},
      body:JSON.stringify({ok:true,id:'mock-intercepted'})});
  }
  req.continue();
});

await p.goto('http://127.0.0.1:8099/contact.html?service=templates',{waitUntil:'networkidle2'});
await new Promise(r=>setTimeout(r,500));
const state=await p.evaluate(()=>{
  const sel=document.querySelector('select[name="service"]');
  return {value:sel.value,text:sel.options[sel.selectedIndex].textContent.trim()};
});
console.log('до отправки select[service]:',JSON.stringify(state));

// заполняем минимально и жмём submit — запрос уйдёт в mock, НЕ в прод
await p.type('input[name="name"]','Тест Проверка',{delay:5});
await p.type('input[name="phone"]','9613022112',{delay:5});
await p.type('textarea[name="message"]','Проверка payload, реальная отправка не выполняется.',{delay:3});
await p.evaluate(()=>{const c=document.querySelector('input[name="consent"]');if(c&&!c.checked)c.click();});
await p.evaluate(()=>document.querySelector('form[data-lead-form] button[type="submit"]').click());
await new Promise(r=>setTimeout(r,2500));

console.log('\n--- перехваченные POST ---');
for(const r of received){
  console.log('URL:',r.url);
  try{ const j=JSON.parse(r.body); console.log('поля payload:',Object.keys(j).join(', '));
    console.log('service =',JSON.stringify(j.service));
    console.log('message =',JSON.stringify((j.message||'').slice(0,80)));
    console.log('template =',JSON.stringify(j.template));
    console.log('page =',JSON.stringify(j.page),'| kind =',JSON.stringify(j.kind));
  }catch(e){ console.log('тело (не JSON):',r.body.slice(0,200)); }
}
console.log('\nвсего POST:',received.length);
await b.close(); srv.close();
