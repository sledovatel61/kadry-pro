import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';
process.env.LD_LIBRARY_PATH='/tmp/al2023/lib';
const OUT='/home/user/kadry-pro/agents/agent-03/evidence';
const b=await puppeteer.launch({executablePath:await chromium.executablePath(),args:[...chromium.args,'--no-sandbox','--disable-dev-shm-usage'],headless:true});
const p=await b.newPage();
await p.setViewport({width:390,height:844,isMobile:true,hasTouch:true,deviceScaleFactor:2});
await p.goto('http://127.0.0.1:8099/contact.html?service=templates',{waitUntil:'networkidle2'});
await new Promise(r=>setTimeout(r,600));
const r=await p.evaluate(()=>{
  const sel=document.querySelector('select[name="service"]');
  return {selectedIndex:sel.selectedIndex,value:sel.value,text:sel.options[sel.selectedIndex].textContent.trim(),
    search:location.search, optionsWithSelectedAttr:[...sel.options].filter(o=>o.hasAttribute('selected')).map(o=>o.value)};
});
console.log('select[service] после загрузки:',JSON.stringify(r));
await p.evaluate(()=>{const s=document.querySelector('select[name="service"]');s.scrollIntoView({block:'center'});});
await new Promise(r=>setTimeout(r,400));
await p.screenshot({path:`${OUT}/09-contact-usluga-ne-vybrana.png`});
console.log('снят 09');
await b.close();
