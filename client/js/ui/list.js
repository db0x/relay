// The list of chats on the left (on the phone: the first screen). Newest
// on top, unread counted, a line of the last message - decrypted here.
import { state, on, chatTitle, partnerOf, member, nameOf, cachedText, textOf } from '../state.js';
import { t, onLocaleChange } from '../i18n.js';
import { $, h, avatar, shortTime } from './dom.js';
import { systemText } from './chat.js';

const list = $('#chat-list');
const filter = $('#filter');
const chips = $('#chips');
// Which chats are shown: 'all', 'unread' or 'groups'.
let show = 'all';
const SHOW = { all: () => true, unread: c => c.unread > 0, groups: c => c.kind === 'group' };

export function initList(openChat) {
  list.onclick = (e) => {
    const li = e.target.closest('[data-chat]');
    if (li) openChat(li.dataset.chat);
  };
  filter.oninput = render;
  chips.onclick = (e) => {
    const chip = e.target.closest('[data-show]');
    if (!chip) return;
    show = chip.dataset.show;
    for (const c of chips.querySelectorAll('[data-show]')) c.setAttribute('aria-pressed', String(c === chip));
    render();
  };
  for (const type of ['chats', 'members', 'key', 'open', 'typing']) on(type, render);
  onLocaleChange(render);
  render();
}

function preview(chat) {
  const last = chat.last;
  const typing = state.typing.get(chat.id);
  if (typing?.size) return { text: t('chat.typingShort'), cls: 'is-typing' };
  if (!last) return { text: chat.kind === 'group' ? t('list.newGroup') : t('list.empty'), cls: 'muted' };
  if (last.sys) return { text: systemText(last), cls: 'muted' };
  let text = cachedText(chat.id, last.seq);
  if (text === undefined && last.env) {
    // Not decrypted yet: do it and draw again.
    textOf(chat.id, last).then(x => { if (x !== undefined) render(); });
    text = state.key ? '…' : t('list.locked');
  } else if (text === null) {
    text = t('chat.unreadable');
  }
  const mine = last.from === state.me?.handle;
  const who = mine ? t('word.youShort') + ': ' : chat.kind === 'group' ? nameOf(last.from) + ': ' : '';
  return { text: who + text.replace(/\s+/g, ' '), cls: '' };
}

function render() {
  if (!state.me) return;
  const q = filter.value.trim().toLowerCase();
  const chats = [...state.chats.values()]
    .sort((a, b) => (b.at || 0) - (a.at || 0))
    .filter(c => SHOW[show](c) && (!q || chatTitle(c).toLowerCase().includes(q)));
  const unread = [...state.chats.values()].filter(c => c.unread > 0).length;
  chips.querySelector('.chip-count').textContent = unread ? ` · ${unread}` : '';
  list.replaceChildren(...chats.map(chat => {
    const partner = chat.kind === 'direct' ? member(partnerOf(chat)) : null;
    const title = chatTitle(chat);
    const p = preview(chat);
    return h('li', null, h('button.chat-row' + (chat.id === state.open ? '.active' : '') + (chat.unread ? '.unread' : ''),
      { dataset: { chat: chat.id }, type: 'button', 'aria-current': chat.id === state.open ? 'true' : null },
      chat.kind === 'group' ? avatar(title, chat.id, { group: true }) : avatar(title, partner?.handle || chat.id),
      h('span.row-main',
        h('span.row-top', h('span.row-title', title), h('span.row-time', chat.last ? shortTime(chat.last.at) : '')),
        h('span.row-bottom', h('span.row-preview.' + (p.cls || 'plain'), p.text),
          chat.unread ? h('span.badge.rounded-pill.text-bg-primary', { 'aria-label': t('list.unread', { count: chat.unread }) }, String(chat.unread > 99 ? '99+' : chat.unread)) : null))));
  }));
  $('#list-empty').classList.toggle('hidden', state.chats.size > 0);
  chips.classList.toggle('hidden', state.chats.size === 0);
  const nomatch = $('#list-nomatch');
  nomatch.classList.toggle('hidden', !(state.chats.size && !chats.length));
  nomatch.textContent = show === 'unread' && !q ? t('list.allRead') : t('list.noMatch');
}
