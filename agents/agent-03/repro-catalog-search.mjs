import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';
process.env.LD_LIBRARY_PATH='/tmp/al2023/lib';
const b=await puppeteer.launch({executablePath:await chromium.executablePath(),args:[...chromium.args,'--no-sandbox','--disable-dev-shm-usage'],headless:true});
const p=await b.newPage();
await p.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
const queries=['приказ о приеме на работу','приказ о приёме на работу','табель учета рабочего времени','табель учёта рабочего времени'];
await p.goto('http://127.0.0.1:8099/shablony.html#catalog',{waitUntil:'networkidle2'});
console.log('стартовый счётчик:',await p.$eval('#template-results',e=>e.textContent.trim()));

for(const q of queries){
  // полная очистка: выделить всё и удалить, затем проверить, что пусто
  await p.focus('#template-search');
  await p.keyboard.down('Control'); await p.keyboard.press('KeyA'); await p.keyboard.up('Control');
  await p.keyboard.press('Backspace');
  const cleared=await p.$eval('#template-search',e=>e.value);
  await p.type('#template-search',q,{delay:15});
  await new Promise(r=>setTimeout(r,350));
  const r=await p.evaluate(()=>({
    value:document.querySelector('#template-search').value,
    visible:[...document.querySelectorAll('[data-template-card]')].filter(c=>!c.hidden).map(c=>{const h=c.querySelector('h3');return h?h.textContent.trim():c.id}),
    counter:document.querySelector('#template-results').textContent.trim(),
    emptyShown:!document.querySelector('#template-empty').hidden,
    emptyText:(document.querySelector('#template-empty').textContent||'').trim().replace(/\s+/g,' ').slice(0,90),
    resetShown:!document.querySelector('#template-reset').hidden
  }));
  console.log(`\n--- «${q}»  (поле после очистки: ${JSON.stringify(cleared)})`);
  console.log('  в поле:',JSON.stringify(r.value),'| совпадает с введённым:',r.value===q);
  console.log('  счётчик:',r.counter);
  console.log('  карточки:',r.visible.length?r.visible.join(' | '):'— нет');
  console.log('  пустое состояние показано:',r.emptyShown,'|',r.emptyText);
  console.log('  кнопка сброса показана:',r.resetShown);
}
await b.close();
