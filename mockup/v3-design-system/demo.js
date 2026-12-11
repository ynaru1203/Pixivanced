/* Design-system demonstrations only. Replace these actions with real state in product pages. */
'use strict';
const root = document.documentElement;
const dialog = document.querySelector('#demo-dialog');
let trigger;
const roleNames = ['bg', 'surface', 'surface-2', 'ink', 'muted', 'primary', 'primary-ink', 'tint', 'on-tint', 'line', 'green', 'hero'];

function refreshTheme() {
  document.querySelectorAll('[data-toggle-theme]').forEach(button => {
    const label = root.dataset.theme === 'dark' ? '라이트 모드' : '다크 모드';
    if (!button.classList.contains('v3-row')) button.textContent = label;
    button.setAttribute('aria-label', label);
  });
  document.querySelectorAll('button[data-accent]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.accent === root.dataset.accent)));
  const swatches = document.querySelector('#swatches');
  if (swatches) {
    const style = getComputedStyle(root);
    swatches.replaceChildren(...roleNames.map(name => {
      const card = document.createElement('article');
      card.className = 'swatch';
      const color = document.createElement('div');
      color.className = 'swatch-color';
      color.style.background = `var(--${name})`;
      color.setAttribute('aria-hidden', 'true');
      const title = document.createElement('code');
      title.textContent = `--${name}`;
      const value = document.createElement('small');
      value.textContent = style.getPropertyValue(`--${name}`).trim();
      card.append(color, title, value);
      return card;
    }));
  }
}

function showState(state) {
  const panel = document.querySelector('#state-preview');
  if (!panel) return;
  const states = {
    empty: ['아직 미션이 없습니다', '빈 상태에서는 이유를 설명하고 사용자에게 의미 있는 다음 행동을 제시합니다.', '페이지 템플릿 보기', ''],
    loading: ['미션을 불러오는 중', '로딩 상태 데모: 여기서는 실제 요청을 보내지 않으며 임의의 진행률을 표시하지 않습니다.', '', 'info'],
    error: ['일시적으로 불러올 수 없습니다', '사용자 맥락을 유지하고 재시도 가능함을 안내하세요. 네트워크 오류를 빈 목록으로 표시하지 마세요.', '재시도 시뮬레이션', 'error'],
    pending: ['추천 콘텐츠가 제출되었습니다', '심사 상태 데모: 예상 안내 일정을 밝히고 기록을 확인할 수 있는 경로를 제공합니다.', '예시 기록 보기', 'info'],
    success: ['보상이 보관함에 저장되었습니다', '성공 상태 데모: 결과가 어디에 있는지, 그리고 다음 단계가 있는지 안내합니다.', '예시 결과 보기', 'success']
  };
  const [title, text, action, tone] = states[state];
  panel.innerHTML = `<article class="v3-empty"><span class="v3-status ${tone}">${state === 'success' ? '✓ 완료됨' : state === 'error' ? '! 불러오기 실패' : state === 'loading' ? '◷ 불러오는 중' : state === 'pending' ? '◷ 심사 중' : '빈 상태'}</span><h3 style="margin-top:16px">${title}</h3><p>${text}</p>${action ? state === 'empty' ? `<a class="v3-button" href="starter.html">${action} →</a>` : `<button class="v3-button" ${state === 'error' ? 'data-retry-demo' : 'data-open-dialog'}>${action} →</button>` : ''}</article>`;
  document.querySelectorAll('[data-state]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.state === state)));
}

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.hasAttribute('data-toggle-theme')) {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    refreshTheme();
  }
  if (button.dataset.accent) { root.dataset.accent = button.dataset.accent; refreshTheme(); }
  if (button.dataset.state) showState(button.dataset.state);
  if (button.hasAttribute('data-retry-demo')) showState('success');
  if (button.hasAttribute('data-open-dialog') && dialog) {
    trigger = button;
    dialog.querySelector('.v3-feedback').textContent = '';
    dialog.showModal();
  }
  if (button.hasAttribute('data-close-dialog')) dialog?.close();
  if (button.hasAttribute('data-confirm-demo')) dialog.querySelector('.v3-feedback').textContent = '예시 작업이 완료되었습니다. 실제 페이지에서는 비즈니스 요청이 성공한 뒤 상태를 업데이트해야 합니다.';
  if (button.dataset.preview) button.closest('.v3-card').querySelector('.v3-feedback').textContent = button.dataset.preview;
});
dialog?.addEventListener('close', () => { if (trigger?.isConnected) trigger.focus(); });
refreshTheme();
showState('empty');
