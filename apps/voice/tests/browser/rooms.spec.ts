import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import type { Role, SessionCreated } from '../../packages/contracts/src/index';
import { createSyntheticPdf } from '../../packages/context/src/test-support/pdf-fixture';

test('guest, human and operator share a room with private guidance and working microphone lifecycle', async ({ browser, request }) => {
  const response = await request.post('http://127.0.0.1:3101/api/sessions',{data:{language:'en',humanLanguage:'fr',transport:'local'}});
  expect(response.status()).toBe(201);
  const room = await response.json() as SessionCreated;
  const contexts: BrowserContext[] = [];
  const pages = {} as Record<Role,Page>;
  const errors: string[] = [];
  try {
    for (const role of ['operator','guest','human'] as const) {
      const context = await browser.newContext({viewport:role==='guest'?{width:390,height:844}:{width:1440,height:1000},permissions:['microphone']});
      contexts.push(context);
      const page = await context.newPage();pages[role]=page;
      page.on('pageerror',()=>errors.push('browser_runtime_error'));
      await page.goto(room.links[role]);
    }
    const {operator,guest,human}=pages;
    await expect(operator.getByRole('heading',{name:'Manual mode control'})).toBeVisible();
    await expect(human.getByRole('heading',{name:'Private guidance',exact:true})).toBeVisible();
    await expect(guest.getByRole('heading',{name:'Captions',exact:true})).toBeVisible();
    await expect(guest.getByRole('heading',{name:'Private guidance',exact:true})).toHaveCount(0);
    expect(new URL(guest.url()).hash).toBe('');
    expect(new URL(guest.url()).searchParams.has('token')).toBe(false);

    await guest.getByRole('textbox',{name:'Typed message'}).fill('Where are the spare blankets?');
    await guest.getByRole('button',{name:'Send',exact:true}).click();
    await expect(operator.locator('section[aria-labelledby="operator-transcript-title"]').getByText('Where are the spare blankets?',{exact:true})).toBeVisible();
    await expect(guest.getByText(/top shelf of the bedroom wardrobe/i).first()).toBeVisible();

    await operator.getByRole('button',{name:/Human direct/}).click();
    await expect(guest.getByLabel('Session language pair and mode')).toContainText('Human direct');
    await guest.getByRole('button',{name:'Start microphone',exact:true}).click();
    await human.getByRole('button',{name:'Start microphone',exact:true}).click();
    await expect(guest.getByRole('button',{name:'Mute microphone',exact:true})).toBeVisible();
    await expect(human.getByRole('button',{name:'Mute microphone',exact:true})).toBeVisible();
    await expect(guest.getByText('Original audio is audible.',{exact:true})).toBeVisible();
    await expect(human.getByText('Original audio is audible.',{exact:true})).toBeVisible();

    await operator.getByRole('button',{name:/Human translated/}).click();
    await expect(guest.getByLabel('Also hear the original voice')).not.toBeChecked();
    await expect(human.getByLabel(/Hear the untranslated guest original/)).not.toBeChecked();
    await expect(guest.getByText('Original audio is connected but not audible.',{exact:true})).toBeVisible();
    await guest.getByRole('button',{name:'Mute microphone',exact:true}).click();
    await expect(guest.getByRole('button',{name:'Unmute microphone',exact:true})).toBeVisible();
    await guest.getByRole('button',{name:'Unmute microphone',exact:true}).click();
    await expect(guest.getByRole('button',{name:'Mute microphone',exact:true})).toBeVisible();

    await operator.getByRole('button',{name:/Arbio Station AI/}).click();
    await expect(guest.getByLabel('Session language pair and mode')).toContainText('Arbio Station conversation');
    await expect(guest.getByRole('alert')).toHaveCount(0);
    await expect(human.getByRole('alert')).toHaveCount(0);
    await operator.screenshot({path:'test-results/browser/operator.png',fullPage:true});
    await guest.screenshot({path:'test-results/browser/guest.png',fullPage:true});
    const overflow = await guest.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth);
    expect(overflow).toBe(false);
    await guest.getByRole('button',{name:'End session',exact:true}).click();
    await expect(guest.getByRole('button',{name:'Mute microphone',exact:true})).toHaveCount(0);
    await expect(human.getByText(/Session ended\. Media/)).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await request.post(`http://127.0.0.1:3101/api/sessions/${room.session.id}/end`,{headers:{Authorization:`Bearer ${room.tokens.operator}`},data:{}});
    await Promise.all(contexts.map(context=>context.close()));
  }
});

test('a guest grant cannot be reused to open the operator inspector',async({page,request})=>{
  const response=await request.post('http://127.0.0.1:3101/api/sessions',{data:{language:'fr',humanLanguage:'de',transport:'local'}});
  const room=await response.json() as SessionCreated;
  const url=new URL(room.links.guest);url.searchParams.set('role','operator');
  try {
    await page.goto(url.toString());
    await expect(page.getByRole('heading',{name:'Captions',exact:true})).toBeVisible();
    await expect(page.getByRole('heading',{name:'Manual mode control'})).toHaveCount(0);
    await expect(page.getByRole('heading',{name:'Private guidance',exact:true})).toHaveCount(0);
  } finally {
    await request.post(`http://127.0.0.1:3101/api/sessions/${room.session.id}/end`,{headers:{Authorization:`Bearer ${room.tokens.operator}`},data:{}});
  }
});

test('a reviewed PDF reaches a guest only after explicit speech and display disclosure',async({browser,request})=>{
  const response=await request.post('http://127.0.0.1:3101/api/sessions',{data:{language:'en',humanLanguage:'fr',transport:'local'}});
  const room=await response.json() as SessionCreated;
  const operatorContext=await browser.newContext();
  const guestContext=await browser.newContext();
  try {
    const operator=await operatorContext.newPage();const guest=await guestContext.newPage();
    await operator.goto(room.links.operator);await guest.goto(room.links.guest);
    await expect(operator.getByRole('heading',{name:'PDF context review'})).toBeVisible();
    const title='SYNTHETIC umbrella guide';
    const fact='The blue umbrella is in the hall cupboard.';
    await operator.getByLabel('Document title',{exact:true}).fill(title);
    await operator.getByLabel('PDF file',{exact:true}).setInputFiles({name:'synthetic-guide.pdf',mimeType:'application/pdf',buffer:Buffer.from(createSyntheticPdf([[fact]]))});
    await operator.getByRole('button',{name:'Upload for review',exact:true}).click();
    const document=operator.locator('.document-row').filter({has:operator.getByRole('heading',{name:title,exact:true})});
    await expect(document).toContainText('unapproved');
    await expect(document.getByRole('checkbox',{name:/Arbio Station.*speak/i})).not.toBeChecked();
    await expect(document.getByRole('checkbox',{name:/Guests.*source cards/i})).not.toBeChecked();
    await guest.getByRole('textbox',{name:'Typed message'}).fill('Where is the blue umbrella?');
    await guest.getByRole('button',{name:'Send',exact:true}).click();
    await expect(operator.locator('section[aria-labelledby="operator-transcript-title"]').getByText('Where is the blue umbrella?',{exact:true})).toBeVisible();
    await expect(guest.getByText(fact,{exact:true})).toHaveCount(0);

    await document.getByRole('checkbox',{name:/Arbio Station.*speak/i}).check();
    await document.getByRole('checkbox',{name:/Guests.*source cards/i}).check();
    await document.getByRole('button',{name:/Approve after review/i}).click();
    await expect(document.locator('.approval-badge')).toHaveText('approved');
    await guest.getByRole('textbox',{name:'Typed message'}).fill('Please show the blue umbrella location.');
    await guest.getByRole('button',{name:'Send',exact:true}).click();
    await expect(guest.getByText(fact,{exact:true}).first()).toBeVisible();
    await expect(guest.getByRole('heading',{name:'Private guidance',exact:true})).toHaveCount(0);
    await expect(guest.getByRole('alert')).toHaveCount(0);
  } finally {
    await request.post(`http://127.0.0.1:3101/api/sessions/${room.session.id}/end`,{headers:{Authorization:`Bearer ${room.tokens.operator}`},data:{}});
    await operatorContext.close();await guestContext.close();
  }
});
