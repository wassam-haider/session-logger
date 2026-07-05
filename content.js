// content.js — Session Logger
// Confirmed selectors and inject methods via console testing:
// Claude:  .tiptap.ProseMirror  → ClipboardEvent('paste')
// ChatGPT: #prompt-textarea     → ClipboardEvent('paste')
// Gemini:  .ql-editor           → execCommand('insertText')

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.action === 'pastePrompt') {
    const ok = pastePrompt(msg.prompt);
    sendResponse({ ok });
  }
  if (msg.action === 'copyResponse') {
    const text = getLastResponse();
    sendResponse(text ? { ok: true, text } : { ok: false });
  }
  return true;
});

// ── Paste prompt ──────────────────────────────────────────────────────────────
function pastePrompt(prompt) {
  const host = location.hostname;
  let el;
  if (host.includes('claude.ai')) {
    el = document.querySelector('.tiptap.ProseMirror[contenteditable="true"]');
  } else if (host.includes('chatgpt.com')) {
    el = document.querySelector('#prompt-textarea');
  } else if (host.includes('gemini.google.com')) {
    el = document.querySelector('.ql-editor');
  }
  if (!el) return false;

  el.focus();

  if (host.includes('gemini.google.com')) {
    document.execCommand('selectAll', false, null);
    document.execCommand('insertText', false, prompt);
  } else {
    // Claude + ChatGPT: both ProseMirror-based, ClipboardEvent works
    const dt = new DataTransfer();
    dt.setData('text/plain', prompt);
    el.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true, cancelable: true, clipboardData: dt
    }));
  }
  return true;
}

// ── Get last AI response ──────────────────────────────────────────────────────
function getLastResponse() {
  const host = location.hostname;
  let selectors;
  if (host.includes('claude.ai')) {
    selectors = [
      '[data-testid="bot-message"]',
      '.font-claude-message',
      '[data-message-author-role="assistant"]',
    ];
  } else if (host.includes('chatgpt.com')) {
    selectors = [
      '[data-message-author-role="assistant"] .markdown',
      '[data-message-author-role="assistant"]',
    ];
  } else if (host.includes('gemini.google.com')) {
    selectors = [
      'model-response .response-content',
      '.model-response-text',
      'message-content',
    ];
  } else {
    return null;
  }
  for (const sel of selectors) {
    const els = [...document.querySelectorAll(sel)];
    if (els.length) {
      const text = els[els.length - 1].innerText.trim();
      if (text.length > 30) return text;
    }
  }
  return null;
}
