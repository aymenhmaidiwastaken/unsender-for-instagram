(() => {
  if (window.__igUnsendInjected) return;
  window.__igUnsendInjected = true;
  window.__igUnsendRunning = false;

  let unsendCount = 0;
  let overlay = null;

  function createOverlay() {
    if (overlay) overlay.remove();
    overlay = document.createElement('div');
    overlay.id = 'ig-unsend-overlay';
    overlay.innerHTML = `Unsending... <span class="count">0</span> removed`;
    document.body.appendChild(overlay);
  }

  function updateOverlay(count, text) {
    if (!overlay) return;
    overlay.innerHTML = `${text || 'Unsending...'} <span class="count">${count}</span> removed`;
  }

  function removeOverlay() {
    if (overlay) { overlay.remove(); overlay = null; }
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function randomDelay(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  // Fire a realistic pointer + mouse event at the center of an element
  function fireMouseEvent(el, type, extra = {}) {
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const common = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x + window.screenX,
      screenY: y + window.screenY,
      ...extra
    };
    el.dispatchEvent(new PointerEvent(type.replace('mouse', 'pointer'), { ...common, pointerId: 1, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent(type, common));
  }

  // Trigger React's internal hover/enter handlers by calling props directly
  function triggerReactHover(el) {
    const propsKey = Object.keys(el).find(k => k.startsWith('__reactProps$'));
    if (propsKey) {
      const props = el[propsKey];
      const fakeEvent = {
        type: 'pointerenter', target: el, currentTarget: el,
        preventDefault() {}, stopPropagation() {}, nativeEvent: new Event('pointerenter')
      };
      try { if (props.onPointerEnter) props.onPointerEnter(fakeEvent); } catch (e) {}
      try { if (props.onMouseEnter) props.onMouseEnter({ ...fakeEvent, type: 'mouseenter' }); } catch (e) {}
      try { if (props.onMouseOver) props.onMouseOver({ ...fakeEvent, type: 'mouseover' }); } catch (e) {}
      return true;
    }
    return false;
  }

  // Walk up from an element and trigger React hover on each ancestor
  async function triggerHoverChain(el, maxDepth = 10) {
    let current = el;
    for (let i = 0; i < maxDepth && current; i++) {
      triggerReactHover(current);
      // Also dispatch native events as fallback
      fireMouseEvent(current, 'mouseover');
      fireMouseEvent(current, 'mousemove');
      current = current.parentElement;
    }
  }

  // Get the scrollable chat container
  function getScrollContainer() {
    const main = document.querySelector('[role="main"]');
    if (!main) return null;
    let best = null;
    let bestHeight = 0;
    main.querySelectorAll('div').forEach(div => {
      if (div.scrollHeight > div.clientHeight && div.clientHeight > bestHeight && div.clientHeight > 200) {
        bestHeight = div.clientHeight;
        best = div;
      }
    });
    return best;
  }

  // Get all message rows (full-width flex divs that hold individual messages)
  function getMessageRows() {
    const scrollContainer = getScrollContainer();
    if (!scrollContainer) return [];

    const containerWidth = scrollContainer.clientWidth;
    const candidates = [];

    scrollContainer.querySelectorAll('div').forEach(div => {
      const cs = getComputedStyle(div);
      if (
        cs.display === 'flex' &&
        (cs.justifyContent === 'flex-end' || cs.justifyContent === 'flex-start') &&
        cs.alignItems === 'flex-end' &&
        div.offsetWidth > containerWidth * 0.8 &&
        div.offsetHeight > 5 &&
        div.offsetHeight < 500
      ) {
        // Must contain actual content (text or emoji)
        const text = div.textContent?.trim();
        // Also check for images/videos/svgs (media messages)
        const hasMedia = div.querySelector('img, video, audio, canvas');
        if ((text && text.length > 0) || hasMedia) {
          candidates.push(div);
        }
      }
    });

    // Remove parent elements that contain other matching rows (keep leaf-level)
    const rows = candidates.filter(row =>
      !candidates.some(other => other !== row && row.contains(other))
    );

    return rows;
  }

  // Check if a row is YOUR message (right-aligned via flex-end)
  function isYourMessage(row) {
    const cs = getComputedStyle(row);
    return cs.justifyContent === 'flex-end';
  }

  // Find the actual hoverable message bubble inside a row
  function findMessageBubble(row) {
    const candidates = [];
    row.querySelectorAll('div, span').forEach(el => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10 || rect.width > 600) return;

      const cs = getComputedStyle(el);
      const hasBg = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent';
      const hasRadius = cs.borderRadius && cs.borderRadius !== '0px';
      const hasText = el.textContent?.trim().length > 0;

      // Standard text bubble (colored background + border radius)
      if (hasBg && hasRadius && rect.width > 30 && rect.height > 15) {
        candidates.push({ el, area: rect.width * rect.height, priority: 1 });
      }
      // Emoji message (large font, no bubble background, but has text)
      else if (hasText && rect.height >= 20 && !hasBg) {
        candidates.push({ el, area: rect.width * rect.height, priority: 2 });
      }
    });

    // Sort: prefer priority 1 (real bubbles), then smallest area
    candidates.sort((a, b) => a.priority - b.priority || a.area - b.area);

    if (candidates.length > 0) {
      return candidates[0].el;
    }

    // Last resort: return the row itself as the hover target
    return row;
  }

  // Find "Unsend" text in any visible menu/dialog
  function findUnsendOption() {
    const unsendTexts = [
      'unsend', 'annuler l\'envoi', 'supprimer', 'zurückrufen',
      'cancelar envío', 'cancelar envio', 'retirar', 'geri al',
      'ongedaan maken', 'отменить отправку', 'إلغاء الإرسال'
    ];

    // Check all visible text on page in clickable elements
    const clickables = document.querySelectorAll(
      '[role="dialog"] button, [role="dialog"] [role="button"], ' +
      '[role="menu"] [role="menuitem"], [role="listbox"] [role="option"], ' +
      'button, [role="button"], [role="menuitem"]'
    );

    for (const el of clickables) {
      const text = el.textContent.trim().toLowerCase();
      if (unsendTexts.includes(text)) {
        return el;
      }
    }

    // Search all spans as fallback
    for (const span of document.querySelectorAll('span')) {
      const text = span.textContent.trim().toLowerCase();
      if (unsendTexts.includes(text)) {
        const parent = span.closest('button, [role="button"], [role="menuitem"], div[tabindex]') || span;
        return parent;
      }
    }

    return null;
  }

  async function closeAnyPopup() {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    await sleep(200);
    document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    await sleep(400);
  }

  // Find the "See more options" / "..." button via its SVG aria-label
  function findMoreButton() {
    const svg = document.querySelector('svg[aria-label^="See more options"]');
    if (svg) {
      const btn = svg.closest('[role="button"]');
      if (btn) return btn;
    }
    return null;
  }

  async function tryUnsendMessage(row) {
    const bubble = findMessageBubble(row);
    if (!bubble) {
      return 'skip';
    }

    // Scroll into view
    bubble.scrollIntoView({ behavior: 'instant', block: 'center' });
    await sleep(400);

    // Strategy 1: Trigger React hover on bubble and ancestors
    await triggerHoverChain(bubble);
    await sleep(600);

    let moreBtn = findMoreButton();

    // Strategy 2: Try triggering on row and its descendants
    if (!moreBtn) {
      await triggerHoverChain(row);
      await sleep(400);

      // Also try all divs between row and bubble
      let el = bubble;
      while (el && el !== row) {
        triggerReactHover(el);
        await sleep(100);
        moreBtn = findMoreButton();
        if (moreBtn) break;
        el = el.parentElement;
      }
    }

    if (!moreBtn) {
      moreBtn = findMoreButton();
    }

    if (moreBtn) {
      moreBtn.click();
      await sleep(800);

      // Find "Unsend" option - look for the span or SVG with exact text
      const unsendBtn = findUnsendOption();
      if (unsendBtn) {
        unsendBtn.click();
        await sleep(800);

        // Find confirm button: <button>Unsend</button>
        const confirmBtn = document.querySelector('button');
        const allBtns = document.querySelectorAll('button');
        for (const btn of allBtns) {
          if (btn.textContent.trim() === 'Unsend') {
            btn.click();
            await sleep(500);
            return 'success';
          }
        }
        // Fallback: try findUnsendOption again
        const confirm2 = findUnsendOption();
        if (confirm2) { confirm2.click(); await sleep(500); }
        return 'success';
      }
      await closeAnyPopup();
      return 'not_yours';
    }

    return 'fail';
  }

  async function startUnsending(minDelay, maxDelay) {
    window.__igUnsendRunning = true;
    unsendCount = 0;
    createOverlay();

    const scrollContainer = getScrollContainer();

    if (!scrollContainer) {
      console.error('[IG Unsend] No scrollable chat container found. Are you in a DM conversation?');
      updateOverlay(0, 'Error: no chat found!');
      window.__igUnsendRunning = false;
      return;
    }

    // Detect scroll direction: column-reverse means scrollTop goes negative to scroll up
    const isReversed = getComputedStyle(scrollContainer).flexDirection === 'column-reverse';

    // Scroll to bottom first (most recent messages)
    scrollContainer.scrollTop = isReversed ? 0 : scrollContainer.scrollHeight;
    await sleep(1500);

    let consecutiveFails = 0;
    let emptyScrollStreak = 0;
    const maxEmptyScrollStreak = 15;
    let reachedTopCount = 0;

    // Helper: wait for new messages to load after scrolling
    async function waitForNewContent(prevRowCount, maxWaitMs = 6000) {
      const pollInterval = 500;
      let waited = 0;
      while (waited < maxWaitMs) {
        await sleep(pollInterval);
        waited += pollInterval;
        const currentRows = getMessageRows();
        if (currentRows.length !== prevRowCount) {
          return true;
        }
      }
      return false;
    }

    // Helper: check if we're at the oldest messages (top of chat)
    function isAtTop(sc) {
      if (isReversed) {
        // column-reverse: top is the most negative scrollTop
        const maxNeg = -(sc.scrollHeight - sc.clientHeight);
        return sc.scrollTop <= maxNeg + 5;
      }
      return sc.scrollTop <= 1;
    }

    // Helper: scroll up one step and wait for content
    async function scrollUpAndWait() {
      const sc = getScrollContainer();
      if (!sc) return false;

      // Re-check if reversed (in case container changed)
      const reversed = getComputedStyle(sc).flexDirection === 'column-reverse';
      const prevRowCount = getMessageRows().length;
      const prevScrollTop = sc.scrollTop;
      const scrollStep = sc.clientHeight * 1.5;

      let newScrollTop;
      if (reversed) {
        // Negative = older messages
        const minScroll = -(sc.scrollHeight - sc.clientHeight);
        newScrollTop = Math.max(minScroll, sc.scrollTop - scrollStep);
      } else {
        newScrollTop = Math.max(0, sc.scrollTop - scrollStep);
      }

      updateOverlay(unsendCount, 'Scrolling up...');

      if (isAtTop(sc)) {
        // Already at top — nudge to trigger load
        sc.scrollTop = reversed ? sc.scrollTop + 200 : sc.scrollTop - 200;
        await sleep(500);
        sc.scrollTop = prevScrollTop;
        await sleep(3000);
        reachedTopCount++;

        const loaded = await waitForNewContent(prevRowCount, 6000);
        return loaded;
      }

      sc.scrollTop = newScrollTop;

      // Wait for Instagram to lazy-load messages
      const loaded = await waitForNewContent(prevRowCount, 6000);

      if (isAtTop(sc)) {
        await sleep(3000);
        reachedTopCount++;
      }

      return loaded;
    }

    // Helper: check if there are any of YOUR untried messages in current view
    function findYourUntriedMessages() {
      const rows = getMessageRows();
      return rows.filter(r => !r.dataset.igTried && isYourMessage(r));
    }

    while (window.__igUnsendRunning) {
      // Get current messages
      let yourMessages = findYourUntriedMessages();

      // If no messages of yours visible, scroll up to find them
      if (yourMessages.length === 0) {
        const allRows = getMessageRows();
        const untriedRows = allRows.filter(r => !r.dataset.igTried);

        if (untriedRows.length === 0 && allRows.length > 0) {
          // All visible messages tried — scroll up for more
          const loaded = await scrollUpAndWait();
          yourMessages = findYourUntriedMessages();

          if (yourMessages.length === 0) {
            emptyScrollStreak++;

            if (reachedTopCount >= 3 || emptyScrollStreak >= maxEmptyScrollStreak) {
              updateOverlay(unsendCount, 'Done!');
              break;
            }
            continue;
          }
        } else if (allRows.length === 0) {
          // No messages at all — scroll up
          const loaded = await scrollUpAndWait();
          if (!loaded) {
            emptyScrollStreak++;
            if (emptyScrollStreak >= maxEmptyScrollStreak) {
              updateOverlay(unsendCount, 'Done!');
              break;
            }
          }
          continue;
        } else {
          // There are untried rows but none are yours — mark them and scroll
          untriedRows.forEach(r => { r.dataset.igTried = 'true'; });
          continue;
        }
      }

      // Reset streak since we found messages
      emptyScrollStreak = 0;

      // Work from bottom to top on YOUR messages
      let didUnsend = false;
      for (let i = yourMessages.length - 1; i >= 0 && window.__igUnsendRunning; i--) {
        const row = yourMessages[i];

        const result = await tryUnsendMessage(row);

        if (result === 'success') {
          unsendCount++;
          consecutiveFails = 0;
          didUnsend = true;
          updateOverlay(unsendCount, 'Unsending...');

          const delay = randomDelay(minDelay, maxDelay);
          updateOverlay(unsendCount, `Waiting ${Math.round(delay / 1000)}s...`);
          await sleep(delay);
          break; // Re-scan since DOM changed
        } else {
          row.dataset.igTried = 'true';
          consecutiveFails++;
          await sleep(500);
        }
      }

      // If we didn't unsend anything this round, scroll up
      if (!didUnsend) {
        await scrollUpAndWait();
      }

      if (consecutiveFails >= 30) {
        updateOverlay(unsendCount, 'Stopped (too many fails)');
        break;
      }
    }

    window.__igUnsendRunning = false;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'start' && !window.__igUnsendRunning) {
      startUnsending(msg.minDelay || 3000, msg.maxDelay || 7000);
      sendResponse({ status: 'started' });
    } else if (msg.action === 'stop') {
      window.__igUnsendRunning = false;
      updateOverlay(unsendCount, 'Stopped.');
      setTimeout(removeOverlay, 3000);
      sendResponse({ status: 'stopped' });
    }
  });
})();
