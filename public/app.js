const POLL_INTERVAL_MS = 2000;
const COUNTDOWN_TICK_MS = 200;
const DEFAULT_IDLE_LOCK_MS = 30000;
const ACTIVITY_PING_THROTTLE_MS = 5000;
const MAX_MESSAGE_LENGTH = 2000;

const state = {
  screen: 'loading',
  user: null,
  configured: true,
  idleLockMs: DEFAULT_IDLE_LOCK_MS,
  serverOffsetMs: 0,
  messages: [],
  connectionState: 'connected',
  lastActivityLocal: Date.now(),
  lastActivitySentAt: 0,
  sending: false,
  readingInFlight: new Set(),
  pollTimer: null,
  countdownTimer: null,
  idleTimer: null,
  isPolling: false,
};

const els = {
  screens: {
    loading: document.getElementById('screen-loading'),
    welcome: document.getElementById('screen-welcome'),
    password: document.getElementById('screen-password'),
    chat: document.getElementById('screen-chat'),
    lock: document.getElementById('screen-lock'),
    settings: document.getElementById('screen-settings'),
  },
  btnWelcomeContinue: document.getElementById('btn-welcome-continue'),
  btnPasswordBack: document.getElementById('btn-password-back'),
  configWarning: document.getElementById('config-warning'),
  formLogin: document.getElementById('form-login'),
  inputLoginPassword: document.getElementById('input-login-password'),
  btnToggleLoginPassword: document.getElementById('btn-toggle-login-password'),
  loginError: document.getElementById('login-error'),
  btnLoginSubmit: document.getElementById('btn-login-submit'),
  sidebarUserLabel: document.getElementById('sidebar-user-label'),
  sidebarConnection: document.getElementById('sidebar-connection'),
  sidebarConnectionLabel: document.getElementById('sidebar-connection-label'),
  headerConnection: document.getElementById('header-connection'),
  headerConnectionLabel: document.getElementById('header-connection-label'),
  headerPartnerLabel: document.getElementById('header-partner-label'),
  btnSidebarSettings: document.getElementById('btn-sidebar-settings'),
  btnSidebarLock: document.getElementById('btn-sidebar-lock'),
  btnSidebarLogout: document.getElementById('btn-sidebar-logout'),
  btnOpenSettings: document.getElementById('btn-open-settings'),
  messageScroll: document.getElementById('message-scroll'),
  emptyState: document.getElementById('empty-state'),
  messageList: document.getElementById('message-list'),
  chatError: document.getElementById('chat-error'),
  formMessage: document.getElementById('form-message'),
  inputMessage: document.getElementById('input-message'),
  btnSend: document.getElementById('btn-send'),
  charCount: document.getElementById('char-count'),
  lockSubtitle: document.getElementById('lock-subtitle'),
  formUnlock: document.getElementById('form-unlock'),
  inputUnlockPassword: document.getElementById('input-unlock-password'),
  btnToggleUnlockPassword: document.getElementById('btn-toggle-unlock-password'),
  unlockError: document.getElementById('unlock-error'),
  btnUnlockSubmit: document.getElementById('btn-unlock-submit'),
  btnLockLogout: document.getElementById('btn-lock-logout'),
  btnSettingsBack: document.getElementById('btn-settings-back'),
  settingsUserLabel: document.getElementById('settings-user-label'),
  formChangePassword: document.getElementById('form-change-password'),
  inputCurrentPassword: document.getElementById('input-current-password'),
  btnToggleCurrentPassword: document.getElementById('btn-toggle-current-password'),
  inputNewPassword: document.getElementById('input-new-password'),
  btnToggleNewPassword: document.getElementById('btn-toggle-new-password'),
  inputConfirmPassword: document.getElementById('input-confirm-password'),
  passwordChangeError: document.getElementById('password-change-error'),
  passwordChangeSuccess: document.getElementById('password-change-success'),
  btnChangePasswordSubmit: document.getElementById('btn-change-password-submit'),
  btnSettingsLock: document.getElementById('btn-settings-lock'),
  btnSettingsLogout: document.getElementById('btn-settings-logout'),
  settingsError: document.getElementById('settings-error'),
};

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
});

function formatUserLabel(userId) {
  if (userId === 'user1') {
    return 'Person 1';
  }
  if (userId === 'user2') {
    return 'Person 2';
  }
  return 'Participant';
}

function formatPartnerLabel(userId) {
  if (userId === 'user1') {
    return 'With Person 2';
  }
  if (userId === 'user2') {
    return 'With Person 1';
  }
  return 'Private chat';
}

function syncUserLabels() {
  const userLabel = formatUserLabel(state.user);
  els.sidebarUserLabel.textContent = userLabel;
  els.settingsUserLabel.textContent = userLabel;
  els.headerPartnerLabel.textContent = formatPartnerLabel(state.user);
}

function syncServerClock(serverTime) {
  if (typeof serverTime === 'number' && Number.isFinite(serverTime)) {
    state.serverOffsetMs = serverTime - Date.now();
  }
}

function serverNow() {
  return Date.now() + state.serverOffsetMs;
}

function setConnectionState(nextState) {
  state.connectionState = nextState;
  const label =
    nextState === 'connected'
      ? 'Connected'
      : nextState === 'reconnecting'
        ? 'Reconnecting'
        : 'Offline';

  els.headerConnection.dataset.state = nextState;
  els.headerConnectionLabel.textContent = label;
  els.sidebarConnection.dataset.state = nextState;
  els.sidebarConnectionLabel.textContent = label;
}

function setError(element, message) {
  if (!message) {
    element.textContent = '';
    element.hidden = true;
    return;
  }
  element.textContent = message;
  element.hidden = false;
}

function showScreen(name) {
  state.screen = name;
  for (const [key, node] of Object.entries(els.screens)) {
    node.hidden = key !== name;
  }

  if (name === 'chat' || name === 'settings') {
    startSessionTimers();
  } else {
    stopSessionTimers();
  }

  if (name === 'password') {
    setError(els.loginError, '');
    els.inputLoginPassword.value = '';
    els.inputLoginPassword.focus();
  } else if (name === 'lock') {
    setError(els.unlockError, '');
    els.inputUnlockPassword.value = '';
    els.inputUnlockPassword.focus();
  } else if (name === 'chat') {
    setError(els.chatError, '');
    syncUserLabels();
    renderMessages();
    markVisibleIncomingRead();
    scrollToBottom();
  } else if (name === 'settings') {
    setError(els.settingsError, '');
    setError(els.passwordChangeError, '');
    setError(els.passwordChangeSuccess, '');
    els.inputCurrentPassword.value = '';
    els.inputNewPassword.value = '';
    els.inputConfirmPassword.value = '';
    resetPasswordToggle(els.inputCurrentPassword, els.btnToggleCurrentPassword);
    resetPasswordToggle(els.inputNewPassword, els.btnToggleNewPassword);
    syncUserLabels();
  }
}

function resetPasswordToggle(input, button) {
  input.type = 'password';
  button.textContent = 'Show';
  button.setAttribute('aria-label', 'Show password');
  button.setAttribute('aria-pressed', 'false');
}

function bindPasswordToggle(input, button) {
  button.addEventListener('click', () => {
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    button.textContent = showing ? 'Show' : 'Hide';
    button.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    button.setAttribute('aria-pressed', showing ? 'false' : 'true');
  });
}

async function apiRequest(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }

  const response = await fetch(path, {
    method: options.method || 'GET',
    headers,
    body,
    credentials: 'same-origin',
    cache: 'no-store',
  });

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (data && typeof data.serverTime === 'number') {
    syncServerClock(data.serverTime);
  }

  return { ok: response.ok, status: response.status, data };
}

function clearMessagesState() {
  state.messages = [];
  state.readingInFlight.clear();
  els.messageList.replaceChildren();
  els.emptyState.hidden = false;
}

function enterLockScreen(reasonText) {
  els.lockSubtitle.textContent =
    reasonText || 'Enter your password to resume your conversation.';
  clearMessagesState();
  resetPasswordToggle(els.inputUnlockPassword, els.btnToggleUnlockPassword);
  showScreen('lock');
}

function enterSignedOut(target = 'welcome') {
  state.user = null;
  clearMessagesState();
  resetPasswordToggle(els.inputLoginPassword, els.btnToggleLoginPassword);
  showScreen(target);
}

function startSessionTimers() {
  if (!state.pollTimer) {
    state.pollTimer = setInterval(() => {
      void pollMessages();
    }, POLL_INTERVAL_MS);
  }

  if (!state.countdownTimer) {
    state.countdownTimer = setInterval(() => {
      updateCountdowns();
    }, COUNTDOWN_TICK_MS);
  }

  if (!state.idleTimer) {
    state.idleTimer = setInterval(() => {
      checkLocalIdleLock();
    }, 1000);
  }
}

function stopSessionTimers() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  if (state.countdownTimer) {
    clearInterval(state.countdownTimer);
    state.countdownTimer = null;
  }
  if (state.idleTimer) {
    clearInterval(state.idleTimer);
    state.idleTimer = null;
  }
}

function checkLocalIdleLock() {
  if (state.screen !== 'chat' && state.screen !== 'settings') {
    return;
  }
  const elapsed = Date.now() - state.lastActivityLocal;
  if (elapsed >= state.idleLockMs) {
    enterLockScreen('Locked after 30 seconds of inactivity.');
    void apiRequest('/api/lock', { method: 'POST' });
  }
}

function recordUserActivity() {
  if (state.screen !== 'chat' && state.screen !== 'settings') {
    return;
  }
  const now = Date.now();
  state.lastActivityLocal = now;

  if (now - state.lastActivitySentAt < ACTIVITY_PING_THROTTLE_MS) {
    return;
  }
  state.lastActivitySentAt = now;

  void apiRequest('/api/activity', { method: 'POST' }).then((result) => {
    if (result.status === 423) {
      enterLockScreen('Locked after 30 seconds of inactivity.');
    } else if (result.status === 401) {
      enterSignedOut('password');
    }
  });
}

function buildStatusText(message) {
  if (message.sender !== state.user) {
    return '';
  }
  if (message.status === 'read') {
    return 'Read';
  }
  if (message.status === 'delivered') {
    return 'Delivered';
  }
  return 'Sent';
}

function getRemainingSeconds(message, now) {
  if (typeof message.deleteAt !== 'number') {
    return null;
  }
  const diffMs = message.deleteAt - now;
  if (diffMs <= 0) {
    return 0;
  }
  return Math.ceil(diffMs / 1000);
}

function scrollToBottom() {
  els.messageScroll.scrollTop = els.messageScroll.scrollHeight;
}

function isNearBottom() {
  const { scrollTop, scrollHeight, clientHeight } = els.messageScroll;
  return scrollHeight - scrollTop - clientHeight < 96;
}

function renderMessages() {
  const now = serverNow();
  const visibleMessages = state.messages.filter((msg) => {
    const remaining = getRemainingSeconds(msg, now);
    return remaining === null || remaining > 0;
  });

  state.messages = visibleMessages;
  els.emptyState.hidden = visibleMessages.length > 0;

  const stickToBottom = isNearBottom();
  const fragment = document.createDocumentFragment();

  for (const msg of visibleMessages) {
    const isOutgoing = msg.sender === state.user;
    const row = document.createElement('article');
    row.className = isOutgoing ? 'msg-row msg-row--out' : 'msg-row msg-row--in';
    row.dataset.id = msg.id;

    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    bubble.textContent = msg.text;
    row.appendChild(bubble);

    const meta = document.createElement('div');
    meta.className = 'msg-meta';

    const timeEl = document.createElement('span');
    timeEl.textContent = timeFormatter.format(new Date(msg.createdAt));
    meta.appendChild(timeEl);

    const statusText = buildStatusText(msg);
    if (statusText) {
      const sep = document.createElement('span');
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '·';
      meta.appendChild(sep);

      const statusEl = document.createElement('span');
      statusEl.textContent = statusText;
      meta.appendChild(statusEl);
    }

    const remaining = getRemainingSeconds(msg, now);
    if (remaining !== null) {
      const sep = document.createElement('span');
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '·';
      meta.appendChild(sep);

      const countdownEl = document.createElement('span');
      countdownEl.className =
        remaining <= 3 ? 'msg-countdown msg-countdown--urgent' : 'msg-countdown';
      countdownEl.dataset.countdownFor = msg.id;
      countdownEl.textContent = `Deletes in ${remaining}s`;
      meta.appendChild(countdownEl);

      if (remaining <= 1) {
        row.classList.add('msg-row--expiring');
      }
    }

    row.appendChild(meta);
    fragment.appendChild(row);
  }

  els.messageList.replaceChildren(fragment);

  if (stickToBottom) {
    scrollToBottom();
  }
}

function updateCountdowns() {
  if (state.screen !== 'chat') {
    return;
  }
  const now = serverNow();
  let removedAny = false;

  for (const msg of state.messages) {
    if (typeof msg.deleteAt !== 'number') {
      continue;
    }
    const remaining = getRemainingSeconds(msg, now);
    if (remaining === 0) {
      removedAny = true;
      continue;
    }

    const countdownEl = els.messageList.querySelector(
      `[data-countdown-for="${CSS.escape(msg.id)}"]`
    );
    if (countdownEl) {
      countdownEl.textContent = `Deletes in ${remaining}s`;
      countdownEl.className =
        remaining <= 3 ? 'msg-countdown msg-countdown--urgent' : 'msg-countdown';
    }

    if (remaining <= 1) {
      const row = els.messageList.querySelector(
        `[data-id="${CSS.escape(msg.id)}"]`
      );
      if (row) {
        row.classList.add('msg-row--expiring');
      }
    }
  }

  if (removedAny) {
    renderMessages();
  }
}

function markVisibleIncomingRead() {
  if (state.screen !== 'chat' || document.visibilityState !== 'visible') {
    return;
  }

  const unreadIds = state.messages
    .filter(
      (msg) =>
        msg.recipient === state.user &&
        msg.readAt === null &&
        !state.readingInFlight.has(msg.id)
    )
    .map((msg) => msg.id);

  if (unreadIds.length === 0) {
    return;
  }

  for (const id of unreadIds) {
    state.readingInFlight.add(id);
  }

  void apiRequest('/api/messages/read', {
    method: 'POST',
    body: { ids: unreadIds },
  })
    .then((result) => {
      if (result.status === 423) {
        enterLockScreen('Locked after 30 seconds of inactivity.');
        return;
      }
      if (result.status === 401) {
        enterSignedOut('password');
        return;
      }
      if (result.ok && result.data) {
        for (const msg of state.messages) {
          if (unreadIds.includes(msg.id) && msg.readAt === null) {
            msg.readAt = result.data.readAt;
            msg.deleteAt = result.data.deleteAt;
            msg.status = 'read';
          }
        }
        renderMessages();
      }
    })
    .finally(() => {
      for (const id of unreadIds) {
        state.readingInFlight.delete(id);
      }
    });
}

async function pollMessages() {
  if (state.isPolling || (state.screen !== 'chat' && state.screen !== 'settings')) {
    return;
  }
  state.isPolling = true;

  try {
    const result = await apiRequest('/api/messages');
    if (result.status === 423) {
      enterLockScreen('Locked after 30 seconds of inactivity.');
      return;
    }
    if (result.status === 401) {
      enterSignedOut('password');
      return;
    }
    if (!result.ok || !result.data) {
      setConnectionState('reconnecting');
      return;
    }

    setConnectionState('connected');
    state.messages = Array.isArray(result.data.messages) ? result.data.messages : [];
    if (state.screen === 'chat') {
      renderMessages();
      markVisibleIncomingRead();
    }
  } catch {
    setConnectionState(navigator.onLine ? 'reconnecting' : 'offline');
  } finally {
    state.isPolling = false;
  }
}

function autoResizeComposer() {
  els.inputMessage.style.height = 'auto';
  els.inputMessage.style.height = `${Math.min(els.inputMessage.scrollHeight, 120)}px`;

  const len = els.inputMessage.value.length;
  els.btnSend.disabled = state.sending || els.inputMessage.value.trim().length === 0;
  if (len >= 1700) {
    els.charCount.textContent = `${len} / ${MAX_MESSAGE_LENGTH}`;
    els.charCount.hidden = false;
  } else {
    els.charCount.hidden = true;
  }
}

async function checkInitialSession() {
  try {
    const result = await apiRequest('/api/session');
    if (result.status === 503) {
      state.configured = false;
      els.configWarning.hidden = false;
      showScreen('welcome');
      return;
    }

    if (!result.ok || !result.data) {
      showScreen('welcome');
      return;
    }

    state.configured = result.data.configured !== false;
    els.configWarning.hidden = state.configured;
    if (typeof result.data.idleLockMs === 'number') {
      state.idleLockMs = result.data.idleLockMs;
    }

    if (!result.data.authenticated) {
      showScreen('welcome');
      return;
    }

    state.user = result.data.user;
    syncUserLabels();

    if (result.data.locked) {
      enterLockScreen('Session locked. Enter your password to continue.');
      return;
    }

    state.lastActivityLocal = Date.now();
    showScreen('chat');
    await pollMessages();
  } catch {
    showScreen('welcome');
  }
}

async function handleLoginSubmit(event) {
  event.preventDefault();
  setError(els.loginError, '');

  const password = els.inputLoginPassword.value;
  if (!password) {
    setError(els.loginError, 'Please enter your password.');
    return;
  }

  els.btnLoginSubmit.disabled = true;
  els.btnLoginSubmit.textContent = 'Signing in…';

  try {
    const result = await apiRequest('/api/login', {
      method: 'POST',
      body: { password },
    });

    if (result.status === 503) {
      state.configured = false;
      els.configWarning.hidden = false;
      setError(els.loginError, 'Server environment variables are not configured yet.');
      return;
    }

    if (!result.ok || !result.data) {
      setError(
        els.loginError,
        result.data?.error || 'Could not sign in. Please try again.'
      );
      return;
    }

    state.user = result.data.user;
    state.lastActivityLocal = Date.now();
    state.lastActivitySentAt = Date.now();
    if (typeof result.data.idleLockMs === 'number') {
      state.idleLockMs = result.data.idleLockMs;
    }
    resetPasswordToggle(els.inputLoginPassword, els.btnToggleLoginPassword);
    els.inputLoginPassword.value = '';
    setConnectionState('connected');
    showScreen('chat');
    await pollMessages();
  } catch {
    setError(els.loginError, 'Network error. Please check your connection and try again.');
  } finally {
    els.btnLoginSubmit.disabled = false;
    els.btnLoginSubmit.textContent = 'Sign in';
  }
}

async function handleUnlockSubmit(event) {
  event.preventDefault();
  setError(els.unlockError, '');

  const password = els.inputUnlockPassword.value;
  if (!password) {
    setError(els.unlockError, 'Please enter your password.');
    return;
  }

  els.btnUnlockSubmit.disabled = true;
  els.btnUnlockSubmit.textContent = 'Unlocking…';

  try {
    const result = await apiRequest('/api/unlock', {
      method: 'POST',
      body: { password },
    });

    if (result.status === 401 && result.data?.authenticated === false) {
      enterSignedOut('password');
      return;
    }

    if (!result.ok || !result.data) {
      setError(
        els.unlockError,
        result.data?.error || 'Could not unlock. Please try again.'
      );
      return;
    }

    state.user = result.data.user;
    state.lastActivityLocal = Date.now();
    state.lastActivitySentAt = Date.now();
    resetPasswordToggle(els.inputUnlockPassword, els.btnToggleUnlockPassword);
    els.inputUnlockPassword.value = '';
    setConnectionState('connected');
    showScreen('chat');
    await pollMessages();
  } catch {
    setError(els.unlockError, 'Network error. Please try again.');
  } finally {
    els.btnUnlockSubmit.disabled = false;
    els.btnUnlockSubmit.textContent = 'Unlock';
  }
}

async function handleLockNow() {
  enterLockScreen('Session locked manually.');
  try {
    await apiRequest('/api/lock', { method: 'POST' });
  } catch {
    // Already locked locally.
  }
}

async function handleLogout(errorTarget = null) {
  try {
    await apiRequest('/api/logout', { method: 'POST' });
    enterSignedOut('welcome');
  } catch {
    if (errorTarget) {
      setError(errorTarget, 'Could not reach server to log out. Please try again.');
    } else {
      enterSignedOut('welcome');
    }
  }
}

async function handleChangePasswordSubmit(event) {
  event.preventDefault();
  setError(els.passwordChangeError, '');
  setError(els.passwordChangeSuccess, '');
  recordUserActivity();

  const currentPassword = els.inputCurrentPassword.value;
  const newPassword = els.inputNewPassword.value;
  const confirmPassword = els.inputConfirmPassword.value;

  if (!currentPassword) {
    setError(els.passwordChangeError, 'Please enter your current password.');
    return;
  }
  if (newPassword.length < 4) {
    setError(els.passwordChangeError, 'New password must be at least 4 characters.');
    return;
  }
  if (newPassword !== confirmPassword) {
    setError(els.passwordChangeError, 'New passwords do not match.');
    return;
  }
  if (currentPassword === newPassword) {
    setError(els.passwordChangeError, 'New password must be different from your current password.');
    return;
  }

  els.btnChangePasswordSubmit.disabled = true;
  els.btnChangePasswordSubmit.textContent = 'Updating…';

  try {
    const result = await apiRequest('/api/password', {
      method: 'POST',
      body: { currentPassword, newPassword },
    });

    if (result.status === 423) {
      enterLockScreen('Locked after 30 seconds of inactivity.');
      return;
    }
    if (result.status === 401 && result.data?.authenticated === false) {
      enterSignedOut('password');
      return;
    }
    if (!result.ok) {
      setError(
        els.passwordChangeError,
        result.data?.error || 'Could not update password. Please try again.'
      );
      return;
    }

    state.lastActivityLocal = Date.now();
    state.lastActivitySentAt = Date.now();
    els.inputCurrentPassword.value = '';
    els.inputNewPassword.value = '';
    els.inputConfirmPassword.value = '';
    resetPasswordToggle(els.inputCurrentPassword, els.btnToggleCurrentPassword);
    resetPasswordToggle(els.inputNewPassword, els.btnToggleNewPassword);
    setError(els.passwordChangeSuccess, 'Password updated.');
  } catch {
    setError(els.passwordChangeError, 'Network error. Please try again.');
  } finally {
    els.btnChangePasswordSubmit.disabled = false;
    els.btnChangePasswordSubmit.textContent = 'Update password';
  }
}

async function handleSendMessage(event) {
  event.preventDefault();
  setError(els.chatError, '');

  const text = els.inputMessage.value.trim();
  if (!text || state.sending) {
    return;
  }

  state.sending = true;
  state.lastActivityLocal = Date.now();
  state.lastActivitySentAt = Date.now();
  els.btnSend.disabled = true;

  try {
    const result = await apiRequest('/api/messages', {
      method: 'POST',
      body: { text },
    });

    if (result.status === 423) {
      enterLockScreen('Locked after 30 seconds of inactivity.');
      return;
    }
    if (result.status === 401) {
      enterSignedOut('password');
      return;
    }
    if (!result.ok || !result.data?.message) {
      setError(
        els.chatError,
        result.data?.error || 'Message could not be sent. Please try again.'
      );
      return;
    }

    els.inputMessage.value = '';
    autoResizeComposer();
    state.messages.push(result.data.message);
    renderMessages();
    scrollToBottom();
    setConnectionState('connected');
  } catch {
    setError(els.chatError, 'Connection lost. Message was not sent.');
    setConnectionState(navigator.onLine ? 'reconnecting' : 'offline');
  } finally {
    state.sending = false;
    autoResizeComposer();
    els.inputMessage.focus();
  }
}

function bindEvents() {
  els.btnWelcomeContinue.addEventListener('click', () => showScreen('password'));
  els.btnPasswordBack.addEventListener('click', () => showScreen('welcome'));

  bindPasswordToggle(els.inputLoginPassword, els.btnToggleLoginPassword);
  bindPasswordToggle(els.inputUnlockPassword, els.btnToggleUnlockPassword);
  bindPasswordToggle(els.inputCurrentPassword, els.btnToggleCurrentPassword);
  bindPasswordToggle(els.inputNewPassword, els.btnToggleNewPassword);

  els.formLogin.addEventListener('submit', (event) => void handleLoginSubmit(event));
  els.formUnlock.addEventListener('submit', (event) => void handleUnlockSubmit(event));
  els.formChangePassword.addEventListener('submit', (event) => void handleChangePasswordSubmit(event));
  els.formMessage.addEventListener('submit', (event) => void handleSendMessage(event));

  els.inputMessage.addEventListener('input', () => {
    recordUserActivity();
    autoResizeComposer();
  });

  els.inputMessage.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      els.formMessage.requestSubmit();
    }
  });

  els.btnOpenSettings.addEventListener('click', () => {
    recordUserActivity();
    showScreen('settings');
  });
  els.btnSidebarSettings.addEventListener('click', () => {
    recordUserActivity();
    showScreen('settings');
  });
  els.btnSettingsBack.addEventListener('click', () => {
    recordUserActivity();
    showScreen('chat');
  });

  els.btnSidebarLock.addEventListener('click', () => void handleLockNow());
  els.btnSettingsLock.addEventListener('click', () => void handleLockNow());

  els.btnSidebarLogout.addEventListener('click', () => void handleLogout());
  els.btnSettingsLogout.addEventListener('click', () =>
    void handleLogout(els.settingsError)
  );
  els.btnLockLogout.addEventListener('click', () =>
    void handleLogout(els.unlockError)
  );

  const activityEvents = ['pointerdown', 'keydown', 'scroll', 'touchstart', 'wheel'];
  for (const eventName of activityEvents) {
    document.addEventListener(eventName, recordUserActivity, { passive: true });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.screen === 'chat') {
      markVisibleIncomingRead();
      void pollMessages();
    }
  });

  window.addEventListener('online', () => {
    if (state.screen === 'chat' || state.screen === 'settings') {
      setConnectionState('reconnecting');
      void pollMessages();
    }
  });

  window.addEventListener('offline', () => {
    setConnectionState('offline');
  });
}

autoResizeComposer();
bindEvents();
void checkInitialSession();
