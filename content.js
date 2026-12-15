// Reads what YouTube already shows on the page. No keys, no private endpoints.
(() => {
  if (globalThis.__ycaLoaded) return;
  globalThis.__ycaLoaded = true;

  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();

  async function until(fn, timeout = 8000, step = 150) {
    const end = Date.now() + timeout;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(step);
    }
  }

  function videoId() {
    const u = new URL(location.href);
    return u.pathname === '/watch' ? u.searchParams.get('v') : u.pathname.match(/^\/(?:shorts|live)\/([\w-]{11})/)?.[1] || null;
  }

  // "574,688" -> 574688, "5.7K" -> 5700
  function toNumber(s) {
    const m = clean(s).match(/(\d[\d.,   ]*)\s*([KMB])?/i);
    if (!m) return null;
    if (m[2]) return Math.round(parseFloat(m[1].replace(',', '.')) * { K: 1e3, M: 1e6, B: 1e9 }[m[2].toUpperCase()]);
    return Number(m[1].replace(/\D/g, ''));
  }

  function toSeconds(stamp) {
    return stamp.trim().split(':').reduce((t, n) => t * 60 + Number(n), 0);
  }

  // After a click the address changes first and the page about a second later. Until then the title,
  // numbers, comments and transcript still belong to the previous video, so wait for YouTube's own marker.
  const pageFor = (id) => until(() => {
    const el = $('ytd-watch-metadata');
    const shown = el?.getAttribute('video-id');
    return el && (!shown || shown === id) && clean($('h1', el)?.textContent) && el;
  }, 10000);

  async function getVideo() {
    const id = videoId();
    if (!id) return { id: null };
    const short = location.pathname.startsWith('/shorts/');
    const root = short ? null : await pageFor(id);
    if (videoId() !== id) return { id: null };
    if (!root) return { id, short, partial: !short, title: document.title.replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, ''), chapters: [] };

    // Not #info-container: its rolling counter holds every digit from 0 to 9, hidden.
    const info = clean($('ytd-watch-info-text tp-yt-paper-tooltip', root)?.textContent);
    const views = info.match(/^\d[\d.,\u00a0\u202f ]*/)?.[0] || $('#view-count', root)?.ariaLabel;
    const like = $('like-button-view-model button', root);
    const seen = new Set();
    const chapters = $$('ytd-macro-markers-list-item-renderer').map((el) => ({
      time: clean($('#time', el)?.textContent), title: clean($('h4, .macro-markers', el)?.textContent),
    })).filter((c) => /^[\d:]+$/.test(c.time) && c.title && !seen.has(c.time) && seen.add(c.time));
    return {
      id,
      short,
      title: clean($('h1', root).textContent),
      channel: clean($('ytd-channel-name a', root)?.textContent),
      subscribers: clean($('#owner-sub-count', root)?.textContent),
      info,
      views: toNumber(views),
      likes: /\d/.test(like?.ariaLabel || '') ? toNumber(like.ariaLabel.match(/\d[\d.,   ]*/)[0]) : null,
      commentCount: toNumber($('ytd-comments-header-renderer #count')?.textContent),
      description: ($('ytd-text-inline-expander yt-attributed-string, #description-inline-expander', root)?.textContent || '').trim().slice(0, 3000),
      chapters,
      // YouTube's own note on some channels, such as "From an accredited US hospital".
      sourceLabel: ($$('ytd-info-panel-content-renderer').find((e) => e.offsetParent)?.innerText || '').trim().split('\n')[0].trim(),
      paid: !!clean($('.ytp-paid-content-overlay')?.textContent),
    };
  }

  const SEGMENTS = 'transcript-segment-view-model, ytd-transcript-segment-renderer';
  const readSegments = () => $$(SEGMENTS).map((el) => ({
    t: toSeconds($('.ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp', el)?.textContent || '0'),
    text: clean($('.ytAttributedStringHost, .segment-text', el)?.textContent),
  })).filter((s) => s.text);
  const signature = () => readSegments().slice(0, 5).map((s) => s.text).join('|');

  let lastRead = { id: null, sig: '' };

  async function getTranscript() {
    const id = videoId();
    if (location.pathname.startsWith('/shorts/')) return { error: 'short' };
    await pageFor(id);
    const button = await until(() => $('ytd-watch-metadata ytd-video-description-transcript-section-renderer button')
      || $('ytd-video-description-transcript-section-renderer button'), 6000);
    const wasOpen = $$(SEGMENTS).some((el) => el.offsetParent);
    if (!button && !wasOpen) return { error: 'none' };
    if (!wasOpen) button.click();

    // After moving between videos YouTube can briefly keep the previous video's lines.
    const stale = () => lastRead.id && lastRead.id !== id && signature() === lastRead.sig;
    let count = -1;
    const ready = await until(() => {
      const n = $$(SEGMENTS).length;
      const settled = n > 0 && n === count && !stale();
      count = n;
      return settled;
    }, 12000, 400);
    if (videoId() !== id) return { error: 'changed' };
    const segments = ready ? readSegments() : [];
    if (segments.length) lastRead = { id, sig: signature() };
    if (!wasOpen) {
      const panel = $(SEGMENTS)?.closest('ytd-engagement-panel-section-list-renderer')
        || $('ytd-engagement-panel-section-list-renderer[visibility$="EXPANDED"]');
      $('#visibility-button button', panel || document.createElement('i'))?.click();
    }
    return segments.length ? { id, segments } : { error: 'empty' };
  }

  const readComments = () => $$('ytd-comments ytd-comment-thread-renderer').map((el) => ({
    author: clean($('#author-text', el)?.textContent),
    text: ($('#content-text', el)?.innerText || '').trim(),
    likes: toNumber($('#vote-count-middle', el)?.textContent) || 0,
    when: clean($('#published-time-text', el)?.textContent),
  })).filter((c) => c.text);

  async function getComments(max) {
    const id = videoId();
    if (location.pathname.startsWith('/shorts/')) return { error: 'short' };
    await pageFor(id);
    const section = await until(() => $('ytd-comments'));
    if (!section) return { error: 'none' };
    const back = window.scrollY;
    const stillHere = () => videoId() === id;
    try {
      section.scrollIntoView();
      await until(() => $('ytd-comments ytd-comment-thread-renderer, ytd-comments ytd-message-renderer') || !stillHere(), 10000);
      let idle = 0;
      while (stillHere() && idle < 3) {
        const n = readComments().length;
        if (n >= max) break;
        const more = $$('ytd-comments ytd-continuation-item-renderer').filter((e) => e.offsetParent && !e.closest('ytd-comment-thread-renderer')).at(-1);
        // No loader means either the end of the list or that YouTube is still drawing, so look again.
        more?.scrollIntoView();
        const grew = await until(() => readComments().length > n || !stillHere(), more ? 4000 : 1000);
        idle = grew ? 0 : idle + 1;
      }
    } finally {
      window.scrollTo(0, stillHere() ? back : 0);
    }
    if (!stillHere()) return { error: 'changed' };
    const comments = readComments().slice(0, max);
    return comments.length
      ? { id, comments, total: toNumber($('ytd-comments-header-renderer #count')?.textContent) }
      : { error: 'none' };
  }

  function player() {
    return $('#movie_player video, #shorts-player video, video');
  }

  let seekTurn = 0;
  const actions = {
    video: getVideo,
    transcript: getTranscript,
    comments: (m) => getComments(m.max),
    time: () => ($('.ad-showing') ? { t: null, ad: true } : { t: player()?.currentTime ?? null }),
    seek: async (m) => {
      // Ads play in the same element, so wait for the video itself. A newer click replaces this one.
      const turn = ++seekTurn;
      const id = videoId();
      const ready = await until(() => turn !== seekTurn || videoId() !== id || !$('.ad-showing'), 120000, 300);
      if (!ready || turn !== seekTurn || videoId() !== id) return {};
      const v = player();
      if (v) { v.currentTime = m.t; v.play().catch(() => {}); }
      return {};
    },
  };

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (!Object.hasOwn(actions, msg?.type)) return false;
    Promise.resolve().then(() => actions[msg.type](msg)).then(reply, (e) => reply({ error: String(e?.message || e) }));
    return true;
  });

  function addButton() {
    if (location.pathname !== '/watch' || $('#yca-ask')) return;
    const bar = $('ytd-watch-metadata #owner');
    if (!bar) return;
    const b = document.createElement('button');
    b.id = 'yca-ask';
    b.type = 'button';
    b.textContent = 'Ask';
    b.title = 'Ask about this video';
    b.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'open-panel' }));
    const css = document.createElement('style');
    css.textContent = `
      #yca-ask { height: 36px; padding: 0 16px; margin-left: 8px; border: 0; border-radius: 18px; cursor: pointer; flex: none;
        font: 500 14px/36px Roboto, Arial, sans-serif; background: #f2f2f2; color: #0f0f0f; }
      #yca-ask:hover { background: #e5e5e5; }
      html[dark] #yca-ask { background: #272727; color: #f1f1f1; }
      html[dark] #yca-ask:hover { background: #3f3f3f; }`;
    b.append(css);
    bar.append(b);
  }
  // This row is drawn late and redrawn on navigation.
  const keep = setInterval(() => {
    if (!chrome.runtime?.id) clearInterval(keep); // extension was reloaded
    else addButton();
  }, 1000);
  addButton();
})();
