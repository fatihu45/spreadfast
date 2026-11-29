/* eslint-disable testing-library/no-unnecessary-act -- This suite uses React DOM createRoot directly, not Testing Library. */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import axios from 'axios';
import { AuthContext } from '../context/AuthContext';
import Studios, { StudioCards } from './Studios';
import StudioWorkspace, { validateStudioFiles } from './StudioWorkspace';
import MyAds from './MyAds';
jest.mock('axios',()=>({get:jest.fn(),patch:jest.fn(),delete:jest.fn(),post:jest.fn()}));
jest.mock('../components/QuickAdHistoryVideo',()=>()=> <div>Video preview</div>);
let host,root;
beforeEach(()=>{global.IS_REACT_ACT_ENVIRONMENT=true;Object.defineProperty(window,'crypto',{configurable:true,value:{getRandomValues:bytes=>require('crypto').randomFillSync(bytes)}});HTMLDialogElement.prototype.showModal=jest.fn();HTMLDialogElement.prototype.close=jest.fn();process.env.REACT_APP_API_URL='https://api.test';host=document.createElement('div');document.body.appendChild(host);root=createRoot(host);axios.get.mockReset();axios.post.mockReset();axios.delete.mockReset();localStorage.clear();});
afterEach(()=>{delete process.env.REACT_APP_PREVIEW_UNRELEASED_STUDIOS;act(()=>root.unmount());host.remove();jest.restoreAllMocks();});
// React DOM createRoot requires act; this suite does not use Testing Library render.
// eslint-disable-next-line testing-library/no-unnecessary-act
async function mountScreen(component){await act(async()=>root.render(<MemoryRouter><AuthContext.Provider value={{user:{id:'owner',role:'company'},token:'token'}}>{component}</AuthContext.Provider></MemoryRouter>));}
test.each([false, true])('studio rollout order and links are consistent (marketing=%s)', async marketing => {
  axios.get.mockResolvedValue({data:{modes:[{studio:'auto', available:true, credits:4},{studio:'product', available:true, credits:1}],quickAdCredits:12}});
  await mountScreen(marketing ? <StudioCards marketing /> : <Studios />);
  const cards = [...host.querySelectorAll('.sf-studio-card')];
  expect(cards.map(card => card.querySelector('h2').textContent)).toEqual(['AI Commercial','Fashion Studio','Quick Ad','Auto Studio','Product Studio']);
  expect(cards.slice(0,3).map(card => card.querySelector('a').pathname)).toEqual(['/ai-commercials','/studios/fashion','/quick-ad']);
  cards.slice(0,3).forEach(card => expect(card.textContent).not.toContain('Coming soon'));
  cards.slice(3).forEach(card => {
    expect(card.textContent).toContain('Coming soon');
    expect(card.querySelector('a')).toBeNull();
  });
  if (!marketing) expect(host.textContent).toContain('12 credits available');
});
test('client upload validation rejects oversize, empty, wrong types and excessive images',()=>{const f={type:'image/png',size:100};expect(validateStudioFiles([f])).toBe(true);expect(validateStudioFiles([])).toBe(false);expect(validateStudioFiles([{...f,size:9*1024*1024}])).toBe(false);expect(validateStudioFiles([{...f,type:'image/svg+xml'}])).toBe(false);expect(validateStudioFiles(Array(6).fill(f))).toBe(false);});
test('history filters request server filtering and deletion removes only the selected row',async()=>{axios.get.mockResolvedValue({data:{generations:[{generationId:'one',title:'Shoe ad',status:'completed',studioType:'product',duration:5,creditsUsed:1,createdAt:'2026-11-11',downloadable:true}]}});axios.delete.mockResolvedValue({data:{success:true}});jest.spyOn(window,'confirm').mockReturnValue(true);await mountScreen(<MyAds/>);expect(host.textContent).toContain('Shoe ad');await act(async()=>[...host.querySelectorAll('nav button')].find(b=>b.textContent==='Products').click());expect(axios.get.mock.calls.at(-1)[0]).toContain('studio=product');await act(async()=>host.querySelector('[aria-label="Delete advertisement"]').click());expect(axios.delete).not.toHaveBeenCalled();await act(async()=>[...host.querySelectorAll('dialog button')].find(b=>b.textContent==='Delete ad').click());expect(axios.delete.mock.calls[0][0]).toContain('/generations/one');expect(host.textContent).not.toContain('Shoe ad');});


test('catalog failure preserves rollout availability', async () => {
  axios.get.mockRejectedValue(new Error('Offline'));
  await mountScreen(<StudioCards />);
  expect(host.querySelectorAll('a')).toHaveLength(3);
  expect(host.querySelector('a[href="/ai-commercials"]')).not.toBeNull();
  expect(host.textContent.match(/Coming soon/g)).toHaveLength(2);
});

test.each(['auto','product'])('unreleased %s deep link shows a notice before loading the generator', async studio => {
  await mountWorkspace('/studios/' + studio);
  expect(host.textContent).toContain('Coming soon');
  expect(host.querySelector('input[type="file"]')).toBeNull();
  expect(axios.get).not.toHaveBeenCalled();
});

test('uploads can be removed and the chooser resets so the same photo can be selected again', async () => {
  process.env.REACT_APP_PREVIEW_UNRELEASED_STUDIOS = 'true';
  const originalCreate=URL.createObjectURL, originalRevoke=URL.revokeObjectURL;
  URL.createObjectURL=jest.fn(()=> 'blob:preview'); URL.revokeObjectURL=jest.fn();
  axios.get.mockImplementation(url=>Promise.resolve({data:url.includes('catalog')?{modes:[{studio:'product',mode:'product_studio',available:true,credits:1,images:5,duration:5}],models:[]}:{quickAdCredits:12}}));
  try {
    await act(async()=>root.render(<MemoryRouter initialEntries={['/studios/product']}><AuthContext.Provider value={{user:{id:'owner',role:'company'},token:'token'}}><Routes><Route path="/studios/:studio" element={<StudioWorkspace />} /></Routes></AuthContext.Provider></MemoryRouter>));
    const input=host.querySelector('input[type="file"]');
    Object.defineProperty(input,'files',{configurable:true,value:[new File(['image'],'product.png',{type:'image/png'})]});
    await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
    expect(input.value).toBe('');
    expect(host.querySelector('button[type="submit"]').disabled).toBe(false);
    await act(async()=>host.querySelector('[aria-label="Remove uploaded view 1"]').click());
    expect(host.querySelector('[aria-label="Remove uploaded view 1"]')).toBeNull();
    expect(host.querySelector('button[type="submit"]').disabled).toBe(true);
    expect(URL.revokeObjectURL.mock.calls[0][0]).toBe('blob:preview');
  } finally { await act(async()=>root.render(null));URL.createObjectURL=originalCreate;URL.revokeObjectURL=originalRevoke; }
});

async function mountWorkspace(path) {
  await act(async () => root.render(<MemoryRouter initialEntries={[path]}><AuthContext.Provider value={{ user: { id: 'owner', role: 'company' }, token: 'token' }}><Routes><Route path="/studios/:studio" element={<StudioWorkspace />} /></Routes></AuthContext.Provider></MemoryRouter>));
}
test('restored fashion approval stays visible and resumes the existing job', async () => {
  let approved = false;
  axios.get.mockImplementation(url => Promise.resolve({ data: url.includes('catalog') ? { modes: [], models: [] } : url.includes('/generations/') ? { generationId: 'outfit', generationMode: 'fashion_model_5s', status: 'pending', stage: approved ? 'queued' : 'awaiting_approval', quickAdCredits: 8 } : { quickAdCredits: 8 } }));
  axios.post.mockImplementation(() => { approved = true; return Promise.resolve({ data: { success: true } }); });
  await mountWorkspace('/studios/fashion?job=outfit');
  expect(host.textContent).toContain('Review your outfit');
  expect(host.querySelector('input[type="file"]')).toBeNull();
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Approve and create video').click());
  expect(axios.post.mock.calls[0][0]).toContain('/jobs/outfit/approve');
  expect(host.textContent).toContain('Waiting to start');
});
test('insufficient studio credits open purchase dialog without starting a generation', async () => {
  process.env.REACT_APP_PREVIEW_UNRELEASED_STUDIOS = 'true';
  axios.get.mockImplementation(url => Promise.resolve({ data: url.includes('catalog') ? { modes: [{ studio: 'product', mode: 'product_studio', available: true, credits: 1, images: 5 }], models: [] } : { quickAdCredits: 0 } }));
  await mountWorkspace('/studios/product');
  const submit = host.querySelector('button[type="submit"]');
  expect(submit.disabled).toBe(false);
  await act(async () => submit.click());
  expect(host.querySelector('dialog').textContent).toContain('credits');
  expect(axios.post).not.toHaveBeenCalled();
});
test('starting another finished studio ad uses a fresh idempotency key', async () => {
  process.env.REACT_APP_PREVIEW_UNRELEASED_STUDIOS = 'true';
  const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
  URL.createObjectURL = jest.fn(() => 'blob:preview'); URL.revokeObjectURL = jest.fn();
  const completed = { success: true, generationId: 'first', status: 'completed', quickAdCredits: 8, generationMode: 'product_studio' };
  axios.get.mockImplementation(url => Promise.resolve({ data: url.includes('catalog') ? { modes: [{ studio: 'product', mode: 'product_studio', available: true, credits: 1, images: 5 }], models: [] } : url.includes('/generations/') ? completed : { quickAdCredits: 8 } }));
  axios.post.mockResolvedValue({ data: completed });
  try {
    await mountWorkspace('/studios/product');
    const input = host.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['image'], 'shoe.png', { type: 'image/png' })] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    await act(async () => host.querySelector('button[type="submit"]').click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Create another ad').click());
    await act(async () => host.querySelector('button[type="submit"]').click());
    expect(axios.post.mock.calls).toHaveLength(2);
    expect(axios.post.mock.calls[0][2].headers['Idempotency-Key']).not.toBe(axios.post.mock.calls[1][2].headers['Idempotency-Key']);
  } finally { await act(async () => root.render(null)); URL.createObjectURL = create; URL.revokeObjectURL = revoke; }
});

test('low-credit auto voiceover opens checkout before required vehicle fields are validated', async () => {
  process.env.REACT_APP_PREVIEW_UNRELEASED_STUDIOS = 'true';
  axios.get.mockResolvedValue({data:{quickAdCredits:0, modes:[{studio:'auto', mode:'auto_voiceover', available:true, credits:7}]}});
  await mountWorkspace('/studios/auto');
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent.startsWith('With voiceover')).click());
  const submit = host.querySelector('button[type="submit"]');
  expect(submit.formNoValidate).toBe(true);
  expect(host.querySelector('input[required]').value).toBe('');
  await act(async () => submit.click());
  expect(host.querySelector('dialog a').getAttribute('href')).toBe('/quickads/credits');
  expect(axios.post.mock.calls.some(([url]) => url.endsWith('/jobs'))).toBe(false);
});
