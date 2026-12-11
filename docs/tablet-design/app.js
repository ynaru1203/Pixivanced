'use strict';
const $ = selector => document.querySelector(selector);
const icon = name => `<svg aria-hidden="true"><use href="#${name}"/></svg>`;
const state = {route:'추천', tag:'전체', tab:'전체', query:'', selected:null, saved:new Set(), queue:[]};
const positions = new Map();
let toastTimer, detailOrigin, viewerOrigin, infoOrigin;
let sequence = [];
const headings = {
  추천: ['ARTWORK FEED', '추천 작품', '작품을 둘러보고 선택해 상세 정보를 확인하세요.'],
  발견: ['CATEGORIES', '분류별 둘러보기', '예시 분류별로 작품을 필터링합니다.'],
  피드: ['FOLLOWING', '팔로우 피드', '로컬 작품 데이터를 사용한 피드 목록 레이아웃 예시입니다.'],
  컬렉션: ['SAVED ARTWORKS', '내 컬렉션', '이번 미리보기에서 저장한 작품만 표시합니다.'],
};

function toast(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 2600);
}
function filtered() {
  let items = artworks.filter(a => (state.tag === '전체' || a.tag === state.tag)
    && (!state.query || `${a.title} ${a.tag} ${a.id}`.includes(state.query))
    && (state.route !== '컬렉션' || state.saved.has(a.id)));
  if (state.tab === '인기' || state.route === '피드') items = [...items].reverse();
  return items;
}
function anchor() {
  if (!$('#feed').getClientRects().length) return null;
  const top = $('#feed').getBoundingClientRect().top;
  const card = [...document.querySelectorAll('.card')].find(v => v.getBoundingClientRect().bottom > top);
  return card ? {id:card.dataset.id, offset:card.getBoundingClientRect().top - top} : null;
}
function restoreAnchor(position) {
  if (!position || !$('#feed').getClientRects().length) return;
  const card = document.querySelector(`.card[data-id="${position.id}"]`);
  if (card) $('#feed').scrollTop += card.getBoundingClientRect().top - $('#feed').getBoundingClientRect().top - position.offset;
}
function render() {
  const items = filtered();
  const unavailable = TabletPreview.status($('#preview-state'));
  $('#count').textContent = `${items.length}개의 작품 · 예시`;
  $('#gallery').hidden = unavailable;
  $('#empty').hidden = unavailable || items.length > 0;
  $('#empty h2').textContent = state.route === '컬렉션' && !state.saved.size ? '저장한 작품이 없습니다' : '일치하는 작품이 없습니다';
  $('#empty p').textContent = state.route === '컬렉션' && !state.saved.size ? '작품 카드나 상세 화면에서 작품을 저장할 수 있습니다.' : '검색어나 분류를 조정해 주세요.';
  $('#gallery').innerHTML = items.map(a => `<article class="card ${state.selected === a.id ? 'selected' : ''}" data-id="${a.id}">
    <button class="art-open" data-open="${a.id}" aria-label="${a.title} 보기" aria-pressed="${state.selected === a.id}"><img src="${a.src}" alt="${a.title}" loading="lazy"></button>
    <div class="card-meta"><div class="meta-text"><div class="card-title">${a.title}</div><div class="card-id">${a.tag} · 예시 분류</div></div>
    <button class="like ${state.saved.has(a.id) ? 'saved' : ''}" data-like="${a.id}" aria-label="${a.title} ${state.saved.has(a.id) ? '저장 취소' : '저장'}" aria-pressed="${state.saved.has(a.id)}">${icon('heart')}</button></div></article>`).join('');
  document.querySelectorAll('[data-tag],[data-tab]').forEach(button => {
    const active = button.dataset.tag ? state.tag === button.dataset.tag : state.tab === button.dataset.tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active);
  });
}
function selected() { return artworks.find(a => a.id === state.selected); }
function like(id) {
  const position = anchor();
  const fromDetail = document.activeElement?.id === 'detail-like';
  state.saved.has(id) ? state.saved.delete(id) : state.saved.add(id);
  render();
  restoreAnchor(position);
  if (state.selected === id) {
    const scroll = $('#detail').scrollTop;
    renderDetail();
    $('#detail').scrollTop = scroll;
  }
  const focus = fromDetail ? $('#detail-like') : document.querySelector(`[data-like="${id}"]`);
  (focus || $('#clear-filters')).focus({preventScroll:true});
  toast(state.saved.has(id) ? '저장되었습니다 (데모)' : '저장이 취소되었습니다');
}
function openDetail(id) {
  if (!artworks.some(a => a.id === id)) return;
  const position = anchor();
  if (position) positions.set(state.route, position);
  if (!state.selected) detailOrigin = id;
  state.selected = id;
  $('#detail').hidden = false;
  $('#content').classList.add('has-detail');
  renderDetail();
  render();
  restoreAnchor(position);
  $('#detail').scrollTop = 0;
  $('#close-detail').focus({preventScroll:true});
}
function closeDetail(focus = true) {
  if (!state.selected) return;
  state.selected = null;
  $('#detail').hidden = true;
  $('#content').classList.remove('has-detail');
  render();
  restoreAnchor(positions.get(state.route));
  if (focus) (document.querySelector(`[data-open="${detailOrigin}"]`) || $('#search')).focus({preventScroll:true});
}
function renderDetail() {
  const a = selected();
  if (!a) return;
  const related = artworks.filter(b => b.id !== a.id && b.tag === a.tag).slice(0,3);
  $('#detail').innerHTML = `<div class="detail-head"><span>작품 상세</span><button class="icon" id="expand-art" aria-label="전체 화면으로 보기">${icon('expand')}</button><button class="icon" id="close-detail" aria-label="작품 상세 닫기">${icon('close')}</button></div>
    <div class="detail-art"><button id="large-art" aria-label="작품 전체 화면으로 보기"><img src="${a.src}" alt="${a.title}"></button></div>
    <div class="detail-body"><div class="detail-label">ARTWORK DETAILS</div><h2>${a.title}</h2><div class="detail-id">ID ${a.id}</div>
    <div class="author">원작 및 작가<small>아래 Pixiv 링크에서 전체 정보를 확인할 수 있습니다.</small></div>
    <div class="detail-tags"><span>${a.tag} · 예시 분류</span></div><p class="description">현재 로컬 미리보기 이미지가 표시됩니다. 저장 및 다운로드는 이번 미리보기에서 시뮬레이션됩니다.</p>
    <div class="detail-actions"><button class="primary" id="detail-like" aria-pressed="${state.saved.has(a.id)}">${icon('heart')}${state.saved.has(a.id) ? '저장됨' : '작품 저장'}</button><button id="download-art">${icon('download')}다운로드 시뮬레이션</button></div>
    <a class="source-link" target="_blank" rel="noopener noreferrer" href="https://www.pixiv.net/artworks/${a.id}">원작 및 작가 보기 ↗</a>
    <div class="related-label">비슷한 작품</div><div class="related">${related.map(b => `<button data-open="${b.id}" aria-label="${b.title} 보기"><img src="${b.src}" alt="${b.title}" loading="lazy"></button>`).join('')}</div></div>`;
  $('#close-detail').onclick = () => closeDetail();
  $('#expand-art').onclick = openViewer;
  $('#large-art').onclick = openViewer;
  $('#detail-like').onclick = () => like(a.id);
  $('#download-art').onclick = () => {
    const exists = state.queue.includes(a.id);
    if (!exists) state.queue.push(a.id);
    toast(exists ? '이미 시뮬레이션 대기열에 있습니다' : '다운로드 시뮬레이션 대기열에 추가되었습니다');
  };
}
function openViewer() {
  if (!selected()) return;
  viewerOrigin = document.activeElement.id;
  sequence = filtered().map(a => a.id);
  if (!sequence.includes(state.selected)) sequence = artworks.map(a => a.id);
  renderViewer();
  $('#viewer').showModal();
}
function renderViewer() {
  const a = selected();
  $('#viewer-image').src = a.src;
  $('#viewer-image').alt = a.title;
  $('#viewer-title').textContent = `${a.title} · 미리보기`;
  $('#viewer-index').textContent = `${sequence.indexOf(a.id)+1} / ${sequence.length}`;
  $('.viewer-canvas').classList.remove('zoomed');
  $('#zoom').textContent = '확대';
  $('#zoom').setAttribute('aria-pressed', false);
}
function stepViewer(delta) {
  state.selected = sequence[(sequence.indexOf(state.selected) + delta + sequence.length) % sequence.length];
  renderViewer();
  renderDetail();
  render();
}
function info(html) {
  infoOrigin = document.activeElement;
  $('#info-body').innerHTML = html;
  $('#info').showModal();
}
function settings() {
  info(`<div class="eyebrow">PREVIEW SETTINGS</div><h2>미리보기 설정</h2><p>계정이나 실제 API와 연결되지 않은 갤러리 레이아웃 및 인터랙션 예시입니다.</p><p>/ 검색 · Esc 뒤로 · ← → 전체 화면 이미지 이동</p>${TabletPreview.controls()}<p><a href="magazine.html">발견 페이지 프로토타입 보기 ↗</a></p>`);
}
function route(value) {
  const position = anchor();
  if (position) positions.set(state.route, position);
  closeDetail(false);
  state.route = value;
  document.querySelectorAll('[data-route]').forEach(button => {
    const active = button.dataset.route === value;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  });
  const [eyebrow,title,description] = headings[value];
  $('#eyebrow').textContent = eyebrow;
  $('#page-title').textContent = title;
  $('#subtitle').textContent = description;
  state.query = ''; state.tag = '전체'; state.tab = '전체'; $('#search').value = '';
  render();
  $('#feed').scrollTop = 0;
  restoreAnchor(positions.get(value));
}
document.addEventListener('click', event => {
  const open = event.target.closest('[data-open]');
  if (open) openDetail(open.dataset.open);
  const save = event.target.closest('[data-like]');
  if (save) like(save.dataset.like);
});
document.querySelectorAll('[data-route]').forEach(button => button.onclick = () => route(button.dataset.route));
document.querySelectorAll('[data-tag],[data-tab]').forEach(button => button.onclick = () => {
  if (button.dataset.tag) state.tag = button.dataset.tag; else state.tab = button.dataset.tab;
  render();
  if (button.dataset.tab === '인기') toast('인기순 정렬은 예시입니다');
});
$('#search').oninput = event => { state.query = event.target.value.trim(); render(); };
$('#clear-filters').onclick = () => route('추천');
$('#density').onchange = event => {
  const position = anchor();
  document.documentElement.style.setProperty('--card', {normal:'198px', compact:'152px', large:'260px'}[event.target.value]);
  $('#gallery').classList.toggle('large', event.target.value === 'large');
  restoreAnchor(position);
};
$('#theme').onclick = TabletPreview.toggleTheme;
$('#preview-settings').onclick = settings;
$('#account').onclick = settings;
$('#downloads').onclick = () => info(`<div class="eyebrow">DOWNLOADS</div><h2>다운로드 대기열</h2><p>${state.queue.length ? state.queue.map(id => `작품 ${id} · 시뮬레이션 대기열에 추가됨`).join('<br>') : '다운로드 작업이 없습니다. 작품 상세에서 다운로드 시뮬레이션을 추가할 수 있습니다.'}</p><p>여기서는 대기열만 시연하며 실제 파일은 다운로드하지 않습니다.</p>`);
$('#close-info').onclick = () => $('#info').close();
$('#info').addEventListener('close', () => infoOrigin?.focus({preventScroll:true}));
$('#exit-viewer').onclick = () => $('#viewer').close();
$('#viewer').addEventListener('close', () => (document.getElementById(viewerOrigin) || $('#close-detail'))?.focus({preventScroll:true}));
$('#prev').onclick = () => stepViewer(-1);
$('#next').onclick = () => stepViewer(1);
$('#zoom').onclick = () => {
  const zoomed = $('.viewer-canvas').classList.toggle('zoomed');
  $('#zoom').textContent = zoomed ? '창에 맞추기' : '확대';
  $('#zoom').setAttribute('aria-pressed', zoomed);
};
document.addEventListener('previewstate', () => { closeDetail(false); render(); });
document.addEventListener('keydown', event => {
  if (event.target.matches('input,select,textarea')) return;
  const viewing = $('#viewer').open, informing = $('#info').open;
  if (event.key === '/' && !viewing && !informing) { event.preventDefault(); $('#search').focus(); }
  if (event.key === 'Escape' && !viewing && !informing && state.selected) { event.preventDefault(); closeDetail(); }
  if (viewing && ['ArrowLeft','ArrowRight'].includes(event.key)) { event.preventDefault(); stepViewer(event.key === 'ArrowLeft' ? -1 : 1); }
});
render();
