/** Talk to the YouTube tab, adding the page reader if the tab was open before the extension was installed. */
export async function callPage(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    return chrome.tabs.sendMessage(tabId, message);
  }
}

export function idFromUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname !== 'www.youtube.com') return null;
    if (u.pathname === '/watch') return u.searchParams.get('v');
    return u.pathname.match(/^\/(?:shorts|live)\/([\w-]{11})/)?.[1] || null;
  } catch { return null; }
}

/** Official YouTube Data API. Used only when the user has added a key. */
export async function fetchComments(videoId, key, max) {
  const out = [];
  let page = '';
  while (out.length < max) {
    const q = new URLSearchParams({
      part: 'snippet', videoId, order: 'relevance', textFormat: 'plainText', maxResults: String(Math.min(100, max - out.length)),
    });
    if (page) q.set('pageToken', page);
    const res = await fetch(`https://www.googleapis.com/youtube/v3/commentThreads?${q}`, { headers: { 'X-Goog-Api-Key': key } });
    const j = await res.json();
    if (!res.ok) {
      const reason = j.error?.errors?.[0]?.reason;
      throw new Error(reason === 'commentsDisabled' ? 'Comments are turned off for this video.' : `YouTube API: ${j.error?.message || res.status}`);
    }
    for (const it of j.items || []) {
      const s = it.snippet.topLevelComment.snippet;
      out.push({ author: s.authorDisplayName, text: s.textDisplay.trim(), likes: s.likeCount, when: new Date(s.publishedAt).toLocaleDateString() });
    }
    page = j.nextPageToken;
    if (!page) break;
  }
  return out.filter((c) => c.text);
}

// Saved transcripts make repeat visits instant and keep working without a connection.
const KEEP = 40;
export async function cacheGet(id) {
  return (await chrome.storage.local.get(`t:${id}`))[`t:${id}`];
}
export async function cachePut(id, segments) {
  const { saved = [] } = await chrome.storage.local.get('saved');
  const next = [id, ...saved.filter((x) => x !== id)];
  const drop = next.splice(KEEP);
  await chrome.storage.local.remove(drop.map((x) => `t:${x}`));
  await chrome.storage.local.set({ [`t:${id}`]: segments, saved: next });
}
export async function cacheClear() {
  const { saved = [] } = await chrome.storage.local.get('saved');
  await chrome.storage.local.remove([...saved.map((x) => `t:${x}`), 'saved']);
  return saved.length;
}
