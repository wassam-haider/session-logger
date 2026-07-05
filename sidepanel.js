// sidepanel.js — Session Logger
//
// This replaces popup.js. The two problems that were happening before:
//
//  1. "My input disappears after site change"
//  2. "After I paste + press Send, the extension resets to step 1"
//
// Both had the same cause: a `default_popup` is destroyed and its JS state
// wiped the instant it loses focus (e.g. the moment you click into the page
// to hit Send). Reopening it runs this script from scratch with no memory
// of what step you were on.
//
// Fix: this UI now lives in a SIDE PANEL, which stays alive across tab
// clicks/navigation. On top of that, ALL flow state (which step is done,
// the captured text, GitHub settings) is persisted to chrome.storage.local
// and restored on load — so even if the panel *does* get closed/reloaded
// (browser restart, manual close), you pick back up exactly where you left off
// instead of starting over.

const $ = id => document.getElementById(id);

const FLOW_KEY = 'flowState'; // { step: 1|2|3, capturedText, updatedAt }

function setStatus(msg, type = '') {
  const el = $('status');
  el.textContent = msg;
  el.className = 'status ' + type;
}

function setStepUI(step, capturedTextLen) {
  // step meaning: 1 = nothing done yet (default), 2 = prompt pasted, 3 = response captured
  const reset = (btnId, num) => {
    $(btnId).classList.remove('done');
    $(btnId).querySelector('.step-num').textContent = num;
  };
  reset('btnPaste', '1');
  reset('btnCopy', '2');
  reset('btnUpload', '3');
  $('btnCopy').disabled = true;
  $('btnUpload').disabled = true;

  if (step >= 2) {
    $('btnPaste').classList.add('done');
    $('btnPaste').querySelector('.step-num').textContent = '✓';
    $('btnCopy').disabled = false;
  }
  if (step >= 3) {
    $('btnCopy').classList.add('done');
    $('btnCopy').querySelector('.step-num').textContent = '✓';
    $('btnUpload').disabled = false;
  }

  if (step === 2) setStatus('Prompt injected earlier. Once the AI has fully replied, click Step 2.', 'info');
  else if (step === 3) setStatus(`Response captured (${capturedTextLen || 0} chars). Click Step 3 to upload.`, 'info');
}

async function saveFlow(step, capturedText) {
  await chrome.storage.local.set({
    [FLOW_KEY]: { step, capturedText: capturedText ?? null, updatedAt: Date.now() }
  });
}

async function clearFlow() {
  await chrome.storage.local.remove(FLOW_KEY);
  setStepUI(1);
  setStatus('Flow reset. Ready. Fill in GitHub settings, then click Step 1.', '');
}

$('btnReset').addEventListener('click', clearFlow);

// ── Restore GitHub settings + flow state on load ────────────────────────────
function saveSettings() {
  chrome.storage.local.set({
    ghUser:   $('ghUser').value.trim(),
    ghRepo:   $('ghRepo').value.trim(),
    ghFolder: $('ghFolder').value.trim(),
    ghToken:  $('ghToken').value.trim()
  });
}

(async function init() {
  const data = await chrome.storage.local.get(
    ['ghUser', 'ghRepo', 'ghFolder', 'ghToken', FLOW_KEY]
  );
  if (data.ghUser)   $('ghUser').value   = data.ghUser;
  if (data.ghRepo)   $('ghRepo').value   = data.ghRepo;
  if (data.ghFolder) $('ghFolder').value = data.ghFolder;
  if (data.ghToken)  $('ghToken').value  = data.ghToken;

  const flow = data[FLOW_KEY];
  if (flow && flow.step > 1) {
    setStepUI(flow.step, flow.capturedText?.length);
  } else {
    setStepUI(1);
  }

  updateCacheInfo();
})();

// Save on every keystroke AND on blur/change, so autofill or fast typing
// followed by an immediate tab switch never loses data.
['ghUser', 'ghRepo', 'ghFolder', 'ghToken'].forEach(id => {
  $(id).addEventListener('input', saveSettings);
  $(id).addEventListener('change', saveSettings);
  $(id).addEventListener('blur', saveSettings);
});

// ── Step 1: Paste prompt ─────────────────────────────────────────────────────
const SUMMARY_PROMPT = `This work session is ending. Summarize everything accomplished in THIS chat session only (not the whole project history — just today). Output a single concise document:

1. **Header** — date, time, your name, which AI tool/chat this is.
2. **Worked On Today** — 3-6 bullets max, what was actually done.
3. **Decisions Made** — any choices locked in this session, one line each.
4. **Outputs Produced** — files, code, diagrams, or documents created or changed today, named specifically.
5. **Still Open** — anything started but not finished, or anything that came up but wasn't resolved.
6. **For Next Session** — one or two lines on where to pick up.

Keep it short — this is a changelog entry, not a report. End with this footer:

---
File: session_[YYYYMMDD]_[NN].txt
Generated: [date] [time]
By: [your name]
Serial: [NN - increment from last file in /sessions folder]
---`;

$('btnPaste').addEventListener('click', async () => {
  setStatus('Injecting prompt into chat…', 'info');

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  chrome.tabs.sendMessage(tab.id, { action: 'pastePrompt', prompt: SUMMARY_PROMPT }, async res => {
    if (chrome.runtime.lastError || !res?.ok) {
      setStatus('Injection failed. Click inside the chat input box first, then try again.', 'err');
      return;
    }
    await saveFlow(2, null);
    setStepUI(2);
    setStatus('Prompt injected! Send it in the chat. Come back and click Step 2 once it has fully replied.', 'ok');
  });
});

// ── Step 2: Copy AI response ─────────────────────────────────────────────────
$('btnCopy').addEventListener('click', async () => {
  setStatus('Reading last AI response…', 'info');

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  chrome.tabs.sendMessage(tab.id, { action: 'copyResponse' }, async res => {
    if (chrome.runtime.lastError || !res?.ok) {
      setStatus('No response found. Make sure the AI has finished replying.', 'err');
      return;
    }
    await saveFlow(3, res.text);
    setStepUI(3, res.text.length);
    setStatus(`Response captured (${res.text.length} chars). Click Step 3 to upload.`, 'ok');
  });
});

// ── Step 3: Upload to GitHub ──────────────────────────────────────────────────
$('btnUpload').addEventListener('click', async () => {
  const user   = $('ghUser').value.trim();
  const repo   = $('ghRepo').value.trim();
  const folder = $('ghFolder').value.trim() || 'sessions';
  const token  = $('ghToken').value.trim();

  if (!user || !repo || !token) {
    setStatus('Fill in GitHub username, repo name, and token first.', 'err');
    return;
  }

  const data = await chrome.storage.local.get(FLOW_KEY);
  const text = data[FLOW_KEY]?.capturedText;
  if (!text) {
    setStatus('No captured text. Run Step 2 first.', 'err');
    return;
  }

  setStatus('Uploading to GitHub…', 'info');

  let serial = '01';
  try {
    const listRes = await fetch(
      `https://api.github.com/repos/${user}/${repo}/contents/${folder}`,
      { headers: { Authorization: `token ${token}`, Accept: 'application/vnd.github.v3+json' } }
    );
    if (listRes.ok) {
      const files = await listRes.json();
      const nums = files
        .map(f => f.name.match(/_(\d{2})\.txt$/))
        .filter(Boolean)
        .map(m => parseInt(m[1], 10));
      if (nums.length) serial = String(Math.max(...nums) + 1).padStart(2, '0');
    }
  } catch (_) {}

  const today   = new Date();
  const dateStr = today.toISOString().slice(0, 10).replace(/-/g, '');
  const filename = `session_${dateStr}_${serial}.txt`;
  const path     = `${folder}/${filename}`;
  const content  = btoa(unescape(encodeURIComponent(text)));

  try {
    const uploadRes = await fetch(
      `https://api.github.com/repos/${user}/${repo}/contents/${path}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `token ${token}`,
          Accept: 'application/vnd.github.v3+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ message: `session log: ${filename}`, content })
      }
    );

    if (!uploadRes.ok) {
      const err = await uploadRes.json();
      setStatus('GitHub error: ' + (err.message || uploadRes.status), 'err');
      return;
    }

    setStatus(`Uploaded → ${path} ✓`, 'ok');

    setTimeout(async () => {
      await clearFlow();
      setStatus('Done! Ready for next session.', 'ok');
    }, 2500);

  } catch (e) {
    setStatus('Upload failed: ' + e.message, 'err');
  }
});

// ── Session log cache + one-click attach ────────────────────────────────────
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 min — avoids re-hitting GitHub on rapid re-clicks

function cacheKey(user, repo, folder) {
  return `logcache_${user}_${repo}_${folder}`;
}

async function updateCacheInfo() {
  const user   = $('ghUser').value.trim();
  const repo   = $('ghRepo').value.trim();
  const folder = $('ghFolder').value.trim() || 'sessions';
  if (!user || !repo) { $('cacheInfo').textContent = ''; return; }

  const key = cacheKey(user, repo, folder);
  const stored = await chrome.storage.local.get(key);
  const cache = stored[key];
  if (cache) {
    const count = Object.keys(cache.files).length;
    $('cacheInfo').textContent = `(${count} cached)`;
  } else {
    $('cacheInfo').textContent = '(none cached)';
  }
}
['ghUser', 'ghRepo', 'ghFolder'].forEach(id => $(id).addEventListener('change', updateCacheInfo));

// Fetch folder listing, diff against cache by sha, only download changed/new files
async function fetchAndMergeLogs(user, repo, folder, token) {
  const key = cacheKey(user, repo, folder);
  const stored = await chrome.storage.local.get(key);
  const cache = stored[key] || { files: {}, lastFetched: 0 };

  const listRes = await fetch(
    `https://api.github.com/repos/${user}/${repo}/contents/${folder}`,
    { headers: { Authorization: `token ${token}`, Accept: 'application/vnd.github.v3+json' } }
  );
  if (!listRes.ok) {
    if (listRes.status === 404) throw new Error(`Folder "${folder}" not found in repo.`);
    throw new Error(`GitHub list error: ${listRes.status}`);
  }

  const items = await listRes.json();
  const logFiles = items.filter(f =>
    f.type === 'file' && (f.name.endsWith('.txt') || f.name.endsWith('.md'))
  );

  const toFetch = logFiles.filter(f => !cache.files[f.name] || cache.files[f.name].sha !== f.sha);

  if (toFetch.length) {
    const fetched = await Promise.all(toFetch.map(async f => {
      const res = await fetch(
        `https://api.github.com/repos/${user}/${repo}/contents/${f.path}`,
        { headers: { Authorization: `token ${token}`, Accept: 'application/vnd.github.v3+json' } }
      );
      if (!res.ok) throw new Error(`Failed to fetch ${f.name}: ${res.status}`);
      const json = await res.json();
      const content = decodeURIComponent(escape(atob(json.content.replace(/\n/g, ''))));
      return { name: f.name, sha: f.sha, content };
    }));
    fetched.forEach(f => { cache.files[f.name] = { sha: f.sha, content: f.content }; });
  }

  // Drop files from cache that no longer exist in the repo folder
  const currentNames = new Set(logFiles.map(f => f.name));
  Object.keys(cache.files).forEach(name => {
    if (!currentNames.has(name)) delete cache.files[name];
  });

  cache.lastFetched = Date.now();
  await chrome.storage.local.set({ [key]: cache });

  return { cache, fetchedCount: toFetch.length, totalCount: logFiles.length };
}

function buildCombinedLogText(cache) {
  const names = Object.keys(cache.files).sort(); // chronological if filenames are date-stamped
  if (!names.length) return '';
  const parts = names.map(name => {
    const { content } = cache.files[name];
    return `=== ${name} ===\n${content.trim()}`;
  });
  return `Here is context from previous session logs:\n\n${parts.join('\n\n')}`;
}

$('btnAttachLogs').addEventListener('click', async () => {
  const user   = $('ghUser').value.trim();
  const repo   = $('ghRepo').value.trim();
  const folder = $('ghFolder').value.trim() || 'sessions';
  const token  = $('ghToken').value.trim();

  if (!user || !repo || !token) {
    setStatus('Fill in GitHub username, repo name, and token first.', 'err');
    return;
  }

  setStatus('Checking session log cache…', 'info');

  try {
    const key = cacheKey(user, repo, folder);
    const stored = await chrome.storage.local.get(key);
    const existing = stored[key];
    const isFresh = existing && (Date.now() - existing.lastFetched < CACHE_TTL_MS);

    let cache;
    if (isFresh) {
      cache = existing;
      setStatus('Using cached logs (fresh). Pasting into chat…', 'info');
    } else {
      setStatus('Syncing logs from GitHub…', 'info');
      const result = await fetchAndMergeLogs(user, repo, folder, token);
      cache = result.cache;
      setStatus(`Synced ${result.fetchedCount} new/changed of ${result.totalCount} logs. Pasting…`, 'info');
    }

    const combined = buildCombinedLogText(cache);
    if (!combined) {
      setStatus('No .txt/.md session logs found in that folder.', 'err');
      return;
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    chrome.tabs.sendMessage(tab.id, { action: 'pastePrompt', prompt: combined }, res => {
      if (chrome.runtime.lastError || !res?.ok) {
        setStatus('Paste failed. Click inside the chat input box first, then retry.', 'err');
        return;
      }
      const count = Object.keys(cache.files).length;
      setStatus(`Attached ${count} session log(s) to chat ✓`, 'ok');
      updateCacheInfo();
    });

  } catch (e) {
    setStatus('Error: ' + e.message, 'err');
  }
});
