/* 공통 미리보기 컨트롤. 계정 연동 및 API 호출 없음. */
window.TabletPreview = (() => {
  const root = document.documentElement;
  root.dataset.theme = 'light';
  root.dataset.accent = 'violet';
  let contentState = 'normal';
  const control = (type, value, text) => `<button class="v3-button tonal" data-preview-${type}="${value}" aria-pressed="${type === 'state' ? contentState === value : root.dataset[type] === value}">${text}</button>`;
  function controls() {
    return `<div class="preview-controls"><h3>테마</h3><div class="v3-actions">${[['light','라이트'],['dark','다크']].map(([v,t])=>control('theme',v,t)).join('')}</div><h3>강조 색상</h3><div class="v3-actions">${[['violet','바이올렛'],['rose','로즈'],['teal','틸']].map(([v,t])=>control('accent',v,t)).join('')}</div><h3>콘텐츠 상태</h3><div class="v3-actions">${[['normal','기본'],['loading','로딩 중'],['error','불러오기 실패']].map(([v,t])=>control('state',v,t)).join('')}</div></div>`;
  }
  function setState(value) {
    contentState = value;
    document.dispatchEvent(new CustomEvent('previewstate', {detail:value}));
  }
  function syncControls() {
    document.querySelectorAll('[data-preview-theme],[data-preview-accent],[data-preview-state]').forEach(button => {
      const type = ['theme','accent','state'].find(t => button.hasAttribute(`data-preview-${t}`));
      button.setAttribute('aria-pressed', button.getAttribute(`data-preview-${type}`) === (type === 'state' ? contentState : root.dataset[type]));
    });
  }
  document.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.previewTheme) root.dataset.theme = button.dataset.previewTheme;
    if (button.dataset.previewAccent) root.dataset.accent = button.dataset.previewAccent;
    if (button.dataset.previewState) setState(button.dataset.previewState);
    if (button.hasAttribute('data-preview-retry')) setState('normal');
    syncControls();
  });
  function toggleTheme() { root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark'; syncControls(); }
  function status(host) {
    const active = contentState !== 'normal';
    host.hidden = !active;
    host.dataset.kind = contentState;
    host.innerHTML = contentState === 'loading'
      ? '<h2>작품을 불러오는 중</h2><p>로딩 상태 예시</p><div class="skeleton-grid" aria-hidden="true"><span></span><span></span><span></span></div><button class="v3-button tonal" data-preview-retry>로딩 데모 종료</button>'
      : '<h2>작품을 불러오지 못했습니다</h2><p>오류 상태 예시입니다. 다시 시도를 눌러 콘텐츠를 복구할 수 있습니다.</p><button class="v3-button" data-preview-retry>다시 시도</button>';
    return active;
  }
  return {controls, toggleTheme, status, setState};
})();
