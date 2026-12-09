(function () {
  const storageKey = 'studentHubDashboard.v2';
  const today = new Date();
  const starter = {
    name: 'Student',
    email: '',
    notes: [],
    tasks: [],
    reminders: [],
    categories: [],
    goals: [],
    checklist: [],
    events: [],
    focusMinutes: 25,
    breakMinutes: 5,
    archived: [],
    bin: []
  };
  let state;
  try {
    state = Object.assign({}, starter, JSON.parse(localStorage.getItem(storageKey) || '{}'));
  } catch (_) {
    state = Object.assign({}, starter);
  }
  function normalizeAccent(color) {
    return /^#[0-9a-f]{6}$/i.test(color || '') ? color.toLowerCase() : '#7648ee';
  }

  function hexToRgb(color) {
    return {
      r: parseInt(color.slice(1, 3), 16),
      g: parseInt(color.slice(3, 5), 16),
      b: parseInt(color.slice(5, 7), 16)
    };
  }

  function mixHex(color, target, amount) {
    const rgb = hexToRgb(color);
    const mix = hexToRgb(target);
    const channel = function (name) {
      return Math.round(rgb[name] + (mix[name] - rgb[name]) * amount)
        .toString(16).padStart(2, '0');
    };
    return '#' + channel('r') + channel('g') + channel('b');
  }

  function getRelativeLuminance(color) {
    const rgb = hexToRgb(color);
    const channels = [rgb.r, rgb.g, rgb.b].map(function (value) {
      const normalized = value / 255;
      return normalized <= 0.03928
        ? normalized / 12.92
        : Math.pow((normalized + 0.055) / 1.055, 2.4);
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  }

  function accentTextColor(color) {
    const luminance = getRelativeLuminance(color);
    const darkText = '#111827';
    const lightText = '#ffffff';
    const darkContrast = (Math.max(luminance, getRelativeLuminance(darkText)) + 0.05)
      / (Math.min(luminance, getRelativeLuminance(darkText)) + 0.05);
    const lightContrast = (Math.max(luminance, getRelativeLuminance(lightText)) + 0.05)
      / (Math.min(luminance, getRelativeLuminance(lightText)) + 0.05);
    return darkContrast >= lightContrast ? darkText : lightText;
  }
  state.theme = state.theme === 'light' ? 'light' : 'dark';
  state.accentColor = normalizeAccent(state.accentColor);
  state.backgroundPhoto = typeof state.backgroundPhoto === 'string' ? state.backgroundPhoto : '';
  state.icons = {};


  const guestStorageKey = 'studentHubDashboard.guest.v1';
  const migrationKey = 'studentHubDashboard.legacyMigrated.v1';

  let activeUserId = null;
  let cloudReady = false;
  let authGeneration = 0;
  let cloudSaveTimer = null;
  let remoteReminders = [];

  function userStorageKey(userId) {
    return 'studentHubDashboard.user.' + userId;
  }

  function createWorkspace(raw) {
    let stored = {};

    try {
      stored = typeof raw === 'string'
        ? JSON.parse(raw || '{}')
        : (raw || {});
    } catch (_) {
      stored = {};
    }

    const workspace = Object.assign({}, starter, stored);
    workspace.theme = workspace.theme === 'light' ? 'light' : 'dark';
    workspace.accentColor = normalizeAccent(workspace.accentColor);
    workspace.backgroundPhoto =
      typeof workspace.backgroundPhoto === 'string'
        ? workspace.backgroundPhoto
        : '';
    workspace.icons = {};

    return workspace;
  }

  function renderLoadedWorkspace() {
    focusMinutes = Number(state.focusMinutes) >= 1 &&
      Number(state.focusMinutes) <= 180
      ? Number(state.focusMinutes)
      : 25;

    breakMinutes = Number(state.breakMinutes) >= 1 &&
      Number(state.breakMinutes) <= 60
      ? Number(state.breakMinutes)
      : 5;

    applyAppearance();
    renderHome();
    updateTimer();

    if (activeView !== 'home') {
      showView(activeView);
    }
  }

  function scheduleCloudSave() {
    if (!cloudReady || !activeUserId) return;

    clearTimeout(cloudSaveTimer);

    cloudSaveTimer = setTimeout(async function () {
      const userId = activeUserId;

      if (!cloudReady || !userId) return;

      const client = window.BSLPIAuth?.client;
      if (!client) return;

      const workspace = JSON.parse(JSON.stringify(state));

      const { error } = await client
        .from('user_workspace')
        .upsert({
          user_id: userId,
          workspace: workspace,
          updated_at: new Date().toISOString()
        }, {
          onConflict: 'user_id'
        });

      if (error) {
        console.error('Cloud save failed:', error.message);
        showToast('Cloud save failed. Your changes remain on this device.');
      }
    }, 800);
  }

  let selectedCategory = 'All notes';
  let selectedNotes = new Set();
  let calendarMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  let selectedCalendarDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  let focusMinutes = Number(state.focusMinutes) >= 1 && Number(state.focusMinutes) <= 180 ? Number(state.focusMinutes) : 25;
  let breakMinutes = Number(state.breakMinutes) >= 1 && Number(state.breakMinutes) <= 60 ? Number(state.breakMinutes) : 5;
  let timerPhase = 'focus';
  let timerSeconds = focusMinutes * 60;
  let timerInterval = null;
  let toastTimeout;
  let dialogAction = null;
  let editingReminderId = null;
  let editingNoteIndex = null;
  let editorAttachments = [];
  let activeView = 'home';

  function save() {
    try {
      const serialized = JSON.stringify(state);

      try {
        if (activeUserId) {
          localStorage.setItem(userStorageKey(activeUserId), serialized);
        } else {
          localStorage.setItem(guestStorageKey, serialized);
          localStorage.setItem(storageKey, serialized);
        }
      } catch (storageError) {
        console.warn('Local storage unavailable or full:', storageError);
      }

      // Always attempt cloud saving, even if local storage fails.
      scheduleCloudSave();
      return true;
    } catch (error) {
      console.error('Workspace serialization failed:', error);
      showToast('Could not prepare your changes for saving.');
      return false;
    }
  }

  const binRetentionMs = 30 * 24 * 60 * 60 * 1000;

  function purgeExpiredBin() {
    const now = Date.now();
    const bin = Array.isArray(state.bin) ? state.bin : [];
    const remaining = bin.filter(function (entry) {
      return Number.isFinite(entry.deletedAt) && now - entry.deletedAt < binRetentionMs;
    });
    if (remaining.length !== bin.length || !Array.isArray(state.bin)) {
      state.bin = remaining;
      save();
    }
  }

  purgeExpiredBin();

  function applyAppearance() {
    document.body.classList.toggle('light-theme', state.theme === 'light');
    document.documentElement.style.colorScheme = state.theme;

    const accent = normalizeAccent(state.accentColor);
    const rgb = hexToRgb(accent);
    const accentContrast = accentTextColor(accent);
    const surfaceTarget = state.theme === 'light' ? '#ffffff' : '#090b1a';
    document.documentElement.style.setProperty('--accent', accent);
    document.documentElement.style.setProperty('--accent-rgb', rgb.r + ', ' + rgb.g + ', ' + rgb.b);
    document.documentElement.style.setProperty('--accent-contrast', accentContrast);
    document.documentElement.style.setProperty('--accent-soft', mixHex(accent, surfaceTarget, state.theme === 'light' ? 0.82 : 0.72));
    document.documentElement.style.setProperty('--accent-subtle', mixHex(accent, surfaceTarget, state.theme === 'light' ? 0.94 : 0.86));
    document.documentElement.style.setProperty('--accent-bright', mixHex(accent, '#ffffff', 0.12));
    document.documentElement.style.setProperty('--accent-border', mixHex(accent, surfaceTarget, 0.38));

    document.body.style.setProperty('--user-background', state.backgroundPhoto ? 'url("' + state.backgroundPhoto + '")' : 'none');
    document.querySelectorAll('[data-theme-mode]').forEach(function (button) {
      button.classList.toggle('selected', button.dataset.themeMode === state.theme);
      button.setAttribute('aria-pressed', String(button.dataset.themeMode === state.theme));
    });
    document.querySelectorAll('[data-accent-input]').forEach(function (input) { input.value = state.accentColor; });
    document.querySelectorAll('[data-background-preview]').forEach(function (preview) {
      preview.style.backgroundImage = state.backgroundPhoto ? 'url("' + state.backgroundPhoto + '")' : '';
    });
    renderIcons();
  }

  function renderIcons() {
    document.querySelectorAll('[data-icon-slot]').forEach(function (slot) {
      const iconSource = slot.dataset.fallback || '';
      if (!/^(data:image\/|https?:\/\/)/i.test(iconSource) && !/\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i.test(iconSource)) {
        slot.textContent = iconSource;
        return;
      }
      const image = document.createElement('img');
      image.className = 'custom-icon-image';
      image.src = iconSource;
      image.alt = '';
      slot.replaceChildren(image);
    });
  }

  function renderAppearanceView() {
    return '<div class="appearance-grid">' +
      '<section class="appearance-section"><div class="appearance-section-heading"><div><h2>Color theme</h2><p>Choose how BSLPI looks on this device.</p></div></div>' +
      '<div class="theme-mode-control" role="group" aria-label="Color mode"><button type="button" data-theme-mode="light">Light</button><button type="button" data-theme-mode="dark">Dark</button></div>' +
      '<div class="appearance-accent-row"><label class="appearance-field">Accent color<input type="color" data-accent-input value="' + state.accentColor + '"></label><button type="button" class="appearance-secondary accent-reset-button" data-reset-accent>Reset accent</button></div></section>' +
      '<section class="appearance-section"><div class="appearance-section-heading"><div><h2>Background photo</h2><p>Use an image from your device as the page background.</p></div></div>' +
      '<div class="background-preview" data-background-preview aria-label="Background photo preview"></div>' +
      '<label class="appearance-field">Choose an image<input type="file" id="backgroundPhotoInput" accept="image/*"></label>' +
      '<button class="appearance-secondary" data-clear-background>Remove background photo</button></section></div>';
  }

  function readImage(file, maxSize, onLoad) {
    if (!file || !file.type.startsWith('image/')) { showToast('Choose a valid image file.'); return; }
    if (file.size > maxSize) { showToast('That image is too large. Choose a smaller file.'); return; }
    const reader = new FileReader();
    reader.addEventListener('load', function () { onLoad(String(reader.result)); });
    reader.addEventListener('error', function () { showToast('Could not read that image.'); });
    reader.readAsDataURL(file);
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (character) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character];
    });
  }

  function showToast(message) {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(function () { toast.classList.remove('show'); }, 2200);
  }

  function renderCategories() {
    const host = document.getElementById('categoryList');
    host.innerHTML = state.categories.map(function (category) {
      const colorClass = { Personal: 'pink', School: 'blue', Work: 'amber', Ideas: 'violet' }[category] || 'all';
      const index = state.categories.indexOf(category);
      return '<div class="category-row"><button class="category-item" data-category="' + escapeHtml(category) + '"><i class="dot ' + colorClass + '"></i><span>' + escapeHtml(category) + '</span></button><button class="category-remove" data-remove-category="' + index + '" aria-label="Remove ' + escapeHtml(category) + ' category" title="Remove category">×</button></div>';
    }).join('') || '<span class="category-empty">No categories yet</span>';
    host.querySelectorAll('[data-category]').forEach(function (button) {
      if (button.dataset.category === selectedCategory) button.classList.add('active');
    });
  }

  function renderTasks(query) {
    const search = (query || '').toLowerCase();
    const matching = state.tasks.filter(function (task) { return task.title.toLowerCase().includes(search); });
    const host = document.getElementById('upcomingTasks');
    host.innerHTML = matching.slice(0, 5).map(function (task) {
      const index = state.tasks.indexOf(task);
      return '<label class="task-row ' + (task.done ? 'completed' : '') + '"><input type="checkbox" data-task="' + index + '" ' + (task.done ? 'checked' : '') + '><span>' + escapeHtml(task.title) + '</span></label>';
    }).join('') || '<p class="empty-state">No tasks yet</p>';
    const done = state.tasks.filter(function (task) { return task.done; }).length;
    const progress = state.tasks.length ? Math.round(done / state.tasks.length * 100) : 0;
    document.getElementById('taskCount').textContent = state.tasks.length;
    document.getElementById('doneCount').textContent = done;
    document.getElementById('overdueCount').textContent = state.tasks.filter(function (task) { return task.overdue && !task.done; }).length;
    document.getElementById('progressPercent').textContent = progress + '%';
    document.getElementById('progressBar').style.width = progress + '%';
    const reminders = getDisplayedReminders().slice(0, 3);
    document.getElementById('reminderCount').textContent = remoteReminders.length + state.reminders.length;
    document.getElementById('reminderCards').innerHTML = reminders.map(function (entry) {
      const reminder = entry.reminder;
      const removeButton = entry.remote
        ? '<button class="reminder-remove" data-delete-cloud-reminder="' + escapeHtml(reminder.id) + '" aria-label="Delete reminder">×</button>'
        : '<button class="reminder-remove" data-delete-reminder="' + entry.index + '" aria-label="Delete reminder">×</button>';
      return '<div class="reminder-card"><strong>' + escapeHtml(reminder.title) + '</strong><small>' + escapeHtml(formatReminderDate(reminder)) + '</small><span class="reminder-status status-' + escapeHtml(reminderStatusClass(reminder)) + '">' + escapeHtml(reminderStatusLabel(reminder)) + '</span>' + removeButton + '</div>';
    }).join('') || '<p class="empty-state">No reminders yet</p>';
    document.getElementById('goalList').innerHTML = state.goals.map(function (goal, index) { return '<div class="goal-list-item"><label><input type="checkbox" data-goal="' + index + '" ' + (goal.done ? 'checked' : '') + '> ' + escapeHtml(goal.title) + '</label><button class="item-delete" data-delete-goal="' + index + '" aria-label="Remove goal: ' + escapeHtml(goal.title) + '" title="Remove goal">×</button></div>'; }).join('') || '<p class="empty-state">No goals added</p>';
  }

  function renderHomeNotes(query) {
    const search = (query || '').toLowerCase();
    const notes = state.notes.map(function (note, index) { return { note: note, index: index }; }).filter(function (item) {
        return (selectedCategory === 'All notes' || item.note.category === selectedCategory) &&
          (item.note.title + ' ' + item.note.body + ' ' + item.note.category).toLowerCase().includes(search);
    }).slice(0, 2);
      document.getElementById('homeNotesGrid').innerHTML = notes.map(function (item) {
        return '<article class="home-note-entry"><button class="home-note-open" data-note="' + item.index + '"><strong>' + escapeHtml(item.note.title || 'Untitled note') + '</strong><span>' + escapeHtml(item.note.body || 'No note text yet') + '</span><small>' + escapeHtml(item.note.category || 'No category') + ' · ' + escapeHtml(item.note.date || '') + '</small></button><button class="note-add-task text-button" data-note-to-task="' + item.index + '" aria-label="Add ' + escapeHtml(item.note.title || 'note') + ' to tasks" title="Add note to tasks">Task</button><button class="note-add-reminder text-button" data-note-to-reminder="' + item.index + '" aria-label="Add ' + escapeHtml(item.note.title || 'note') + ' to reminders" title="Add note to reminders">Reminder</button><button class="note-archive" data-archive-note="' + item.index + '" aria-label="Archive ' + escapeHtml(item.note.title || 'note') + '" title="Archive note"><span class="icon-slot" data-icon-slot="archiveNote" data-fallback="System_Photos/folder-regular.png"></span></button></article>';
    }).join('') || '<button class="home-notes-empty" data-action="new-note"><span class="empty-icon">＋</span><strong>No notes yet</strong><span>Create your first note</span></button>';
  }

  function renderCalendar() {
    const year = calendarMonth.getFullYear();
    const month = calendarMonth.getMonth();
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    document.querySelectorAll('.month-label').forEach(function (label) { label.innerHTML = monthNames[month] + ' <span>' + year + '</span>'; });
    const firstDay = new Date(year, month, 1).getDay();
    const days = new Date(year, month + 1, 0).getDate();
    const weekdays = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
    document.querySelectorAll('.mini-calendar').forEach(function (calendar) {
      let html = weekdays.map(function (day) { return '<span class="weekday">' + day + '</span>'; }).join('');
      for (let cell = 0; cell < 42; cell++) {
        const date = new Date(year, month, cell - firstDay + 1);
        const isoDate = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
        const outside = date.getMonth() !== month;
        const isToday = date.toDateString() === today.toDateString();
        const isSelected = date.toDateString() === selectedCalendarDate.toDateString();
        const hasEvent = state.events.some(function (item) { return item.date === isoDate; });
        const classes = [outside ? 'outside' : '', isToday ? 'today' : '', isSelected ? 'selected-day' : '', hasEvent ? 'has-event' : ''].filter(Boolean).join(' ');
        html += '<button class="calendar-day ' + classes + '" data-calendar-date="' + isoDate + '" aria-label="' + monthNames[date.getMonth()] + ' ' + date.getDate() + '">' + date.getDate() + '</button>';
      }
      calendar.innerHTML = html;
    });
    const selectedIso = [selectedCalendarDate.getFullYear(), String(selectedCalendarDate.getMonth() + 1).padStart(2, '0'), String(selectedCalendarDate.getDate()).padStart(2, '0')].join('-');
    const selectedEvents = state.events.filter(function (item) { return item.date === selectedIso; }).sort(function (a, b) { return (a.sortTime || '').localeCompare(b.sortTime || ''); });
    const selectedLabel = selectedCalendarDate.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    document.querySelectorAll('.calendar-selected-date').forEach(function (element) { element.textContent = selectedLabel; });
    document.querySelectorAll('.calendar-event-list').forEach(function (element) {
      element.innerHTML = selectedEvents.map(function (item, index) { return '<div class="calendar-event-item"><span class="calendar-event-time">' + escapeHtml(item.time || 'Any time') + '</span><strong>' + escapeHtml(item.title) + '</strong><button class="item-delete" data-delete-event="' + state.events.indexOf(item) + '" aria-label="Delete event">×</button></div>'; }).join('') || '<p class="agenda-empty">No events for this day</p>';
    });
    document.querySelectorAll('.home-event-list').forEach(function (element) {
      element.innerHTML = selectedEvents.map(function (item) { return '<div class="event-row"><i class="event-dot violet"></i><time>' + escapeHtml(item.time || 'Any time') + '</time><span>' + escapeHtml(item.title) + '</span></div>'; }).join('') || '<p class="agenda-empty">Nothing scheduled yet.</p>';
    });
    document.querySelectorAll('.home-event-date').forEach(function (element) { element.textContent = selectedCalendarDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); });
    document.querySelectorAll('.agenda-preview').forEach(function (element) { element.textContent = selectedEvents.length ? selectedEvents.length + (selectedEvents.length === 1 ? ' event on this date' : ' events on this date') : 'Nothing scheduled for this date.'; });
  }

  function renderHome(query) {
    const accountUser = window.BSLPIAuth?.getUser?.();

const displayName = accountUser
  ? (
      accountUser.user_metadata?.full_name ||
      accountUser.user_metadata?.name ||
      accountUser.email?.split('@')[0] ||
      'Student'
    )
  : (state.name || 'Student');

document.getElementById('userName').textContent = displayName;
document.getElementById('welcomeName').textContent = displayName;
    renderCategories();
    renderHomeNotes(query);
    renderTasks(query);
    renderCalendar();
      renderIcons();
  }

  function getDisplayedReminders() {
    const remote = remoteReminders.map(function (reminder) {
      return { reminder: reminder, remote: true };
    });
    const legacy = state.reminders.map(function (reminder, index) {
      return { reminder: reminder, index: index, remote: false };
    });
    return remote.concat(legacy).sort(function (left, right) {
      const leftTime = Date.parse(left.reminder.remind_at || '') || Number.MAX_SAFE_INTEGER;
      const rightTime = Date.parse(right.reminder.remind_at || '') || Number.MAX_SAFE_INTEGER;
      return leftTime - rightTime;
    });
  }

  function formatReminderDate(reminder) {
    if (!reminder.remind_at) return reminder.when || 'No time set';
    const date = new Date(reminder.remind_at);
    try {
      const options = { dateStyle: 'medium', timeStyle: 'short' };
      if (reminder.timezone) options.timeZone = reminder.timezone;
      const formatted = new Intl.DateTimeFormat(undefined, options).format(date);
      return reminder.timezone ? formatted + ' · ' + reminder.timezone : formatted;
    } catch (error) {
      console.error('Could not format reminder time:', error);
      return date.toLocaleString();
    }
  }

  function reminderStatusClass(reminder) {
    if (reminder.status === 'sent') return 'sent';
    if (reminder.status === 'failed') return 'failed';
    if (reminder.status === 'local') return 'local';
    return 'scheduled';
  }

  function reminderStatusLabel(reminder) {
    if (reminder.status === 'sent') return 'Sent';
    if (reminder.status === 'failed') return 'Failed';
    if (reminder.status === 'local') return 'Local only';
    if (!reminder.id) return 'Existing reminder';
    return 'Scheduled';
  }

  function renderRemindersView() {
    const rows = getDisplayedReminders().map(function (entry) {
      const reminder = entry.reminder;
      const status = '<span class="reminder-status status-' + escapeHtml(reminderStatusClass(reminder)) + '">' + escapeHtml(reminderStatusLabel(reminder)) + '</span>';
      const details = reminder.description
        ? '<p class="reminder-description">' + escapeHtml(reminder.description) + '</p>'
        : '';
      const category = reminder.category
        ? '<small class="reminder-category">' + escapeHtml(reminder.category) + '</small>'
        : '';
      if (!entry.remote) {
        return '<article class="list-item reminder-list-item"><div class="reminder-list-copy"><strong>' + escapeHtml(reminder.title || 'Untitled reminder') + '</strong><span>' + escapeHtml(formatReminderDate(reminder)) + '</span>' + details + category + '</div>' + status + '<button class="item-delete" data-delete-reminder="' + entry.index + '" aria-label="Delete reminder">×</button></article>';
      }
      const busy = reminder.status === 'processing';
      const error = reminder.status === 'failed' && reminder.last_error
        ? '<small class="reminder-error">' + escapeHtml(reminder.last_error) + '</small>'
        : '';
      return '<article class="list-item reminder-list-item"><div class="reminder-list-copy"><strong>' + escapeHtml(reminder.title) + '</strong><span>' + escapeHtml(formatReminderDate(reminder)) + '</span>' + details + category + error + '</div>' + status + '<div class="reminder-list-actions"><button class="reminder-edit" data-edit-reminder="' + escapeHtml(reminder.id) + '"' + (busy ? ' disabled' : '') + '>Edit</button><button class="item-delete" data-delete-cloud-reminder="' + escapeHtml(reminder.id) + '" aria-label="Delete reminder"' + (busy ? ' disabled' : '') + '>×</button></div></article>';
    });
    return rows.join('') || '<div class="empty-state page-empty"><img class="empty-state-image" src="System_Photos/alarm-clock-regular.png" alt=""><strong>No reminders yet</strong><span>Add a reminder when you need one</span></div>';
  }

  function showView(view) {
    const dashboard = document.getElementById('dashboardGrid');
    const list = document.getElementById('listView');
    const heading = document.getElementById('pageHeading');
    activeView = view;
    document.getElementById('noteEditorView').hidden = true;
    document.querySelectorAll('.nav-item').forEach(function (item) { item.classList.toggle('active', item.dataset.view === view); });
    if (view === 'home') {
      dashboard.hidden = false;
      heading.hidden = false;
      list.hidden = true;
      return;
    }
    dashboard.hidden = true;
    heading.hidden = true;
    list.hidden = false;
    const titles = { notes: 'Notes', tasks: 'Tasks', calendar: 'Calendar', reminders: 'Reminders', archives: 'Archives', study: 'Study timer', goals: 'Weekly goals', appearance: 'Appearance', bin: 'Bin' };
    const descriptions = { notes: 'Your thoughts, gathered in one place.', tasks: 'Keep track of what needs doing.', calendar: 'Plan events and see what is scheduled.', reminders: 'Timely nudges for the things that matter.', archives: 'Your finished and stored notes.', study: 'A quiet space for focused work.', goals: 'Set intentions and track what you complete.', appearance: 'Personalize colors, backgrounds, and icons.', bin: 'Deleted notes are kept here for 30 days before permanent deletion.' };
    let content = '';
    if (view === 'notes') {
      const search = document.getElementById('globalSearch').value.toLowerCase();
      const notes = state.notes.map(function (note, index) { return { note: note, index: index }; }).filter(function (item) {
        return (selectedCategory === 'All notes' || item.note.category === selectedCategory) &&
          (item.note.title + ' ' + item.note.body + ' ' + item.note.category).toLowerCase().includes(search);
      });
      content = notes.map(function (item) {
        const attachments = Array.isArray(item.note.attachments) ? item.note.attachments : [];
        return '<div class="note-list-entry ' + (selectedNotes.has(item.index) ? 'selected' : '') + '"><button class="list-item note-list-item" data-note="' + item.index + '"><strong>' + escapeHtml(item.note.title || 'Untitled note') + '</strong><span>' + escapeHtml(item.note.category || 'No category') + ' · ' + escapeHtml(item.note.date || '') + '</span><p>' + escapeHtml(item.note.body) + '</p></button><div class="note-entry-actions"><button class="note-select text-button" data-select-note="' + item.index + '" aria-pressed="' + selectedNotes.has(item.index) + '">' + (selectedNotes.has(item.index) ? 'Selected' : 'Select') + '</button><button class="note-add-task text-button" data-note-to-task="' + item.index + '" aria-label="Add ' + escapeHtml(item.note.title || 'note') + ' to tasks" title="Add note to tasks">Task</button><button class="note-add-reminder text-button" data-note-to-reminder="' + item.index + '" aria-label="Add ' + escapeHtml(item.note.title || 'note') + ' to reminders" title="Add note to reminders">Reminder</button><button class="note-archive" data-archive-note="' + item.index + '" aria-label="Archive ' + escapeHtml(item.note.title || 'note') + '" title="Archive note"><span class="icon-slot" data-icon-slot="archiveNote" data-fallback="System_Photos/folder-regular.png"></span></button></div>' + (attachments.length ? '<div class="note-attachments">' + attachments.map(function (attachment) { return '<a class="note-attachment" href="' + escapeHtml(attachment.dataUrl) + '" download="' + escapeHtml(attachment.name) + '">' + escapeHtml(attachment.name) + '</a>'; }).join('') + '</div>' : '') + '</div>';
      }).join('') || '<button class="empty-state page-empty" data-action="new-note"><span class="empty-icon">＋</span><strong>No notes here yet</strong><span>Create a note to get started</span></button>';
    }
    if (view === 'tasks') {
      const search = document.getElementById('globalSearch').value.toLowerCase();
      const tasks = state.tasks.map(function (task, index) { return { task: task, index: index }; }).filter(function (item) { return item.task.title.toLowerCase().includes(search); });
      content = tasks.map(function (item) { return '<label class="list-item task-row ' + (item.task.done ? 'completed' : '') + '"><input type="checkbox" data-task="' + item.index + '" ' + (item.task.done ? 'checked' : '') + '><span>' + escapeHtml(item.task.title) + '</span><button class="item-delete" data-delete-task="' + item.index + '" aria-label="Delete task">×</button></label>'; }).join('') || '<div class="empty-state page-empty"><span class="empty-icon">☑</span><strong>No tasks yet</strong><span>Add a task when you are ready</span></div>';
    }
    if (view === 'reminders') content = renderRemindersView();
    if (view === 'calendar') content = '<div class="calendar-full-grid"><div class="panel expanded-calendar"><div class="month-head"><h2 class="month-label">Calendar</h2><div><button class="icon-button" data-calendar-move="-1" aria-label="Previous month">‹</button><button class="icon-button" data-calendar-move="1" aria-label="Next month">›</button></div></div><div class="mini-calendar"></div></div><aside class="panel calendar-event-panel"><div class="calendar-event-heading"><div><h2>Selected day</h2><strong class="calendar-selected-date"></strong></div><button class="primary-button" data-action="new-event">+ Add event</button></div><div class="calendar-event-list"></div></aside></div>';
    if (view === 'archives') content = state.archived.map(function (note, index) { return '<div class="list-item archive-entry"><div><strong>' + escapeHtml(note.title) + '</strong><p>' + escapeHtml(note.body) + '</p></div><button class="item-restore" data-restore-note="' + index + '" aria-label="Restore ' + escapeHtml(note.title) + '">Restore</button></div>'; }).join('') || '<div class="empty-state page-empty"><img class="empty-state-image" src="System_Photos/folder-regular.png" alt=""><strong>Your archive is empty</strong><span>Archived notes will appear here</span></div>';
    if (view === 'bin') {
      purgeExpiredBin();
      content = state.bin.map(function (entry, index) {
        const note = entry.note;
        const daysLeft = Math.max(1, Math.ceil((entry.deletedAt + binRetentionMs - Date.now()) / (24 * 60 * 60 * 1000)));
        return '<div class="list-item bin-entry"><div><strong>' + escapeHtml(note.title || 'Untitled note') + '</strong><p>' + escapeHtml(note.body || '') + '</p><small>Permanent deletion in ' + daysLeft + (daysLeft === 1 ? ' day' : ' days') + '</small></div><div class="bin-entry-actions"><button class="item-restore" data-restore-bin="' + index + '">Restore</button><button class="item-delete" data-delete-bin="' + index + '" aria-label="Permanently delete ' + escapeHtml(note.title || 'note') + '" title="Delete permanently">×</button></div></div>';
      }).join('') || '<div class="empty-state page-empty"><img class="empty-state-image" src="System_Photos/trash-can.png" alt=""><strong>Your bin is empty</strong><span>Deleted notes will stay here for 30 days</span></div>';
    }
    if (view === 'goals') content = state.goals.map(function (goal, index) { return '<div class="list-item goal-row ' + (goal.done ? 'completed' : '') + '"><input type="checkbox" data-goal="' + index + '" ' + (goal.done ? 'checked' : '') + '><span>' + escapeHtml(goal.title) + '</span><button class="item-delete" data-delete-goal="' + index + '" aria-label="Remove goal: ' + escapeHtml(goal.title) + '" title="Remove goal">×</button></div>'; }).join('') || '<div class="empty-state page-empty"><span class="empty-icon">◎</span><strong>No weekly goals yet</strong><span>Add your first goal to get started</span></div>';
    if (view === 'study') content = '<section class="panel study-timer-page"><span class="study-orbit icon-slot" data-icon-slot="study" data-fallback="◷"></span><p class="study-phase-label">FOCUS SESSION</p><strong class="study-countdown" data-timer-display>25:00</strong><div class="timer-progress"><span id="timerProgress"></span></div><div class="study-timer-actions"><button class="primary-button" data-timer-toggle>Start focus</button><button class="timer-reset" data-timer-reset>Reset</button></div><div class="timer-settings"><label class="timer-setting">Focus minutes<input type="number" min="1" max="180" step="1" data-focus-minutes value="' + focusMinutes + '"></label><label class="timer-setting">Break minutes<input type="number" min="1" max="60" step="1" data-break-minutes value="' + breakMinutes + '"></label><button class="timer-apply" data-timer-settings>Apply</button></div></section>';
    if (view === 'appearance') content = renderAppearanceView();
    const action = view === 'notes' ? (selectedNotes.size ? '<button class="delete-selected-notes" data-delete-selected-notes>Delete selected (' + selectedNotes.size + ')</button>' : '') + '<button class="primary-button" data-action="new-note">+ New note</button>' : view === 'tasks' ? '<button class="primary-button" data-action="new-task">+ Add task</button>' : view === 'reminders' ? '<button class="primary-button" data-action="new-reminder">+ Add reminder</button>' : view === 'goals' ? '<button class="primary-button" data-action="new-goal">+ Add goal</button>' : '';
    list.innerHTML = '<div class="page-view-header"><div><h1>' + titles[view] + '</h1><p>' + descriptions[view] + '</p></div><div class="page-view-actions">' + action + '</div></div><div class="page-content ' + view + '-content">' + content + '</div>';
    if (view === 'calendar') renderCalendar();
    renderIcons();
    if (view === 'appearance') applyAppearance();
  }

  function openNoteEditor(index) {
    editingNoteIndex = Number.isInteger(index) ? index : null;
    const note = editingNoteIndex === null ? { title: '', body: '', category: selectedCategory === 'All notes' ? '' : selectedCategory } : state.notes[editingNoteIndex];
    if (!note) return;
    editorAttachments = Array.isArray(note.attachments) ? note.attachments.slice() : [];
    renderEditorAttachments();
    document.getElementById('noteTitleInput').value = note.title;
    document.getElementById('noteBodyInput').value = note.body;
    document.getElementById('editorStatus').textContent = editingNoteIndex === null ? 'New note' : 'Edit note';
    document.getElementById('archiveNoteButton').hidden = editingNoteIndex === null;
    document.getElementById('deleteNoteButton').hidden = editingNoteIndex === null;
    const category = document.getElementById('noteCategorySelect');
    category.innerHTML = '<option value="">No category</option>' + state.categories.map(function (item) { return '<option value="' + escapeHtml(item) + '">' + escapeHtml(item) + '</option>'; }).join('');
    category.value = note.category || '';
    document.getElementById('editorWordCount').textContent = countWords(note.body) + ' words';
    document.getElementById('noteEditorView').hidden = false;
    document.getElementById('noteTitleInput').focus();
  }

  function countWords(text) {
    return text.trim() ? text.trim().split(/\s+/).length : 0;
  }

  function closeNoteEditor() {
    document.getElementById('noteEditorView').hidden = true;
    showView(editingNoteIndex === null ? 'home' : 'notes');
  }

  function saveNote() {
    const title = document.getElementById('noteTitleInput').value.trim();
    if (!title) {
      document.getElementById('noteTitleInput').focus();
      showToast('Add a title before saving.');
      return;
    }
    const note = { title: title, body: document.getElementById('noteBodyInput').value.trim(), category: document.getElementById('noteCategorySelect').value, date: new Date().toLocaleDateString(), attachments: editorAttachments.slice() };
    if (editingNoteIndex === null) state.notes.unshift(note);
    else state.notes[editingNoteIndex] = note;
    save();
    document.getElementById('noteEditorView').hidden = true;
    renderHome(document.getElementById('globalSearch').value);
    showView('notes');
    showToast('Note saved.');
  }

  function deleteNote() {
    if (editingNoteIndex === null) return;
    state.bin.unshift({ note: state.notes.splice(editingNoteIndex, 1)[0], deletedAt: Date.now() });
    selectedNotes.clear();
    save();
    document.getElementById('noteEditorView').hidden = true;
    renderHome();
    showView('notes');
    showToast('Note moved to the bin.');
  }

  function archiveNote(index) {
    const noteIndex = Number.isInteger(index) ? index : editingNoteIndex;
    if (noteIndex === null || !state.notes[noteIndex]) return;
    state.archived.unshift(state.notes.splice(noteIndex, 1)[0]);
    selectedNotes.clear();
    save();
    document.getElementById('noteEditorView').hidden = true;
    editingNoteIndex = null;
    renderHome();
    showView(activeView === 'home' ? 'home' : 'notes');
    showToast('Note archived.');
  }

  function addNoteToTask(index) {
    const note = state.notes[index];
    if (!note) return;
    state.tasks.unshift({ title: note.title.trim() || 'Untitled note', done: false });
    save();
    renderHome(document.getElementById('globalSearch').value);
    showView(activeView);
    showToast('Note added to tasks.');
  }

  function addNoteToReminder(index) {
    const note = state.notes[index];
    if (!note) return;
    openReminderDialog();
    document.getElementById('inputDialogValue').value = note.title.trim() || 'Untitled note';
    document.getElementById('reminderDateInput').focus();
  }

  function renderEditorAttachments() {
    const host = document.getElementById('noteEditorAttachments');
    host.innerHTML = editorAttachments.map(function (attachment) {
      return '<a class="note-attachment" href="' + escapeHtml(attachment.dataUrl) + '" download="' + escapeHtml(attachment.name) + '">' + escapeHtml(attachment.name) + '</a>';
    }).join('');
  }

  function attachFilesToEditor(files) {
    const allowedFile = /\.(docx|pdf|pptx|png|jpe?g|gif|webp|bmp)$/i;
    const validFiles = Array.from(files).filter(function (file) {
      if (!allowedFile.test(file.name)) {
        showToast('Choose a DOCX, PDF, PPTX, or image file.');
        return false;
      }
      if (file.size > 2 * 1024 * 1024) {
        showToast(file.name + ' is too large. Maximum size is 2 MB.');
        return false;
      }
      return true;
    });
    if (!validFiles.length) return;
    Promise.all(validFiles.map(function (file) {
      return new Promise(function (resolve, reject) {
        const reader = new FileReader();
        reader.addEventListener('load', function () { resolve({ name: file.name, dataUrl: String(reader.result) }); });
        reader.addEventListener('error', function () { reject(new Error('Could not read ' + file.name + '.')); });
        reader.readAsDataURL(file);
      });
    })).then(function (attachments) {
      editorAttachments = editorAttachments.concat(attachments);
      renderEditorAttachments();
      showToast(attachments.length === 1 ? 'File added to note.' : 'Files added to note.');
    }).catch(function (error) {
      showToast(error.message);
    });
  }

  function openInputDialog(title, label, action, withDate) {
    dialogAction = action;
    editingReminderId = null;
    document.getElementById('inputDialogTitle').textContent = title;
    document.getElementById('inputDialogLabel').textContent = label;
    const valueInput = document.getElementById('inputDialogValue');
    valueInput.type = action === 'google-email' ? 'email' : 'text';
    valueInput.autocomplete = action === 'google-email' ? 'email' : 'off';
    valueInput.required = action === 'google-email' || action === 'reminder';
    valueInput.value = action === 'google-email' ? (state.email || '') : '';
    document.getElementById('inputDialogDateLabel').textContent = action === 'event' ? 'Date and time' : 'Reminder time';
    const usesReminderFields = action === 'reminder';
    document.getElementById('inputDialogDateLabel').hidden = !withDate || usesReminderFields;
    document.getElementById('inputDialogDate').hidden = !withDate || usesReminderFields;
    document.getElementById('reminderFormFields').hidden = !usesReminderFields;
    document.getElementById('reminderDateInput').required = usesReminderFields;
    document.getElementById('reminderTimeInput').required = usesReminderFields;
    document.getElementById('reminderDescriptionInput').value = '';
    document.getElementById('reminderCategoryInput').value = '';
    document.getElementById('reminderDateInput').value = '';
    document.getElementById('reminderTimeInput').value = '';
    document.getElementById('reminderCategoryOptions').innerHTML = state.categories
      .map(function (category) { return '<option value="' + escapeHtml(category) + '"></option>'; })
      .join('');
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Manila';
    document.getElementById('reminderTimezoneNote').textContent =
      'Time zone: ' + timezone + '. The scheduled time will be saved in this time zone.';
    const selectedDate = [selectedCalendarDate.getFullYear(), String(selectedCalendarDate.getMonth() + 1).padStart(2, '0'), String(selectedCalendarDate.getDate()).padStart(2, '0')].join('-');
    document.getElementById('inputDialogDate').value = action === 'event' ? selectedDate + 'T09:00' : '';
    const dialog = document.getElementById('inputDialog');
    if (!dialog.open) dialog.showModal();
    document.getElementById('inputDialogValue').focus();
  }

  function openReminderDialog(reminder) {
    const editing = Boolean(reminder);
    openInputDialog(
      editing ? 'Edit reminder' : 'Add a reminder',
      'Reminder title',
      'reminder',
      false
    );
    editingReminderId = editing ? reminder.id : null;
    if (!reminder) return;
    document.getElementById('inputDialogValue').value = reminder.title || '';
    document.getElementById('reminderDescriptionInput').value = reminder.description || '';
    document.getElementById('reminderCategoryInput').value = reminder.category || '';
    const localDate = new Date(reminder.remind_at);
    if (!Number.isNaN(localDate.getTime())) {
      document.getElementById('reminderDateInput').value = [
        localDate.getFullYear(),
        String(localDate.getMonth() + 1).padStart(2, '0'),
        String(localDate.getDate()).padStart(2, '0')
      ].join('-');
      document.getElementById('reminderTimeInput').value =
        String(localDate.getHours()).padStart(2, '0') + ':' +
        String(localDate.getMinutes()).padStart(2, '0');
    }
  }

  function localTimezone() {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Manila';
  }

  async function saveReminderFromDialog(title) {
    const dateValue = document.getElementById('reminderDateInput').value;
    const timeValue = document.getElementById('reminderTimeInput').value;
    if (!dateValue || !timeValue) {
      showToast('Choose both a reminder date and time.');
      return;
    }

    const localDate = new Date(dateValue + 'T' + timeValue + ':00');
    if (Number.isNaN(localDate.getTime())) {
      showToast('That reminder date and time is invalid.');
      return;
    }
    const enteredDate = dateValue;
    const enteredTime = timeValue;
    const resolvedDate = [
      localDate.getFullYear(),
      String(localDate.getMonth() + 1).padStart(2, '0'),
      String(localDate.getDate()).padStart(2, '0')
    ].join('-');
    const resolvedTime = String(localDate.getHours()).padStart(2, '0') + ':' +
      String(localDate.getMinutes()).padStart(2, '0');
    if (resolvedDate !== enteredDate || resolvedTime !== enteredTime) {
      showToast('That local time does not exist because of a time-zone change. Choose another time.');
      return;
    }

    const reminder = {
      title: title,
      description: document.getElementById('reminderDescriptionInput').value.trim(),
      category: document.getElementById('reminderCategoryInput').value.trim() || null,
      remind_at: localDate.toISOString(),
      timezone: localTimezone()
    };
    const user = window.BSLPIAuth?.getUser?.();

    if (!user) {
      state.reminders.unshift(Object.assign({}, reminder, {
        when: formatReminderDate(reminder),
        status: 'local'
      }));
      save();
      showToast('Saved on this device only. Sign in to enable email reminders.');
    } else {
      const client = window.BSLPIAuth?.client;
      if (!client) {
        showToast('The secure reminder service is unavailable. Please try again.');
        return;
      }

      try {
        let result;
        if (editingReminderId) {
          result = await client
            .from('reminders')
            .update(reminder)
            .eq('id', editingReminderId)
            .select('id,title,description,remind_at,timezone,category,status,sent_at,created_at,updated_at,last_error,attempt_count')
            .maybeSingle();
        } else {
          result = await client
            .from('reminders')
            .insert(reminder)
            .select('id,title,description,remind_at,timezone,category,status,sent_at,created_at,updated_at,last_error,attempt_count')
            .single();
        }

        if (result.error) {
          console.error('Reminder save failed:', result.error.message);
          showToast('Could not save reminder: ' + result.error.message);
          return;
        }
        if (!result.data) {
          showToast('This reminder could not be found or is currently being sent.');
          return;
        }

        const existingIndex = remoteReminders.findIndex(function (item) {
          return item.id === result.data.id;
        });
        if (existingIndex === -1) remoteReminders.unshift(result.data);
        else remoteReminders[existingIndex] = result.data;
        showToast(editingReminderId ? 'Reminder updated.' : 'Email reminder scheduled.');
      } catch (error) {
        console.error('Reminder save request failed:', error);
        showToast('Could not reach the reminder service. Your reminder was not saved.');
        return;
      }
    }

    editingReminderId = null;
    document.getElementById('inputDialog').close();
    renderHome();
    if (activeView !== 'home') showView(activeView);
  }

  async function deleteRemoteReminder(reminderId) {
    const client = window.BSLPIAuth?.client;
    if (!client || !activeUserId) {
      showToast('Sign in to manage email reminders.');
      return;
    }
    try {
      const { data, error } = await client
        .from('reminders')
        .delete()
        .eq('id', reminderId)
        .select('id')
        .maybeSingle();
      if (error) {
        console.error('Reminder delete failed:', error.message);
        showToast('Could not delete reminder: ' + error.message);
        return;
      }
      if (!data) {
        showToast('This reminder could not be found or is currently being sent.');
        return;
      }
      remoteReminders = remoteReminders.filter(function (reminder) {
        return reminder.id !== reminderId;
      });
      renderHome();
      if (activeView !== 'home') showView(activeView);
      showToast('Reminder deleted.');
    } catch (error) {
      console.error('Reminder delete request failed:', error);
      showToast('Could not reach the reminder service. The reminder was not deleted.');
    }
  }

  async function refreshRemoteReminders() {
    const userId = activeUserId;
    const client = window.BSLPIAuth?.client;
    if (!userId || !client) return;
    try {
      const { data, error } = await client
        .from('reminders')
        .select('id,title,description,remind_at,timezone,category,status,sent_at,created_at,updated_at,last_error,attempt_count')
        .order('remind_at', { ascending: true });
      if (userId !== activeUserId) return;
      if (error) {
        console.error('Could not load email reminders:', error.message);
        showToast('Email reminders could not be loaded. Please try again.');
        return;
      }
      remoteReminders = data || [];
      renderHome();
      if (activeView === 'reminders') showView('reminders');
    } catch (error) {
      console.error('Email reminder load request failed:', error);
      showToast('Could not reach the email reminder service.');
    }
  }

  function updateTimer() {
    const minutes = Math.floor(timerSeconds / 60).toString().padStart(2, '0');
    const seconds = (timerSeconds % 60).toString().padStart(2, '0');
    document.querySelectorAll('[data-timer-display]').forEach(function (display) { display.textContent = minutes + ':' + seconds; });
    const progress = document.getElementById('timerProgress');
    const phaseDuration = (timerPhase === 'focus' ? focusMinutes : breakMinutes) * 60;
    if (progress) progress.style.width = ((phaseDuration - timerSeconds) / phaseDuration * 100) + '%';
    document.querySelectorAll('.study-phase-label').forEach(function (label) { label.textContent = timerPhase === 'focus' ? 'FOCUS SESSION' : 'BREAK TIME'; });
  }

  function updateTimerButtons() {
    document.querySelectorAll('[data-timer-toggle]').forEach(function (button) {
      const running = Boolean(timerInterval);
      button.textContent = button.closest('.study-timer-page') ? (running ? 'Pause session' : (timerPhase === 'focus' ? 'Start focus' : 'Start break')) : (running ? 'Ⅱ' : '▶');
      button.setAttribute('aria-label', running ? 'Pause study timer' : 'Start study timer');
    });
  }

  function toggleTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    } else {
      timerInterval = setInterval(function () {
        timerSeconds -= 1;
        if (timerSeconds <= 0) {
          timerPhase = timerPhase === 'focus' ? 'break' : 'focus';
          timerSeconds = (timerPhase === 'focus' ? focusMinutes : breakMinutes) * 60;
          showToast(timerPhase === 'break' ? 'Focus session complete. Break time.' : 'Break complete. Ready to focus?');
        }
        updateTimer();
        updateTimerButtons();
      }, 1000);
    }
    updateTimerButtons();
  }

  function resetTimer() {
    if (timerInterval) clearInterval(timerInterval);
    timerInterval = null;
    timerPhase = 'focus';
    timerSeconds = focusMinutes * 60;
    updateTimer();
    updateTimerButtons();
  }

  document.addEventListener('click', function (event) {
    const viewButton = event.target.closest('[data-view]');
    if (viewButton) { showView(viewButton.dataset.view); return; }
    const removeCategory = event.target.closest('[data-remove-category]');
    if (removeCategory) {
      const removed = state.categories.splice(Number(removeCategory.dataset.removeCategory), 1)[0];
      if (removed) {
        state.notes.forEach(function (note) { if (note.category === removed) note.category = ''; });
        if (selectedCategory === removed) selectedCategory = 'All notes';
        save();
        renderHome(document.getElementById('globalSearch').value);
        if (activeView === 'notes') showView('notes');
      }
      return;
    }
    const categoryButton = event.target.closest('[data-category]');
    if (categoryButton) {
      selectedCategory = categoryButton.dataset.category;
      renderCategories();
      showView('notes');
      return;
    }
    const actionButton = event.target.closest('[data-action]');
    if (actionButton) {
      if (actionButton.dataset.action === 'new-task') openInputDialog('Add a task', 'Task name', 'task', false);
      if (actionButton.dataset.action === 'new-reminder') openReminderDialog();
      if (actionButton.dataset.action === 'new-goal') openInputDialog('Add a weekly goal', 'Goal', 'goal', false);
      if (actionButton.dataset.action === 'new-note') openNoteEditor();
      if (actionButton.dataset.action === 'sync') {
  if (window.BSLPIAuth) {
    window.BSLPIAuth.openAccount();
  } else {
    showToast('Authentication is still loading. Please try again.');
  }
  return;
}
      if (actionButton.dataset.action === 'new-event') openInputDialog('Add a calendar event', 'Event title', 'event', true);
      return;
    }
    const selectNoteButton = event.target.closest('[data-select-note]');
    if (selectNoteButton) {
      const noteIndex = Number(selectNoteButton.dataset.selectNote);
      if (selectedNotes.has(noteIndex)) selectedNotes.delete(noteIndex);
      else selectedNotes.add(noteIndex);
      showView('notes');
      return;
    }
    if (event.target.closest('[data-delete-selected-notes]')) {
      const deletedAt = Date.now();
      Array.from(selectedNotes).sort(function (a, b) { return a - b; }).forEach(function (index) {
        if (state.notes[index]) state.bin.unshift({ note: state.notes[index], deletedAt: deletedAt });
      });
      Array.from(selectedNotes).sort(function (a, b) { return b - a; }).forEach(function (index) { state.notes.splice(index, 1); });
      selectedNotes.clear();
      save();
      renderHome(document.getElementById('globalSearch').value);
      showView('notes');
      showToast('Selected notes moved to the bin.');
      return;
    }
    const archiveButton = event.target.closest('[data-archive-note]');
    if (archiveButton) { archiveNote(Number(archiveButton.dataset.archiveNote)); return; }
    const noteToTaskButton = event.target.closest('[data-note-to-task]');
    if (noteToTaskButton) { addNoteToTask(Number(noteToTaskButton.dataset.noteToTask)); return; }
    const noteToReminderButton = event.target.closest('[data-note-to-reminder]');
    if (noteToReminderButton) { addNoteToReminder(Number(noteToReminderButton.dataset.noteToReminder)); return; }
    const editReminderButton = event.target.closest('[data-edit-reminder]');
    if (editReminderButton) {
      const reminder = remoteReminders.find(function (item) {
        return item.id === editReminderButton.dataset.editReminder;
      });
      if (reminder) openReminderDialog(reminder);
      return;
    }
    const restoreButton = event.target.closest('[data-restore-note]');
    if (restoreButton) {
      const note = state.archived.splice(Number(restoreButton.dataset.restoreNote), 1)[0];
      if (note) { state.notes.unshift(note); save(); renderHome(); showView('archives'); }
      return;
    }
    const restoreBinButton = event.target.closest('[data-restore-bin]');
    if (restoreBinButton) {
      const entry = state.bin.splice(Number(restoreBinButton.dataset.restoreBin), 1)[0];
      if (entry) {
        state.notes.unshift(entry.note);
        save();
        renderHome();
        showView('bin');
        showToast('Note restored.');
      }
      return;
    }
    const deleteBinButton = event.target.closest('[data-delete-bin]');
    if (deleteBinButton) {
      state.bin.splice(Number(deleteBinButton.dataset.deleteBin), 1);
      save();
      showView('bin');
      showToast('Note permanently deleted.');
      return;
    }
    const noteButton = event.target.closest('[data-note]');
    if (noteButton) {
      const index = Number(noteButton.dataset.note);
      const note = state.notes[index];
      if (!note) return;
      openNoteEditor(index);
      return;
    }
    if (event.target.closest('#newNoteButton')) { openNoteEditor(); return; }
    if (event.target.closest('#addCategory')) {
      openInputDialog('Create a category', 'Category name', 'category', false);
      return;
    }
    if (event.target.closest('#profileButton')) {
  if (window.BSLPIAuth) {
    window.BSLPIAuth.openAccount();
  } else {
    showToast('Authentication is still loading. Please try again.');
  }
  return;
}
    const selectedTheme = event.target.closest('[data-theme-mode]');
    if (selectedTheme) {
      state.theme = selectedTheme.dataset.themeMode;
      save();
      applyAppearance();
      return;
    }
    if (event.target.closest('[data-clear-background]')) {
      state.backgroundPhoto = '';
      save();
      applyAppearance();
      showToast('Background photo removed.');
      return;
    }
    if (event.target.closest('[data-reset-accent]')) {
      state.accentColor = '#7648ee';
      save();
      applyAppearance();
      showToast('Accent color reset.');
      return;
    }
    const calendarMove = event.target.closest('[data-calendar-move]');
    if (calendarMove) { calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + Number(calendarMove.dataset.calendarMove), 1); selectedCalendarDate = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1); renderCalendar(); return; }
    const calendarDate = event.target.closest('[data-calendar-date]');
    if (calendarDate) { selectedCalendarDate = new Date(calendarDate.dataset.calendarDate + 'T12:00:00'); renderCalendar(); return; }
    if (event.target.closest('#dayOptions')) { openInputDialog('Add a task', 'Task name', 'task', false); return; }
    if (event.target.closest('#addGoal')) { openInputDialog('Add a weekly goal', 'Goal', 'goal', false); return; }
    if (event.target.closest('#archiveNoteButton')) { archiveNote(); return; }
    const deleteTask = event.target.closest('[data-delete-task]');
    if (deleteTask) { state.tasks.splice(Number(deleteTask.dataset.deleteTask), 1); save(); renderHome(); showView(activeView); return; }
    const deleteGoal = event.target.closest('[data-delete-goal]');
    if (deleteGoal) { state.goals.splice(Number(deleteGoal.dataset.deleteGoal), 1); save(); renderHome(); showView(activeView); return; }
    const deleteCloudReminder = event.target.closest('[data-delete-cloud-reminder]');
    if (deleteCloudReminder) {
      void deleteRemoteReminder(deleteCloudReminder.dataset.deleteCloudReminder);
      return;
    }
    const deleteReminder = event.target.closest('[data-delete-reminder]');
    if (deleteReminder) { state.reminders.splice(Number(deleteReminder.dataset.deleteReminder), 1); save(); renderHome(); showView(activeView); return; }
    const deleteEvent = event.target.closest('[data-delete-event]');
    if (deleteEvent) { state.events.splice(Number(deleteEvent.dataset.deleteEvent), 1); save(); renderHome(); showView('calendar'); return; }
    if (event.target.closest('#newThought')) {
      const thoughts = ['Progress is built one focused day at a time.', 'You are allowed to learn at your own pace.', 'A little effort today makes tomorrow easier.'];
      const current = document.getElementById('dailyThought').textContent;
      document.getElementById('dailyThought').textContent = thoughts[(thoughts.indexOf(current) + 1) % thoughts.length];
      return;
    }
    if (event.target.closest('[data-timer-toggle]')) { toggleTimer(); return; }
    if (event.target.closest('[data-timer-reset]')) { resetTimer(); return; }
    if (event.target.closest('[data-timer-settings]')) {
      const focusValue = Number(document.querySelector('[data-focus-minutes]').value);
      const breakValue = Number(document.querySelector('[data-break-minutes]').value);
      if (!Number.isInteger(focusValue) || focusValue < 1 || focusValue > 180 || !Number.isInteger(breakValue) || breakValue < 1 || breakValue > 60) {
        showToast('Focus must be 1–180 min and break 1–60 min.');
        return;
      }
      focusMinutes = focusValue;
      breakMinutes = breakValue;
      state.focusMinutes = focusMinutes;
      state.breakMinutes = breakMinutes;
      save();
      resetTimer();
      showToast('Timer durations saved.');
      return;
    }
  });

  document.getElementById('inputDialogForm').addEventListener('submit', async function (event) {
    event.preventDefault();
    const value = document.getElementById('inputDialogValue').value.trim();
    if (!value) { document.getElementById('inputDialogValue').focus(); return; }
    if (dialogAction === 'reminder') {
      await saveReminderFromDialog(value);
      return;
    }
    if (dialogAction === 'category') {
      if (!state.categories.includes(value)) state.categories.push(value);
      selectedCategory = value;
      renderHome();
    }
    if (dialogAction === 'task') state.tasks.unshift({ title: value, done: false });
    if (dialogAction === 'event') {
      const dateValue = document.getElementById('inputDialogDate').value;
      const date = dateValue ? dateValue.slice(0, 10) : [selectedCalendarDate.getFullYear(), String(selectedCalendarDate.getMonth() + 1).padStart(2, '0'), String(selectedCalendarDate.getDate()).padStart(2, '0')].join('-');
      const time = dateValue ? new Date(dateValue).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
      state.events.push({ title: value, date: date, time: time, sortTime: dateValue ? dateValue.slice(11, 16) : '' });
      selectedCalendarDate = new Date(date + 'T12:00:00');
      calendarMonth = new Date(selectedCalendarDate.getFullYear(), selectedCalendarDate.getMonth(), 1);
    }
    if (dialogAction === 'goal') state.goals.push({ title: value, done: false });
    if (dialogAction === 'checklist') state.checklist.push({ title: value, done: false });
    if (dialogAction === 'profile') state.name = value;
    if (dialogAction === 'google-email') {
      state.email = value.toLowerCase();
      const emailName = value.split('@')[0].replace(/[._-]+/g, ' ').trim();
      state.name = emailName.replace(/\b[a-z]/g, function (letter) { return letter.toUpperCase(); }) || value;
    }
    save();
    document.getElementById('inputDialog').close();
    renderHome();
    if (activeView !== 'home') showView(dialogAction === 'event' ? 'calendar' : activeView);
    if (dialogAction === 'google-email') showToast('Profile updated with ' + state.email + '. Profile changes are saved on this device.');
  });

  document.getElementById('inputDialogCancel').addEventListener('click', function () { document.getElementById('inputDialog').close(); });
  document.getElementById('closeNoteEditor').addEventListener('click', closeNoteEditor);
  document.getElementById('saveNoteButton').addEventListener('click', saveNote);
  document.getElementById('deleteNoteButton').addEventListener('click', deleteNote);
  document.getElementById('noteBodyInput').addEventListener('input', function (event) {
    document.getElementById('editorWordCount').textContent = countWords(event.target.value) + ' words';
  });

  document.addEventListener('input', function (event) {
    if (!event.target.matches('[data-accent-input]')) return;
    state.accentColor = normalizeAccent(event.target.value);
    save();
    applyAppearance();
  });

  document.addEventListener('change', function (event) {
    if (event.target.id === 'noteAttachmentInput') {
      attachFilesToEditor(event.target.files);
      event.target.value = '';
      return;
    }
    if (event.target.id === 'backgroundPhotoInput') {
      readImage(event.target.files[0], 3 * 1024 * 1024, function (imageUrl) {
        state.backgroundPhoto = imageUrl;
        save();
        applyAppearance();
        showToast('Background photo applied.');
      });
    }
  });

  document.addEventListener('change', function (event) {
    const checkbox = event.target.closest('[data-task]');
    if (checkbox) {
      const task = state.tasks[Number(checkbox.dataset.task)];
      if (task) task.done = checkbox.checked;
    }
    const goal = event.target.closest('[data-goal]');
    if (goal && state.goals[Number(goal.dataset.goal)]) state.goals[Number(goal.dataset.goal)].done = goal.checked;
    if (!checkbox && !goal) return;
    save();
    renderHome(document.getElementById('globalSearch').value);
    if (activeView !== 'home') showView(activeView);
  });

  document.getElementById('globalSearch').addEventListener('input', function (event) {
    renderTasks(event.target.value);
    if (activeView === 'notes' || activeView === 'tasks') showView(activeView);
  });
  document.addEventListener('keydown', function (event) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); document.getElementById('globalSearch').focus(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && !document.getElementById('noteEditorView').hidden) { event.preventDefault(); saveNote(); }
    if (event.key === 'Escape' && timerInterval) { clearInterval(timerInterval); timerInterval = null; document.getElementById('timerButton').textContent = '▶'; }
  });


  window.BSLPIApp = {
    onAuthChanged: async function (user, event) {
      const userId = user?.id || null;

      if (userId === activeUserId && cloudReady) return;
      if (!userId && !activeUserId) return;

      const generation = ++authGeneration;

      cloudReady = false;
      clearTimeout(cloudSaveTimer);

      if (!userId) {
        activeUserId = null;
        remoteReminders = [];
        state = createWorkspace(
          localStorage.getItem(guestStorageKey) ||
          JSON.stringify(starter)
        );
        renderLoadedWorkspace();
        return;
      }

      activeUserId = userId;
      remoteReminders = [];

      const client = window.BSLPIAuth?.client;
      if (!client) {
        console.error('Supabase client is unavailable.');
        return;
      }

      const { data, error } = await client
        .from('user_workspace')
        .select('workspace')
        .eq('user_id', userId)
        .maybeSingle();

      if (generation !== authGeneration) return;

      if (error) {
        console.error('Could not load cloud workspace:', error.message);

        state = createWorkspace(
          localStorage.getItem(userStorageKey(userId)) ||
          JSON.stringify(starter)
        );

        renderLoadedWorkspace();
        showToast('Cloud loading failed. Local data is being shown.');
        return;
      }

      if (data?.workspace) {
        state = createWorkspace(data.workspace);
        localStorage.setItem(
          userStorageKey(userId),
          JSON.stringify(state)
        );
      } else {
        const alreadyMigrated = localStorage.getItem(migrationKey);
        const cached = localStorage.getItem(userStorageKey(userId));

        if (!alreadyMigrated && localStorage.getItem(storageKey)) {
          state = createWorkspace(localStorage.getItem(storageKey));

          const { error: migrationError } = await client
            .from('user_workspace')
            .upsert({
              user_id: userId,
              workspace: state,
              updated_at: new Date().toISOString()
            }, {
              onConflict: 'user_id'
            });

          if (generation !== authGeneration) return;

          if (migrationError) {
            console.error('Migration failed:', migrationError.message);
            showToast('Old data migration failed. Please try again.');
            return;
          }

          localStorage.setItem(migrationKey, userId);
          localStorage.setItem(
            userStorageKey(userId),
            JSON.stringify(state)
          );
        } else {
          state = createWorkspace(cached || JSON.stringify(starter));
        }
      }

      if (generation !== authGeneration) return;

      await refreshRemoteReminders();
      if (generation !== authGeneration) return;

      cloudReady = true;
      renderLoadedWorkspace();

      if (!data?.workspace && localStorage.getItem(migrationKey) !== userId) {
        save();
      }
    }
  };

  const restoredUser = window.BSLPIAuth?.getUser?.();
  if (restoredUser) {
    window.BSLPIApp.onAuthChanged(restoredUser, 'INITIAL_BRIDGE');
  }

  applyAppearance();
  renderIcons();
  renderHome();
  updateTimer();
  setInterval(function () {
    purgeExpiredBin();
    if (activeView === 'bin') showView('bin');
  }, 60 * 60 * 1000);
  setInterval(function () {
    if (activeUserId) void refreshRemoteReminders();
  }, 60 * 1000);
})();