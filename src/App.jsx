import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AREAS,
  AREA_BY_ID,
  GLOBAL_HABITS,
  HAWKINS_LEVELS,
  HAWKINS_BY_VALUE,
  HAWKINS_BANDS,
  MOODS,
  TASK_STATUS,
  TASK_STATUS_BY_ID
} from './areas.js';
import {
  todayKey,
  formatDate,
  monthLabel,
  dateFromKey,
  daysBetween,
  uid,
  pad2
} from './storage.js';
import { api, isConfigured } from './api.js';
import {
  ResponsiveContainer,
  ComposedChart,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip,
  Line,
  LineChart,
  BarChart,
  Bar,
  ScatterChart,
  Scatter
} from 'recharts';
import {
  kgToLb,
  lbToKg,
  kgToStonesLbs,
  stonesLbsToKg,
  isPlausibleKg,
  formatWeight,
  formatDelta,
  weightSeries,
  rollingMean,
  totalChange,
  weeklyRate,
  WEIGHT_UNITS,
  DEFAULT_WEIGHT_UNIT,
  MIN_KG,
  MAX_KG
} from './weight.js';

// ----------------------------------------------------------------------------
// Boot
// ----------------------------------------------------------------------------

function BootScreen() {
  return (
    <div className="boot-screen">
      <div className="boot-mark" aria-hidden="true">
        ◐
      </div>
      <div className="boot-text">Loading your dashboard…</div>
    </div>
  );
}

function SignInScreen({ onSignIn, error, configured }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setMsg('Enter your email and password.');
      return;
    }
    setBusy(true);
    setMsg(null);
    const err = await onSignIn(email.trim(), password);
    if (err) setMsg(err);
    setBusy(false);
  };

  if (!configured) {
    return (
      <div className="signin-screen">
        <div className="signin-card">
          <div className="signin-mark" aria-hidden="true">
            ◐
          </div>
          <h1 className="signin-title">Not configured</h1>
          <p className="signin-sub">
            Add these to <code>.env.local</code> in the project root, then
            restart the dev server:
          </p>
          <pre className="signin-code">
            VITE_SUPABASE_URL=https://YOUR-PROJECT.supabase.co{'\n'}
            VITE_SUPABASE_ANON_KEY=your-anon-key
          </pre>
          <p className="signin-note">
            Only the <strong>anon public</strong> key belongs here. Never the
            service role key.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="signin-screen">
      <form className="signin-card" onSubmit={submit}>
        <div className="signin-mark" aria-hidden="true">
          ◐
        </div>
        <h1 className="signin-title">LIFE.DASHBOARD</h1>
        <p className="signin-sub">Sign in to load your data.</p>

        <label className="signin-field">
          <span className="signin-label">email</span>
          <input
            type="email"
            className="signin-input"
            value={email}
            autoComplete="username"
            onChange={(e) => setEmail(e.target.value)}
            autoFocus
          />
        </label>

        <label className="signin-field">
          <span className="signin-label">password</span>
          <input
            type="password"
            className="signin-input"
            value={password}
            autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>

        {msg && (
          <div className="signin-error" role="alert">
            {msg}
          </div>
        )}

        <button
          type="submit"
          className="signin-submit"
          disabled={busy}
        >
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

export default function App() {
  const [view, setView] = useState('daily');
  const [activeAreaId, setActiveAreaId] = useState(AREAS[0].id);
  const [viewingDate, setViewingDate] = useState(todayKey());

  const [habits, setHabits] = useState([]);
  const [habitData, setHabitData] = useState({});
  const [taskData, setTaskData] = useState({});
  const [journalData, setJournalData] = useState({});
  const [dailyData, setDailyData] = useState({});
  const [weightData, setWeightData] = useState({});
  const [settings, setSettings] = useState({ weightUnit: DEFAULT_WEIGHT_UNIT });

  // Journal drafts live here rather than in the journal view, so switching
  // views does not throw away what was typed. Keyed by day, because each day
  // has its own entry. Nothing is written to the network until Save.
  const [journalDrafts, setJournalDrafts] = useState({});

  // A single toast, used for the one action that needs a way back: deleting
  // a task. One at a time on purpose -- two toasts argue with each other.
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  const showToast = useCallback((next) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(next);
    if (next.timeout === 0) return;
    toastTimer.current = setTimeout(() => setToast(null), next.timeout || 6000);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    []
  );

  // Merge a patch into a day's draft and mark it unsaved.
  const setJournalDraft = useCallback((dayKey, patch) => {
    setJournalDrafts((prev) => ({
      ...prev,
      [dayKey]: {
        text: prev[dayKey]?.text ?? '',
        tags: prev[dayKey]?.tags ?? [],
        ...patch,
        dirty: true
      }
    }));
  }, []);

  // Drop the draft once the entry is saved -- the saved row is the truth.
  const clearJournalDraft = useCallback((dayKey) => {
    setJournalDrafts((prev) => {
      if (!(dayKey in prev)) return prev;
      const next = { ...prev };
      delete next[dayKey];
      return next;
    });
  }, []);

  const anyJournalDirty = useMemo(
    () => Object.values(journalDrafts).some((d) => d && d.dirty),
    [journalDrafts]
  );

  // Unsaved journal text would be lost to a refresh or a closed tab. The
  // browser's own prompt is the only thing that can stop that.
  useEffect(() => {
    if (!anyJournalDirty) return undefined;
    const onBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [anyJournalDirty]);

  // Three real states, not a boolean. Rendering the loaded UI while still
  // fetching looks exactly like your entire history being deleted, so the
  // loading state gets its own screen.
  const [authState, setAuthState] = useState('checking'); // checking|signedOut|ready
  const [loadError, setLoadError] = useState(null);
  const [saveError, setSaveError] = useState(null);

  // Write failures must be visible. localStorage always succeeded, so it is
  // easy to forget that a network write can silently not happen.
  const onApiError = useCallback((what, err) => {
    setSaveError(`${what}: ${err?.message || err}`);
  }, []);

  const db = useMemo(
    () => api({ onError: onApiError }),
    [onApiError]
  );

  const loadAll = useCallback(async () => {
    const res = await db.hydrate();
    if (!res.ok) {
      setLoadError(res.error?.message || 'Could not load your data.');
      setAuthState('signedOut');
      return;
    }
    const d = res.data;
    const nextHabits = d.habits.length
      ? d.habits
      : GLOBAL_HABITS.map((h) => ({ ...h }));
    setHabits(nextHabits);
    setHabitData(d.habitData);
    setTaskData(d.taskData);
    setJournalData(d.journalData);
    setDailyData(d.dailyData);
    setWeightData(d.weightData);
    setSettings(d.settings);
    // First run: seed the default habits. Idempotent, so safe on every boot.
    if (!d.habits.length) await db.saveHabits(nextHabits);
    setLoadError(null);
    setAuthState('ready');
  }, [db]);

  // Resolve the session, then load. Re-runs when the session changes.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await db.getSession();
      if (cancelled) return;
      if (!res.ok || !res.data) {
        setAuthState('signedOut');
        return;
      }
      await loadAll();
    })();
    return () => {
      cancelled = true;
    };
  }, [db, loadAll]);

  const handleSignIn = async (email, password) => {
    setLoadError(null);
    const res = await db.signIn(email, password);
    if (!res.ok) return res.error?.message || 'Could not sign in.';
    await loadAll();
    return null;
  };

  const handleSignOut = async () => {
    await db.signOut();
    setHabits([]);
    setHabitData({});
    setTaskData({});
    setJournalData({});
    setDailyData({});
    setWeightData({});
    setAuthState('signedOut');
  };

  // Every mutation below is an explicit call. There are deliberately no
  // "save the whole state" effects: a network write on every state change
  // means a request per keystroke in the journal textarea.

  const setWeightUnit = (weightUnit) => {
    setSettings((prev) => ({ ...prev, weightUnit }));
    db.saveSettings({ weightUnit });
  };

  // Each of these updates local state *and* fires exactly one network write.
  // Local state stays the source of truth for rendering, so the UI does not
  // wait on the network, and a slow connection never blocks typing.

  const saveHabitDone = useCallback(
    (habitId, day, done) => {
      setHabitData((prev) => {
        const forDay = { ...(prev[day] || {}) };
        if (done) forDay[habitId] = true;
        else delete forDay[habitId];
        const next = { ...prev };
        if (Object.keys(forDay).length === 0) delete next[day];
        else next[day] = forDay;
        return next;
      });
      db.setHabitDone(habitId, day, done);
    },
    [db]
  );

  const saveJournalEntry = useCallback(
    (day, entry) => {
      setJournalData((prev) => ({ ...prev, [day]: entry }));
      db.upsertJournalEntry(day, entry);
    },
    [db]
  );

  const saveCheckIn = useCallback(
    (day, entry) => {
      setDailyData((prev) => ({ ...prev, [day]: entry }));
      db.upsertCheckIn(day, entry);
    },
    [db]
  );

  const clearCheckIn = useCallback(
    (day) => {
      setDailyData((prev) => {
        const next = { ...prev };
        delete next[day];
        return next;
      });
      db.clearCheckIn(day);
    },
    [db]
  );

  const saveWeight = useCallback(
    (day, kg) => {
      setWeightData((prev) => ({ ...prev, [day]: { kg, savedAt: Date.now() } }));
      db.upsertWeight(day, kg);
    },
    [db]
  );

  const clearWeight = useCallback(
    (day) => {
      setWeightData((prev) => {
        const next = { ...prev };
        delete next[day];
        return next;
      });
      db.clearWeight(day);
    },
    [db]
  );

  const saveTask = useCallback(
    (task) => {
      setTaskData((prev) => {
        // Strip the task out of every area first, then add it to the target.
        // Without this, changing a task's area left it in the one it left
        // AND the one it moved to -- a duplicate that disappeared again on
        // the next load, because the database row had been updated
        // correctly. Mirrors deleteTask below.
        const next = {};
        for (const [areaId, list] of Object.entries(prev)) {
          next[areaId] = list.filter((t) => t.id !== task.id);
        }
        next[task.areaId] = [...(next[task.areaId] || []), task];
        return next;
      });
      db.createTask(task);
    },
    [db]
  );

  const deleteTask = useCallback(
    (id) => {
      // Keep the row before it goes, so Undo can put it back exactly as it
      // was -- same id, same deadline, same status. api.js upserts tasks on
      // (user_id, id), so putting it back is the same write that created it.
      let removed = null;
      for (const list of Object.values(taskData)) {
        const found = list.find((t) => t.id === id);
        if (found) {
          removed = found;
          break;
        }
      }
      setTaskData((prev) => {
        const next = {};
        for (const [areaId, list] of Object.entries(prev)) {
          next[areaId] = list.filter((t) => t.id !== id);
        }
        return next;
      });
      db.deleteTask(id);
      if (!removed) return;
      showToast({
        key: id,
        message: `Deleted "${removed.title || 'Untitled task'}"`,
        actionLabel: 'Undo',
        onAction: () => saveTask(removed),
        timeout: 8000
      });
    },
    [db, taskData, saveTask, showToast]
  );

  const today = todayKey();

  // Clamp viewing date — never let it slip into the future.
  const safeViewingDate =
    viewingDate > today ? today : viewingDate;

  if (authState === 'checking') {
    return (
      <div className="app">
        <main className="main">
          <BootScreen />
        </main>
      </div>
    );
  }

  if (authState === 'signedOut') {
    return (
      <div className="app">
        <main className="main">
          <SignInScreen
            onSignIn={handleSignIn}
            error={loadError}
            configured={isConfigured}
          />
        </main>
      </div>
    );
  }

  return (
    <div className="app">
      <Header
        view={view}
        setView={setView}
        viewingDate={safeViewingDate}
        setViewingDate={setViewingDate}
        today={today}
        onSignOut={handleSignOut}
      />
      {saveError && (
        <div className="save-error-banner" role="alert">
          <span className="save-error-text">{saveError}</span>
          <button
            type="button"
            className="save-error-dismiss"
            onClick={() => setSaveError(null)}
          >
            Dismiss
          </button>
        </div>
      )}
      <main className="main">
        {view === 'habits' && (
          <HabitsView
            habits={habits}
            habitData={habitData}
            today={today}
            viewingDate={safeViewingDate}
            setViewingDate={setViewingDate}
            onToggleHabit={saveHabitDone}
          />
        )}
        {view === 'tasks' && (
          <TasksView
            activeAreaId={activeAreaId}
            setActiveAreaId={setActiveAreaId}
            taskData={taskData}
            setTaskData={setTaskData}
            onTaskSave={saveTask}
            onTaskDelete={deleteTask}
          />
        )}
        {view === 'journal' && (
          <JournalView
            journalData={journalData}
            drafts={journalDrafts}
            onDraftChange={setJournalDraft}
            onDraftSaved={clearJournalDraft}
            onSaveEntry={saveJournalEntry}
            viewingDate={safeViewingDate}
            setViewingDate={setViewingDate}
            today={today}
          />
        )}
        {view === 'daily' && (
          <DailyView
            dailyData={dailyData}
            taskData={taskData}
            habitData={habitData}
            habits={habits}
            journalData={journalData}
            journalDrafts={journalDrafts}
            viewingDate={safeViewingDate}
            setViewingDate={setViewingDate}
            today={today}
            onTaskSave={saveTask}
            onOpenTask={(task) => {
              if (task && task.areaId) setActiveAreaId(task.areaId);
              setView('tasks');
            }}
            onOpenJournal={() => setView('journal')}
            onOpenHabits={() => setView('habits')}
            onSaveCheckIn={saveCheckIn}
            onClearCheckIn={clearCheckIn}
            onSaveWeight={saveWeight}
            onClearWeight={clearWeight}
            weightData={weightData}
            weightUnit={settings.weightUnit}
            setWeightUnit={setWeightUnit}
          />
        )}
        {view === 'analytics' && (
          <AnalyticsView
            habitData={habitData}
            habits={habits}
            dailyData={dailyData}
            taskData={taskData}
            journalData={journalData}
            weightData={weightData}
            weightUnit={settings.weightUnit}
            today={today}
          />
        )}
        </main>
      <BottomNav view={view} setView={setView} />
      {toast && (
        <div className="toast" role="status" aria-live="polite">
          <span className="toast-text">{toast.message}</span>
          {toast.actionLabel && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                toast.onAction?.();
                setToast(null);
              }}
            >
              {toast.actionLabel}
            </button>
          )}
        </div>
      )}
      </div>
    );
  }

// ----------------------------------------------------------------------------
// Header
// ----------------------------------------------------------------------------

// The five views, with the accent each one owns. Declared once so the header
// pills and the mobile bottom bar cannot drift apart. `short` exists because
// "Analytics" does not fit in a fifth of a 360px bottom bar next to its
// siblings -- the full label stays on the wider header pills.
const NAV_ITEMS = [
  { id: 'daily', label: 'Daily', icon: '◉', accent: '--accent-daily' },
  { id: 'habits', label: 'Habits', icon: '✓', accent: '--accent-habits' },
  { id: 'tasks', label: 'Tasks', icon: '◫', accent: '--accent-areas' },
  { id: 'journal', label: 'Journal', icon: '✎', accent: '--accent-journal' },
  {
    id: 'analytics',
    label: 'Analytics',
    short: 'Stats',
    icon: '◑',
    accent: '--accent-analytics'
  }
];

// Persistent bottom navigation, shown instead of the header pills on small
// screens. Always visible rather than behind a hamburger, so switching views
// is one tap and always in the same place.
function BottomNav({ view, setView }) {
  return (
    <nav className="bottom-nav" aria-label="Primary">
      {NAV_ITEMS.map((item) => {
        const active = view === item.id;
        return (
          <button
            key={item.id}
            type="button"
            className={`bottom-nav-item ${active ? 'is-active' : ''}`}
            style={{ '--tab-accent': `var(${item.accent})` }}
            aria-current={active ? 'page' : undefined}
            onClick={() => setView(item.id)}
          >
            <span className="bottom-nav-icon" aria-hidden="true">
              {item.icon}
            </span>
            <span className="bottom-nav-label">{item.short || item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

function Header({
  view,
  setView,
  viewingDate,
  setViewingDate,
  today,
  onSignOut
}) {
  const isToday = viewingDate === today;
  const dateInputRef = useRef(null);
  const headerRef = useRef(null);

  // Publish the header's height as a CSS variable. Anything that sticks below
  // it -- the analytics jump bar -- needs that offset, and the number changes
  // at every breakpoint, so it is measured rather than guessed.
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return undefined;
    const publish = () => {
      document.documentElement.style.setProperty('--header-h', `${el.offsetHeight}px`);
    };
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // With the graphs hidden on small screens, this date picker is the only
  // way to reach another day, so the menu must not swallow it.
  const openDatePicker = () => {
    const el = dateInputRef.current;
    if (!el) return;
    try {
      if (typeof el.showPicker === 'function') {
        el.showPicker();
      } else {
        el.focus();
        el.click();
      }
    } catch {
      el.focus();
    }
  };

  return (
    <header className="header" ref={headerRef}>
      <div className="header-top">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ◐
          </span>
          <span className="brand-name">LIFE.DASHBOARD</span>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="today-btn signout-btn"
            onClick={onSignOut}
            title="Sign out"
            aria-label="Sign out"
          >
            <span className="signout-icon" aria-hidden="true">
              ⏻
            </span>
          </button>
        </div>
      </div>
      <div className="header-nav-row">
      <nav className="topnav" aria-label="Primary">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`nav-pill ${view === item.id ? 'is-active' : ''}`}
            style={{ '--nav-accent': `var(${item.accent})` }}
            onClick={() => setView(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <div className="header-date">
        <div
          className={`date-chip ${isToday ? '' : 'is-past'}`}
          role="button"
          tabIndex={0}
          onClick={openDatePicker}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openDatePicker();
            }
          }}
          title="Jump to date"
        >
          <span className="date-chip-icon" aria-hidden="true">
            ⌗
          </span>
          <span className="date-chip-display">
            <span className="date-chip-eyebrow">
              {isToday ? 'today' : 'viewing'}
            </span>
            <span className="date-chip-value">{formatShortDate(viewingDate)}</span>
            <span className="date-chip-chevron" aria-hidden="true">
              ▾
            </span>
          </span>
          <input
            ref={dateInputRef}
            type="date"
            className="date-chip-input"
            value={viewingDate}
            max={today}
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              const next = e.target.value;
              if (!next) return;
              setViewingDate(next > today ? today : next);
            }}
          />
        </div>
        {!isToday && (
          <button
            type="button"
            className="today-btn"
            onClick={() => setViewingDate(today)}
          >
            ← Today
          </button>
        )}
      </div>
      </div>
    </header>
  );
}

function formatShortDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  });
}

// ----------------------------------------------------------------------------
// Habits view — year heatmap + today's toggles + per-habit streaks
// ----------------------------------------------------------------------------

function HabitsView({
  habits,
  habitData,
  today,
  viewingDate,
  setViewingDate,
  onToggleHabit
}) {
  const currentYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(currentYear);

  // Build the heatmap grid once per year.
  const grid = useMemo(() => buildYearGrid(year), [year]);

  // Per-habit streak (always anchored to today).
  const streaks = useMemo(() => {
    const out = {};
    for (const h of habits) {
      out[h.id] = computeStreak(habitData, h.id, today);
    }
    return out;
  }, [habits, habitData, today]);

  // Year-to-date totals.
  const yearStats = useMemo(
    () => computeYearStats(habitData, grid, habits.length, today),
    [habitData, grid, habits.length, today]
  );

  const toggleHabit = (habitId, dateKey) => {
    if (dateKey > today) return; // future
    onToggleHabit(habitId, dateKey, !habitData[dateKey]?.[habitId]);
  };

  const jumpToDay = (dateKey) => {
    if (dateKey > today) return;
    setViewingDate(dateKey);
    // Nudge the heatmap to the year we just selected, if needed.
    setYear(Number(dateKey.slice(0, 4)));
  };

  const isViewingToday = viewingDate === today;

  return (
    <section className="habits-view">
      <div className="year-header">
        <div>
          <div className="year-eyebrow">Year in pixels</div>
          <h1 className="year-title">{year}</h1>
        </div>
        <div className="year-nav">
          <button
            type="button"
            className="year-nav-btn"
            onClick={() => setYear((y) => y - 1)}
            aria-label="Previous year"
          >
            ←
          </button>
          {year !== currentYear && (
            <button
              type="button"
              className="year-today-btn"
              onClick={() => setYear(currentYear)}
            >
              Today
            </button>
          )}
          <button
            type="button"
            className="year-nav-btn"
            onClick={() => setYear((y) => Math.min(currentYear, y + 1))}
            disabled={year >= currentYear}
            aria-label="Next year"
          >
            →
          </button>
        </div>
      </div>

      <YearHeatmap
        grid={grid}
        today={today}
        year={year}
        levelFor={(k) =>
          levelFromCount(countCompleted(habitData[k]), habits.length)
        }
        tipFor={(k) => [
          `${countCompleted(habitData[k])} / ${habits.length} completed`
        ]}
        onSelect={jumpToDay}
        legendHint="· click any day to open it"
      />

      <YearStats stats={yearStats} year={year} />

      <section className="habit-list-section">
        <header className="section-header">
          <div>
            <h2 className="section-title">
              {isViewingToday ? "Today's Habits" : 'On ' + formatShortDate(viewingDate)}
            </h2>
            {!isViewingToday && (
              <div className="section-sub">
                Viewing a past day — backfill any missed habits.
              </div>
            )}
          </div>
          <span className="section-meta">
            {formatDate(viewingDate)}
          </span>
        </header>
        <div className="habit-list">
          {habits.map((h) => (
            <HabitRow
              key={h.id}
              habit={h}
              dateKey={viewingDate}
              checked={!!habitData[viewingDate]?.[h.id]}
              streak={streaks[h.id] || 0}
              onToggle={() => toggleHabit(h.id, viewingDate)}
            />
          ))}
        </div>
      </section>
    </section>
  );
}

// Build a 53-week × 7-day grid for the given year. Days outside `year`
// are still cells, just flagged as future-or-previous so we can dim them.
function buildYearGrid(year) {
  const jan1 = new Date(year, 0, 1);
  const dec31 = new Date(year, 11, 31);
  // Snap start back to the most recent Monday (or Jan 1 if it is Monday).
  const startOffset = (jan1.getDay() + 6) % 7;
  const start = new Date(jan1);
  start.setDate(start.getDate() - startOffset);
  // 53 columns gives a comfortable margin for any year.
  const cols = 53;
  const cells = new Array(cols * 7);
  for (let w = 0; w < cols; w++) {
    for (let d = 0; d < 7; d++) {
      const date = new Date(start);
      date.setDate(start.getDate() + w * 7 + d);
      const ymd = `${date.getFullYear()}-${pad2(
        date.getMonth() + 1
      )}-${pad2(date.getDate())}`;
      cells[w * 7 + d] = {
        key: ymd,
        year: date.getFullYear(),
        month: date.getMonth(),
        day: date.getDate(),
        week: w,
        weekday: d,
        inYear: date.getFullYear() === year
      };
    }
  }
  return { cells, cols, year, firstDate: start, lastDate: dec31 };
}

// Count consecutive days ending at (or before) `todayKey` where habitId is true.
// If today isn't done, the streak still ends on the most recent run.
function computeStreak(habitData, habitId, todayKeyStr) {
  const today = dateFromKey(todayKeyStr);
  let streak = 0;
  const cur = new Date(today);
  // First, decide the anchor: most recent day with the habit done.
  let anchor = null;
  for (let i = 0; i < 366; i++) {
    const k = todayKey(cur);
    if (habitData[k]?.[habitId]) {
      anchor = new Date(cur);
      break;
    }
    cur.setDate(cur.getDate() - 1);
  }
  if (!anchor) return 0;
  // Walk backwards from anchor counting true days.
  const walk = new Date(anchor);
  for (let i = 0; i < 366; i++) {
    const k = todayKey(walk);
    if (habitData[k]?.[habitId]) {
      streak++;
      walk.setDate(walk.getDate() - 1);
    } else {
      break;
    }
  }
  return streak;
}

// The earliest day inside `year` with at least one habit ticked, or null if
// that year has nothing logged. Day keys are 'YYYY-MM-DD', so they sort as
// strings. Scoped to a single year on purpose: each year keeps its own stats
// window, so a 2025 entry must not decide where 2026 starts.
function firstTrackedKey(habitData, year) {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  let min = null;
  for (const [key, day] of Object.entries(habitData || {})) {
    if (key < from || key > to) continue;
    if (countCompleted(day) === 0) continue;
    if (min == null || key < min) min = key;
  }
  return min;
}

const EMPTY_YEAR_STATS = {
  days: 0,
  completions: 0,
  perfectDays: 0,
  bestStreak: 0,
  pct: 0
};

function computeYearStats(habitData, grid, habitTotal, todayKeyStr) {
  const today = dateFromKey(todayKeyStr);
  const year = grid.year;
  // Walk day by day this year, and through full year if viewing past.
  const endKey =
    grid.year === today.getFullYear() ? todayKeyStr : `${year}-12-31`;

  // Start at the first day actually tracked, not Jan 1. Days before the first
  // tick are days the app was not yet in use, and counting them as tracked
  // drags the average toward zero in a way the user cannot act on: a person
  // keeping eight habits a day from their first week reads as 5%.
  // A year with nothing logged reads as zero, rather than a full year of 0%.
  const startKey = firstTrackedKey(habitData, year);
  if (!startKey || startKey > endKey) return EMPTY_YEAR_STATS;

  let days = 0;
  let completions = 0;
  let perfectDays = 0;
  let bestStreak = 0;
  let currentStreak = 0;
  const end = dateFromKey(endKey);
  const cur = dateFromKey(startKey);
  while (cur <= end) {
    const k = todayKey(cur);
    const day = habitData[k] || {};
    const done = Object.values(day).filter(Boolean).length;
    days++;
    completions += done;
    if (done >= habitTotal) perfectDays++;
    if (done > 0) {
      currentStreak++;
      if (currentStreak > bestStreak) bestStreak = currentStreak;
    } else {
      currentStreak = 0;
    }
    cur.setDate(cur.getDate() + 1);
  }
  const denom = habitTotal * days;
  const pct = denom > 0 ? Math.round((completions / denom) * 100) : 0;
  return { days, completions, perfectDays, bestStreak, pct };
}

// ----------------------------------------------------------------------------
// Year heatmap
// ----------------------------------------------------------------------------

// One GitHub-style year grid, reused by Habits and Daily Check-ins.
// `levelFor(key)` returns 0-4 (0 = no data). `tipFor(key)` returns the
// tooltip lines, which also become the cell's aria-label. `cellColorFor(key)`
// optionally overrides the fill with an exact colour, which is how the
// Analytics level grid paints each day in its own Map-of-Consciousness swatch
// instead of the coarse 5-step ramp.
function YearHeatmap({
  grid,
  today,
  year,
  levelFor,
  tipFor,
  onSelect,
  legendHint,
  tipClassName,
  cellColorFor
}) {
  const [hovered, setHovered] = useState(null); // { key, x, y }

  // Month label per column = first in-year cell whose month starts in that col.
  const monthCols = useMemo(() => {
    const seen = new Set();
    const out = new Array(grid.cols).fill(null);
    grid.cells.forEach((c) => {
      if (!c.inYear) return;
      if (c.weekday === 0 && !seen.has(c.month)) {
        seen.add(c.month);
        out[c.week] = c.month;
      }
    });
    return out;
  }, [grid]);

  const todayCellIdx = grid.cells.findIndex((c) => c.key === today);

  return (
    <div className="heatmap-wrap">
      <div className="heatmap">
        <div className="heatmap-months">
          {monthCols.map((m, i) => (
            <div key={i} className="heatmap-month-cell">
              {m != null ? monthLabel(year, m).split(' ')[0] : ''}
            </div>
          ))}
        </div>
        <div className="heatmap-body">
          <div className="heatmap-days">
            {['', 'Mon', '', 'Wed', '', 'Fri', ''].map((d, i) => (
              <div key={i} className="heatmap-day-label">
                {d}
              </div>
            ))}
          </div>
          <div
            className="heatmap-grid"
            style={{ gridTemplateColumns: `repeat(${grid.cols}, var(--cell))` }}
          >
            {grid.cells.map((c, i) => {
              const level = levelFor(c.key);
              const lines = tipFor(c.key);
              const isToday = i === todayCellIdx;
              const isFuture = c.key > today;
              const className = [
                'heatmap-cell',
                `lvl-${level}`,
                isToday ? 'is-today' : '',
                !c.inYear ? 'is-out' : '',
                isFuture ? 'is-future' : ''
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <button
                  key={i}
                  type="button"
                  className={className}
                  disabled={isFuture || !c.inYear}
                  aria-label={
                    lines.length ? `${c.key} · ${lines.join(' · ')}` : c.key
                  }
                  style={
                    cellColorFor
                      ? { background: cellColorFor(c.key) }
                      : undefined
                  }
                  onMouseEnter={(e) =>
                    setHovered({
                      key: c.key,
                      x: e.clientX,
                      y: e.clientY
                    })
                  }
                  onMouseMove={(e) =>
                    setHovered((h) =>
                      h ? { ...h, x: e.clientX, y: e.clientY } : h
                    )
                  }
                  onMouseLeave={() => setHovered(null)}
                  onFocus={(e) =>
                    setHovered({
                      key: c.key,
                      x: e.currentTarget.getBoundingClientRect().left,
                      y: e.currentTarget.getBoundingClientRect().top
                    })
                  }
                  onBlur={() => setHovered(null)}
                  onClick={() => {
                    // Toggling habits happens in the list below; here a
                    // click only navigates to that day.
                    if (onSelect) onSelect(c.key);
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>

      <div className="heatmap-legend" aria-hidden="true">
        <span className="legend-label">less</span>
        {[0, 1, 2, 3, 4].map((lvl) => (
          <span key={lvl} className={`legend-cell lvl-${lvl}`} />
        ))}
        <span className="legend-label">more</span>
        {legendHint && <span className="legend-hint">{legendHint}</span>}
      </div>

      {hovered && (
        <div
          className={tipClassName ? `heatmap-tip ${tipClassName}` : 'heatmap-tip'}
          style={{
            left: hovered.x,
            top: hovered.y
          }}
          role="tooltip"
        >
          <div className="tip-date">{formatDate(hovered.key)}</div>
          {tipFor(hovered.key).map((line) => (
            <div key={line} className="tip-count">
              {line}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function countCompleted(dayRecord) {
  if (!dayRecord) return 0;
  return Object.values(dayRecord).filter(Boolean).length;
}

function levelFromCount(count, total) {
  if (count === 0 || total === 0) return 0;
  const ratio = count / total;
  if (ratio <= 0.2) return 1;
  if (ratio <= 0.4) return 2;
  if (ratio <= 0.7) return 3;
  return 4;
}

// Buckets the 17-level vibe scale into the shared 5-step ramp used by every
// heatmap. This used to band a 0-100 score (vibe <= 25 -> 1, <= 75 -> 3), which
// was left over from before the vibe picker moved to the Map of Consciousness.
// Against levels of 20-700 that put only Shame at step 1 and everything from
// Willingness up at step 4, so the Daily graph read as near-maximum all year.
//
// Rank is the right input, not value: the scale is exponential (roughly 1.24x
// per level), so equal bands of raw value would cram everything interesting
// into one step and leave the extremes flat.
// Vibe is an ordinal ladder of 17 named stages, not a ratio scale: the step
// from 20 to 30 is not the same distance as 600 to 700. So nothing in this app
// averages the raw numbers -- it counts levels or compares their ranks. The
// mean of 20 and 700 is meaningless, which is exactly the trap a plain
// "average vibe" tile walks into.
const VIBE_RANK = Object.fromEntries(HAWKINS_LEVELS.map((l, i) => [l.value, i]));
const VIBE_BY_RANK = HAWKINS_LEVELS;

// Hawkins' own dividing lines. 250 Neutrality is where he puts the edge of the
// ego-states and the start of "life force"; 350 Acceptance is where the
// constructive range begins. Zone streaks are counted against these rather
// than an arbitrary threshold, because they are the numbers the model is
// built on.
const VIBE_ZONES = [
  { id: 'neutrality', label: 'Neutrality', min: 250 },
  { id: 'acceptance', label: 'Acceptance', min: 350 }
];

const VIBE_RAMP_STEPS = 4;

function levelFromVibe(vibe) {
  if (vibe == null) return 0;
  const rank = VIBE_RANK[vibe];
  if (rank == null) return 0;
  return 1 + Math.min(VIBE_RAMP_STEPS, Math.floor((rank / 16) * VIBE_RAMP_STEPS + 0.5));
}

// A day counts as "written" if it has any text or a mood. Days you never
// wrote on and days you skipped look identical on the graph — deliberately,
// since there is nothing useful to distinguish between them.
function hasJournalEntry(journalData, key) {
  const e = journalData[key];
  if (!e) return false;
  return !!(e.text || '').trim() || !!e.mood;
}

// Journal presence is binary: every written day gets the same level, so the
// grid shows that you showed up without ranking one day above another.
const JOURNAL_PRESENT_LEVEL = 3;

function journalLevel(journalData, key) {
  return hasJournalEntry(journalData, key) ? JOURNAL_PRESENT_LEVEL : 0;
}

const JOURNAL_PREVIEW_CHARS = 90;

// Tooltip lines for a day. Also the cell's aria-label.
function journalTipLines(journalData, key) {
  const e = journalData[key];
  if (!hasJournalEntry(journalData, key)) return ['No entry'];
  const out = [];
  if (e.mood) {
    const m = MOODS.find((x) => x.id === e.mood);
    if (m) out.push(`${m.emoji} ${m.label}`);
  }
  if (e.tags && e.tags.length > 0) {
    const names = e.tags.map((id) => AREA_BY_ID[id]?.name).filter(Boolean);
    if (names.length > 0) out.push(names.join(' · '));
  }
  const body = (e.text || '').replace(/\s+/g, ' ').trim();
  if (body) {
    out.push(
      body.length > JOURNAL_PREVIEW_CHARS
        ? `"${body.slice(0, JOURNAL_PREVIEW_CHARS).trimEnd()}…"`
        : `"${body}"`
    );
  }
  return out.length > 0 ? out : ['No text'];
}

// ----------------------------------------------------------------------------
// Year stats
// ----------------------------------------------------------------------------

function YearStats({ stats, year }) {
  return (
    <div className="year-stats">
      <Stat label="Completions" value={stats.completions.toLocaleString()} />
      <Stat label="Days tracked" value={stats.days.toLocaleString()} />
      <Stat
        label={`Perfect days`}
        value={stats.perfectDays.toLocaleString()}
      />
      <Stat label="Best streak" value={`${stats.bestStreak}d`} />
      <Stat label="Average" value={`${stats.pct}%`} />
    </div>
  );
}

function Stat({ label, value, delta, deltaSuffix }) {
  return (
    <div className="stat">
      <div className="stat-value">
        {value}
        {delta !== undefined && <Delta value={delta} suffix={deltaSuffix} />}
      </div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

// The small marker beside a headline number: how it moved against the same
// length of time immediately before this one. Null means there is nothing to
// compare against, which is not the same thing as "no change".
function Delta({ value, suffix = '%' }) {
  if (value == null) return <span className="analytics-delta is-none">—</span>;
  const cls = value > 0 ? 'is-up' : value < 0 ? 'is-down' : '';
  const arrow = value > 0 ? '▲' : value < 0 ? '▼' : '–';
  return (
    <span className={`analytics-delta ${cls}`}>
      {arrow} {Math.abs(value)}
      {suffix}
    </span>
  );
}

// ----------------------------------------------------------------------------
// Today's habits list — full-width clickable cards
// ----------------------------------------------------------------------------

function HabitRow({ habit, checked, onToggle, streak }) {
  return (
    <button
      type="button"
      className={`habit-card ${checked ? 'is-checked' : ''}`}
      onClick={onToggle}
      aria-pressed={checked}
    >
      <span className="habit-card-check" aria-hidden="true">
        <span className="habit-card-check-mark">✓</span>
      </span>
      <span className="habit-card-info">
        <span className="habit-card-name">{habit.name}</span>
        <span className="habit-card-note">{habit.note}</span>
      </span>
      <span className="habit-card-meta" title="Current streak">
        <span className="habit-card-streak-value">{streak}</span>
        <span className="habit-card-streak-suffix">d</span>
      </span>
    </button>
  );
}

// ----------------------------------------------------------------------------
// Tasks view — one panel per life area
// ----------------------------------------------------------------------------

// A task counts as open until it is finished or thrown away. Every count in
// this view — the area pills, the header total, the filter badges — is meant
// to answer "what is left to do", so all of them exclude done and rejected
// rather than counting the whole backlog.
function isOpenTask(t) {
  return t.status === 'todo' || t.status === 'in_progress';
}

function TasksView({
  activeAreaId,
  setActiveAreaId,
  taskData,
  setTaskData,
  onTaskSave,
  onTaskDelete
}) {
  const isAll = activeAreaId === 'all';
  const [drawerState, setDrawerState] = useState(null);

  const openCreate = () => setDrawerState({ mode: 'create' });
  const openEdit = (taskId) => setDrawerState({ mode: 'edit', taskId });
  const closeDrawer = () => setDrawerState(null);

  // Flatten tasks for the panel, ensuring each task carries its areaId.
  const aggregatedTasks = useMemo(() => {
    const out = [];
    for (const a of AREAS) {
      for (const t of taskData[a.id] || []) {
        out.push(t.areaId ? t : { ...t, areaId: a.id });
      }
    }
    return out;
  }, [taskData]);

  // setTasks works on the aggregated list and splits the result back into
  // taskData by areaId. Local state only — each caller is responsible for
  // persisting, so there is exactly one network write per user action.
  const setTasks = (updater) => {
    setTaskData((prev) => {
      const current = [];
      for (const a of AREAS) {
        for (const t of prev[a.id] || []) {
          current.push(t.areaId ? t : { ...t, areaId: a.id });
        }
      }
      const next = typeof updater === 'function' ? updater(current) : updater;
      const split = {};
      for (const a of AREAS) split[a.id] = [];
      for (const t of next) {
        const aid = t.areaId;
        if (aid && split[aid]) split[aid].push(t);
      }
      return split;
    });
  };

  const defaultNewTaskAreaId = isAll ? AREAS[0].id : activeAreaId;
  const headerArea = isAll ? null : AREA_BY_ID[activeAreaId];
  const headerColor = isAll ? '#ffffff' : headerArea.color;
  // Client-side filter over tasks already in memory, so it costs no query.
  // Answers "what kind?" while the area selector above answers "where?".
  const [kindFilter, setKindFilter] = useState('all');
  const areaTasks = isAll
    ? aggregatedTasks
    : aggregatedTasks.filter((t) => t.areaId === activeAreaId);
  const visibleTasks =
    kindFilter === 'all'
      ? areaTasks
      : areaTasks.filter((t) => (kindFilter === 'events') === (t.isEvent === true));

  // Badge counts describe what selecting the filter would leave you with, so
  // they run over open tasks only. Counting finished events here made the
  // badge disagree with the list underneath it.
  const openAreaTasks = areaTasks.filter(isOpenTask);
  const eventCount = openAreaTasks.filter((t) => t.isEvent === true).length;
  const plainTaskCount = openAreaTasks.length - eventCount;
  const openCount = visibleTasks.filter(isOpenTask).length;
  const totalOpen = AREAS.reduce(
    (sum, a) => sum + (taskData[a.id] || []).filter(isOpenTask).length,
    0
  );

  return (
    <section className="areas-view">
      <header className="section-header areas-header">
        <div>
          <div className="section-eyebrow">By area</div>
          <h1 className="section-title-lg">Tasks</h1>
        </div>
      </header>

      <div className="area-selector">
        <div className="area-selector-track">
          <button
            type="button"
            className={`area-card ${isAll ? 'is-active' : ''}`}
            style={{ '--accent': '#cfcfcf' }}
            onClick={() => setActiveAreaId('all')}
          >
            <span className="area-card-dot" />
            <span className="area-card-name">All</span>
            <span className="area-card-meta">
              {totalOpen > 0 ? totalOpen : '·'}
            </span>
          </button>
          {AREAS.map((a) => {
            const open = (taskData[a.id] || []).filter(isOpenTask).length;
            const isActive = a.id === activeAreaId;
            return (
              <button
                key={a.id}
                type="button"
                className={`area-card ${isActive ? 'is-active' : ''}`}
                style={{ '--accent': a.color }}
                onClick={() => setActiveAreaId(a.id)}
              >
                <span className="area-card-dot" />
                <span className="area-card-name">{a.name}</span>
                <span className="area-card-meta">{open > 0 ? open : '·'}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="area-panel" key={activeAreaId}>
        <div className="area-header" style={{ '--accent': headerColor }}>
          <div>
            <div className="area-eyebrow">
              {isAll ? 'all areas' : 'area'}
            </div>
            <h2 className="area-name">
              {isAll ? 'All Areas' : headerArea.name}
            </h2>
            <div className="area-blurb">
              {isAll
                ? 'Tasks across every life area.'
                : headerArea.blurb}
            </div>
          </div>
          <div className="area-header-right">
            <div className="area-filter" role="group" aria-label="Filter by kind">
              {[
                ['all', 'All'],
                ['events', 'Events'],
                ['tasks', 'Tasks']
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`area-filter-btn ${
                    kindFilter === id ? 'is-active' : ''
                  }`}
                  aria-pressed={kindFilter === id}
                  onClick={() => setKindFilter(id)}
                >
                  {label}
                  {id === 'events' && eventCount > 0 && (
                    <span className="area-filter-count">{eventCount}</span>
                  )}
                  {id === 'tasks' && plainTaskCount > 0 && (
                    <span className="area-filter-count">{plainTaskCount}</span>
                  )}
                </button>
              ))}
            </div>
            <div className="area-count">{openCount} open</div>
          </div>
        </div>

        <TaskPanel
          isAll={isAll}
          defaultNewTaskAreaId={defaultNewTaskAreaId}
          tasks={visibleTasks}
          setTasks={setTasks}
          onTaskPersist={onTaskSave}
          onTaskDelete={onTaskDelete}
          onCreate={openCreate}
          onEdit={openEdit}
        />
      </div>

      <TaskDrawer
        open={drawerState !== null}
        mode={drawerState?.mode}
        task={
          drawerState?.mode === 'edit' && drawerState.taskId
            ? aggregatedTasks.find((t) => t.id === drawerState.taskId)
            : null
        }
        initialAreaId={defaultNewTaskAreaId}
        isAll={isAll}
        onClose={closeDrawer}
        onSave={(task) => {
          if (drawerState?.mode === 'create') {
            setTasks((prev) => [...prev, task]);
          } else {
            setTasks((prev) => prev.map((t) => (t.id === task.id ? task : t)));
          }
          onTaskSave(task);
        }}
        onDelete={(id) => {
          setTasks((prev) => prev.filter((t) => t.id !== id));
          onTaskDelete(id);
        }}
      />
    </section>
  );
}

function TaskPanel({
  isAll,
  defaultNewTaskAreaId,
  tasks,
  setTasks,
  onTaskPersist,
  onTaskDelete,
  onCreate,
  onEdit
}) {
  const newArea = AREA_BY_ID[defaultNewTaskAreaId] || AREAS[0];

  // A status change is a real edit, so it goes to the database too.
  const setStatus = (id, newStatus) => {
    const now = Date.now();
    setTasks((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const completedAt =
          newStatus === 'done' ? t.completedAt || now : null;
        return { ...t, status: newStatus, completedAt, modifiedAt: now };
      })
    );
    const current = tasks.find((t) => t.id === id);
    if (current) {
      onTaskPersist({
        ...current,
        status: newStatus,
        completedAt: newStatus === 'done' ? current.completedAt || now : null,
        modifiedAt: now
      });
    }
  };

  const deleteTask = (id) => {
    setTasks((prev) => prev.filter((t) => t.id !== id));
    onTaskDelete(id);
  };

  const active = tasks.filter(
    (t) => t.status === 'todo' || t.status === 'in_progress'
  );
  const completed = tasks.filter((t) => t.status === 'done');
  const rejected = tasks.filter((t) => t.status === 'rejected');

  // Active: in-progress first, then to-do; within each group earliest
  // deadline first (no deadline last), then most recently created.
  const statusOrder = { in_progress: 0, todo: 1 };
  const sortActive = (a, b) => {
    if (statusOrder[a.status] !== statusOrder[b.status]) {
      return statusOrder[a.status] - statusOrder[b.status];
    }
    const ad = getDeadlineTs(a.deadlineAt) ?? Infinity;
    const bd = getDeadlineTs(b.deadlineAt) ?? Infinity;
    if (ad !== bd) return ad - bd;
    return b.createdAt - a.createdAt;
  };
  const sortRecent = (a, b) => b.createdAt - a.createdAt;

  const isEmpty = tasks.length === 0;

  return (
    <div className="task-tab">
      <div className="task-table-scroll">
        <div className="task-table">
          <button
            type="button"
            className="task-add-trigger"
            onClick={onCreate}
          >
            <span className="task-add-icon" aria-hidden="true">
              +
            </span>
            <span>
              {isEmpty
                ? `Add your first task${isAll ? '' : ` for ${newArea.name}`}`
                : 'Add a task'}
            </span>
          </button>

          <div className="task-table-header">
            <span className="task-col-title">Title</span>
            <span className="task-col-status">Status</span>
            <span className="task-col-area">Area</span>
            <span className="task-col-deadline">Deadline</span>
            <span className="task-col-actions" />
          </div>

          {isEmpty && (
            <div className="empty-state">
              <div className="empty-icon">∅</div>
              <div className="empty-title">No tasks yet</div>
              <div className="empty-sub">
                Click above to add your first task.
              </div>
            </div>
          )}

          {active.length > 0 &&
            [...active].sort(sortActive).map((t) => (
              <TaskRow
                key={t.id}
                task={t}
                onEdit={() => onEdit(t.id)}
                onChangeStatus={(s) => setStatus(t.id, s)}
                onDelete={() => deleteTask(t.id)}
              />
            ))}

          {completed.length > 0 && (
            <>
              <div className="task-section-divider">
                <span>completed · {completed.length}</span>
              </div>
              {[...completed].sort(sortRecent).map((t) => (
                <TaskRow
                  key={t.id}
                  task={t}
                  onEdit={() => onEdit(t.id)}
                  onChangeStatus={(s) => setStatus(t.id, s)}
                  onDelete={() => deleteTask(t.id)}
                />
              ))}
            </>
          )}

          {rejected.length > 0 && (
            <>
              <div className="task-section-divider">
                <span>rejected · {rejected.length}</span>
              </div>
              {[...rejected].sort(sortRecent).map((t) => (
                <TaskRow
                  key={t.id}
                  task={t}
                  onEdit={() => onEdit(t.id)}
                  onChangeStatus={(s) => setStatus(t.id, s)}
                  onDelete={() => deleteTask(t.id)}
                />
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function TaskRow({ task, onEdit, onChangeStatus, onDelete }) {
  const status = TASK_STATUS_BY_ID[task.status] || TASK_STATUS_BY_ID.todo;
  const area = AREA_BY_ID[task.areaId] || AREAS[0];
  const deadline = fmtDeadline(task.deadlineAt);
  const deadlineDisplay = deadline ? deadline.dateLabel : '—';
  const deadlineTime = deadline?.timeLabel || '';
  // Description and the created/modified/completed timestamps are reference
  // data: you look them up when you open a task, not while scanning the list,
  // so they live in the drawer rather than the table.
  const overdue =
    deadline?.overdue &&
    task.status !== 'done' &&
    task.status !== 'rejected';

  return (
    <div
      className={`task-row-data status-${task.status}`}
      style={{ '--status-color': status.color }}
      onClick={onEdit}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onEdit();
        }
      }}
    >
      <div
        className={`task-cell-title-display task-col-title ${
          task.title ? '' : 'is-empty'
        }`}
        title={task.title || 'Untitled task'}
      >
        {task.isEvent && (
          <span
            className="task-event-marker"
            title="Event"
            aria-label="Event"
          >
            ◷
          </span>
        )}
        <span className="task-cell-title-text">
          {task.title || 'Untitled task'}
        </span>
      </div>
      <div
        className="task-col-status"
        onClick={(e) => e.stopPropagation()}
      >
        <select
          className="task-status-select"
          value={task.status}
          onChange={(e) => onChangeStatus(e.target.value)}
          aria-label="Task status"
          style={{ '--status-color': status.color }}
        >
          {TASK_STATUS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </div>
      <div className="task-col-area">
        <span
          className="task-area-pill"
          style={{ '--accent': area.color }}
          title={`Area: ${area.name}`}
        >
          <span className="task-area-dot" />
          {area.name}
        </span>
      </div>
      <div
        className={`task-cell-deadline task-col-deadline ${
          overdue ? 'is-overdue' : ''
        }`}
        title={deadline?.tooltip || ''}
      >
        {deadline ? (
          <>
            <span className="task-cell-deadline-date">
              {deadlineDisplay}
            </span>
            {deadlineTime && (
              <span className="task-cell-deadline-time">
                {deadlineTime}
              </span>
            )}
          </>
        ) : (
          <span className="task-cell-deadline-empty">—</span>
        )}
      </div>
      <button
        type="button"
        className="row-delete task-col-actions"
        aria-label="Delete task"
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
        }}
      >
        ×
      </button>
    </div>
  );
}

function fmtTs(ts) {
  if (ts == null) return { label: '—', tooltip: '' };
  const d = new Date(ts);
  const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const label = d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
  const time = d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit'
  });
  return { label, tooltip: `${key} · ${time}` };
}

function fmtDateKey(key) {
  if (!key) return '—';
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
}

function pad(n) {
  return String(n).padStart(2, '0');
}

// Normalize a task's deadlineAt (timestamp number, legacy 'YYYY-MM-DD'
// string, or null) to an epoch-ms timestamp. Legacy end-of-day strings
// map to 23:59 local time on that date.
function getDeadlineTs(deadlineAt) {
  if (deadlineAt == null) return null;
  if (typeof deadlineAt === 'number') return deadlineAt;
  const [y, m, d] = deadlineAt.split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 0, 0).getTime();
}

// Render a deadline as a { date, time, overdue, tooltip } record.
function fmtDeadline(deadlineAt) {
  const ts = getDeadlineTs(deadlineAt);
  if (ts == null) return null;
  const d = new Date(ts);
  const dateLabel = d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
  const isEndOfDay = d.getHours() === 23 && d.getMinutes() === 59;
  const timeLabel = isEndOfDay
    ? null
    : d.toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      });
  const overdue = ts < Date.now();
  const tooltip = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return { dateLabel, timeLabel, overdue, tooltip, ts };
}

// Add n days to a 'YYYY-MM-DD' date key, returning a new key.
function addDays(dateKey, n) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + n);
  return todayKey(dt);
}

// Return the 'YYYY-MM-DD' date key for a task's deadlineAt.
function deadlineDateKey(deadlineAt) {
  const ts = getDeadlineTs(deadlineAt);
  if (ts == null) return null;
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ----------------------------------------------------------------------------
// Task drawer — slide-in panel for creating and editing tasks
// ----------------------------------------------------------------------------

function TaskDrawer({
  open,
  mode,
  task,
  initialAreaId,
  isAll,
  onClose,
  onSave,
  onDelete
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState('todo');
  const [isEvent, setIsEvent] = useState(false);
  const [areaId, setAreaId] = useState(initialAreaId);
  const [deadlineDate, setDeadlineDate] = useState('');
  const [deadlineTime, setDeadlineTime] = useState('23:59');

  const titleRef = useRef(null);

  // Reset form whenever the drawer opens or the underlying task swaps.
  useEffect(() => {
    if (!open) return;
    if (mode === 'edit' && task) {
      setTitle(task.title || '');
      setDescription(task.description || '');
      setStatus(task.status || 'todo');
      setIsEvent(task.isEvent === true);
      setAreaId(task.areaId || initialAreaId);
      const ts = getDeadlineTs(task.deadlineAt);
      if (ts != null) {
        const d = new Date(ts);
        setDeadlineDate(
          `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
        );
        const isEndOfDay = d.getHours() === 23 && d.getMinutes() === 59;
        setDeadlineTime(
          isEndOfDay
            ? '23:59'
            : `${pad(d.getHours())}:${pad(d.getMinutes())}`
        );
      } else {
        setDeadlineDate('');
        setDeadlineTime('23:59');
      }
    } else {
      setTitle('');
      setDescription('');
      setStatus('todo');
      setIsEvent(false);
      setAreaId(initialAreaId);
      setDeadlineDate('');
      setDeadlineTime('23:59');
    }
  }, [open, mode, task, initialAreaId]);

  // Autofocus the title input when the drawer opens.
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => titleRef.current?.focus(), 60);
    return () => clearTimeout(t);
  }, [open]);

  // Escape closes the drawer.
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const setQuickDeadline = (offsetDays) => {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    setDeadlineDate(
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    );
    setDeadlineTime('23:59');
  };

  const clearDeadline = () => {
    setDeadlineDate('');
    setDeadlineTime('23:59');
  };

  const buildDeadlineTs = () => {
    if (!deadlineDate) return null;
    const [y, m, d] = deadlineDate.split('-').map(Number);
    const [h, min] = (deadlineTime || '23:59').split(':').map(Number);
    return new Date(y, m - 1, d, h, min, 0, 0).getTime();
  };

  const handleSave = () => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const now = Date.now();
    const deadlineTs = buildDeadlineTs();
    if (mode === 'create') {
      onSave({
        id: uid('t'),
        title: trimmed,
        description: description.trim(),
        status,
        isEvent,
        areaId,
        createdAt: now,
        modifiedAt: now,
        completedAt: status === 'done' ? now : null,
        deadlineAt: deadlineTs
      });
    } else if (task) {
      onSave({
        ...task,
        title: trimmed,
        description: description.trim(),
        status,
        isEvent,
        areaId,
        modifiedAt: now,
        completedAt:
          status === 'done' ? task.completedAt || now : null,
        deadlineAt: deadlineTs
      });
    }
    onClose();
  };

  const handleDelete = () => {
    if (mode === 'edit' && task) {
      onDelete(task.id);
      onClose();
    }
  };

  if (!open) return null;

  const area = AREA_BY_ID[areaId] || AREAS[0];
  const headerEyebrow = mode === 'create' ? 'New task' : 'Edit task';
  const headerTitle =
    mode === 'create'
      ? 'Untitled task'
      : (task?.title || 'Untitled task');

  return (
    <>
      <div
        className="task-drawer-backdrop"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        className="task-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={headerEyebrow}
      >
        <header className="task-drawer-header">
          <div>
            <div className="task-drawer-eyebrow">{headerEyebrow}</div>
            <h2 className="task-drawer-title">{headerTitle}</h2>
          </div>
          <button
            type="button"
            className="task-drawer-close"
            onClick={onClose}
            aria-label="Close drawer"
          >
            ×
          </button>
        </header>

        <div className="task-drawer-body">
          <label className="task-drawer-field">
            <span className="task-drawer-label">Title</span>
            <input
              ref={titleRef}
              className="task-drawer-input task-drawer-title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="What needs doing?"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSave();
                }
              }}
            />
          </label>

          <div className="task-drawer-field">
            <span className="task-drawer-label">Status</span>
            <div className="task-drawer-status">
              {TASK_STATUS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`task-drawer-status-btn ${
                    status === s.id ? 'is-active' : ''
                  }`}
                  style={{ '--status-color': s.color }}
                  onClick={() => setStatus(s.id)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {/* A visual marker only: events use the same status set as
              everything else, so there is nothing else to configure. */}
          <div className="task-drawer-field">
            <div className="daily-field-head">
              <span className="task-drawer-label">Kind</span>
              <span className="daily-field-meta">
                {isEvent ? 'Fixed time' : 'Whenever you get to it'}
              </span>
            </div>
            <div className="task-drawer-event-toggle" role="group" aria-label="Task kind">
              <button
                type="button"
                className={`task-drawer-event-btn ${!isEvent ? 'is-active' : ''}`}
                aria-pressed={!isEvent}
                onClick={() => setIsEvent(false)}
              >
                Task
              </button>
              <button
                type="button"
                className={`task-drawer-event-btn ${isEvent ? 'is-active' : ''}`}
                aria-pressed={isEvent}
                onClick={() => setIsEvent(true)}
              >
                <span className="task-event-glyph" aria-hidden="true">
                  ◷
                </span>
                Event
              </button>
            </div>
          </div>

          {/* Area is implied by the view when creating inside one area, but
              it must always be changeable when editing, otherwise a
              misfiled task can never be re-filed. */}
          {(isAll || mode === 'edit') && (
            <div className="task-drawer-field">
              <span className="task-drawer-label">Area</span>
              <div
                className="task-drawer-area-row"
                style={{ '--accent': area.color }}
              >
                <span className="task-area-dot" />
                <select
                  className="task-drawer-select"
                  value={areaId}
                  onChange={(e) => setAreaId(e.target.value)}
                  aria-label="Task area"
                >
                  {AREAS.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div className="task-drawer-field">
            <span className="task-drawer-label">Deadline</span>
            <div className="task-drawer-deadline">
              <div className="task-drawer-deadline-row">
                <input
                  type="date"
                  className="task-drawer-date"
                  value={deadlineDate}
                  onChange={(e) => setDeadlineDate(e.target.value)}
                />
                <input
                  type="time"
                  className="task-drawer-time"
                  value={deadlineTime}
                  step={900}
                  disabled={!deadlineDate}
                  onChange={(e) =>
                    setDeadlineTime(e.target.value || '23:59')
                  }
                />
              </div>
              <div className="task-drawer-quick">
                <button type="button" onClick={() => setQuickDeadline(0)}>
                  Today
                </button>
                <button type="button" onClick={() => setQuickDeadline(1)}>
                  Tomorrow
                </button>
                <button type="button" onClick={() => setQuickDeadline(7)}>
                  +1 week
                </button>
                <button type="button" onClick={clearDeadline}>
                  Clear
                </button>
              </div>
            </div>
          </div>

          <label className="task-drawer-field">
            <span className="task-drawer-label">Description</span>
            <textarea
              className="task-drawer-textarea"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Add details…"
              rows={4}
            />
          </label>

          {mode === 'edit' && task && (
            <div className="task-drawer-meta">
              <span>
                <span className="task-drawer-meta-key">Created</span>
                {fmtTs(task.createdAt).label}
              </span>
              <span>
                <span className="task-drawer-meta-key">Modified</span>
                {fmtTs(task.modifiedAt).label}
              </span>
              {task.completedAt && (
                <span>
                  <span className="task-drawer-meta-key">Completed</span>
                  {fmtTs(task.completedAt).label}
                </span>
              )}
            </div>
          )}
        </div>

        <footer className="task-drawer-footer">
          {mode === 'edit' && (
            <button
              type="button"
              className="task-drawer-delete"
              onClick={handleDelete}
            >
              Delete
            </button>
          )}
          <div className="task-drawer-footer-right">
            <button
              type="button"
              className="task-drawer-cancel"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="task-drawer-save"
              onClick={handleSave}
              disabled={!title.trim()}
            >
              {mode === 'create' ? 'Create task' : 'Save changes'}
            </button>
          </div>
        </footer>
      </aside>
    </>
  );
}

// ----------------------------------------------------------------------------
// Journal view
// ----------------------------------------------------------------------------

function JournalView({
  journalData,
  drafts,
  onDraftChange,
  onDraftSaved,
  onSaveEntry,
  viewingDate,
  setViewingDate,
  today
}) {
  const [savedAt, setSavedAt] = useState(null);
  const currentYear = Number(today.slice(0, 4));
  const [graphYear, setGraphYear] = useState(currentYear);

  // Year grid behind the presence graph.
  const graphGrid = useMemo(() => buildYearGrid(graphYear), [graphYear]);

  // The saved entry is what the database holds. The draft is what has been
  // typed since. It lives in the app, so switching views does not throw it
  // away -- and it wins over the saved entry until it is saved or discarded.
  const saved = journalData[viewingDate] || null;
  const draft = drafts[viewingDate] || null;
  const tags = draft ? draft.tags : saved?.tags || [];
  const text = draft ? draft.text : saved?.text || '';
  const dirty = !!(draft && draft.dirty);

  const setTags = (next) => onDraftChange(viewingDate, { tags: next });
  const setText = (next) => onDraftChange(viewingDate, { text: next });

  // The saved timestamp follows the entry, not the editor.
  useEffect(() => {
    setSavedAt(saved?.savedAt || null);
  }, [viewingDate, saved]);

  const toggleTag = (areaId) => {
    const current = tags;
    onDraftChange(viewingDate, {
      tags: current.includes(areaId)
        ? current.filter((t) => t !== areaId)
        : [...current, areaId]
    });
  };

  const onSave = () => {
    const entry = {
      // The mood selector is gone, but older entries still carry a mood and
      // the daily card and heatmap tooltip still show it — so carry the
      // stored value forward instead of erasing it on the next save.
      mood: saved?.mood ?? null,
      tags,
      text: text.trim(),
      savedAt: Date.now()
    };
    onSaveEntry(viewingDate, entry);
    // The saved entry is the truth again, so the draft has done its job.
    onDraftSaved(viewingDate);
    const stamp = entry.savedAt;
    setSavedAt(stamp);
    setTimeout(() => setSavedAt((v) => (v === stamp ? null : v)), 2400);
  };

  return (
    <section className="journal-view">
      <div className="journal-graph">
        <header className="year-header journal-graph-header">
          <div>
            <div className="year-eyebrow">Entries by day</div>
            <h2 className="section-title daily-graph-title">{graphYear}</h2>
          </div>
          <div className="year-nav">
            <button
              type="button"
              className="year-nav-btn"
              onClick={() => setGraphYear((y) => y - 1)}
              aria-label="Previous year"
            >
              ←
            </button>
            {graphYear !== currentYear && (
              <button
                type="button"
                className="year-today-btn"
                onClick={() => setGraphYear(currentYear)}
              >
                Today
              </button>
            )}
            <button
              type="button"
              className="year-nav-btn"
              onClick={() => setGraphYear((y) => Math.min(currentYear, y + 1))}
              disabled={graphYear >= currentYear}
              aria-label="Next year"
            >
              →
            </button>
          </div>
        </header>
        <YearHeatmap
          grid={graphGrid}
          today={today}
          year={graphYear}
          // Binary on purpose: every written day looks the same, so the grid
          // shows presence without ranking one day above another.
          levelFor={(k) => journalLevel(journalData, k)}
          tipFor={(k) => journalTipLines(journalData, k)}
          onSelect={(k) => {
            setViewingDate(k);
            setGraphYear(Number(k.slice(0, 4)));
          }}
          legendHint="· click any day to open it"
          tipClassName="heatmap-tip-wrap-text"
        />
      </div>

      <div className="journal-editor">
        <header className="section-header journal-header">
          <div>
            <div className="section-eyebrow">Reflect</div>
            <h1 className="section-title-lg">Journal</h1>
          </div>
          <span className="section-meta">{formatDate(viewingDate)}</span>
        </header>

        <div className="journal-controls">
          <div className="journal-date">
            <span className="control-label">date</span>
            <input
              type="date"
              className="date-input"
              value={viewingDate}
              max={today}
              onChange={(e) => {
                const next = e.target.value;
                if (!next) return;
                setViewingDate(next > today ? today : next);
              }}
            />
          </div>
        </div>

        <div className="journal-tags">
          <span className="control-label">tags</span>
          <div className="tag-row">
            {AREAS.map((a) => (
              <button
                key={a.id}
                type="button"
                className={`tag-pill ${tags.includes(a.id) ? 'is-active' : ''}`}
                style={
                  tags.includes(a.id)
                    ? { borderColor: a.color, color: a.color }
                    : undefined
                }
                onClick={() => toggleTag(a.id)}
              >
                {a.name}
              </button>
            ))}
          </div>
        </div>

        <textarea
          className="journal-textarea"
          placeholder="What's on your mind?"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />

        <div className="journal-actions">
          {dirty && <span className="journal-unsaved">unsaved</span>}
          <button type="button" className="save-btn" onClick={onSave}>
            Save entry
          </button>
          {savedAt && (
            <span className="save-confirm">
              ✓ saved · {formatTime(savedAt)}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

function formatTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit'
  });
}

// ----------------------------------------------------------------------------
// Daily view — vibe (Map of Consciousness), stress, energy
// ----------------------------------------------------------------------------

const STRESS_LABELS = [
  null,
  'Very low',
  'Very low',
  'Low',
  'Low',
  'Medium',
  'Medium',
  'High',
  'High',
  'Very high',
  'Very high'
];

const ENERGY_LABELS = [
  null,
  'Depleted',
  'Depleted',
  'Low',
  'Low',
  'Steady',
  'Steady',
  'Strong',
  'Strong',
  'Peak',
  'Peak'
];

function metricLabel(value, labels) {
  if (value == null) return '—';
  return labels[Math.max(1, Math.min(10, value))] || '—';
}

// ----------------------------------------------------------------------------
// Analytics — trends across habits, wellbeing and tasks over one shared period
//
// Everything here is computed from state already held in memory, so there is
// no query and no schema change. That also means the page can only see as far
// back as the loaded data does, and the panels say so when the window is thin.
// ----------------------------------------------------------------------------

// One period selector drives every panel. Without a shared window the panels
// disagree with each other and the page reads as unrelated numbers stacked up.
const PERIODS = [
  { id: '30d', label: '30d', days: 30 },
  { id: '90d', label: '90d', days: 90 },
  { id: 'ytd', label: 'YTD' },
  { id: 'all', label: 'All' }
];

function medianOf(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// The named stage a median rank sits on.
//
// VIBE_BY_RANK is an array, so it only answers integer indices. With an even
// number of days medianOf averages the two middle ranks and hands back a .5
// (4.5 is the midpoint of Courage and Neutrality), which indexes off the end
// of the array and reads back as undefined. Flooring picks the lower of the
// two middle stages, so a group's label never claims a level above the one
// half of its days actually reached.
//
// The fractional median is still what the dose bar uses for its height, where
// the half-step is real position rather than a label.
function levelForRank(median) {
  if (median == null) return null;
  return VIBE_BY_RANK[Math.floor(median)] || null;
}

function vibeRankFor(key, dailyData) {
  const v = dailyData[key]?.vibe;
  return v == null ? null : (VIBE_RANK[v] ?? null);
}

function vibeFor(key, dailyData) {
  const v = dailyData[key]?.vibe;
  return v == null ? null : (HAWKINS_BY_VALUE[v] || null);
}

// Earliest day with anything logged. "All" needs a real start, not an
// arbitrary one, or the charts open on weeks of empty space.
function earliestLoggedKey({ habitData, dailyData, journalData, weightData, tasks }) {
  let min = null;
  const consider = (key) => {
    if (!key) return;
    if (min == null || key < min) min = key;
  };
  for (const src of [habitData, dailyData, journalData, weightData]) {
    for (const k of Object.keys(src || {})) consider(k);
  }
  // Tasks carry timestamps rather than day keys, so convert before comparing.
  for (const t of tasks) {
    if (t.createdAt != null) consider(todayKey(new Date(t.createdAt)));
  }
  return min;
}

function resolvePeriodStart(periodId, today, earliest) {
  const preset = PERIODS.find((p) => p.id === periodId);
  if (preset?.days) return addDays(today, -(preset.days - 1));
  if (periodId === 'ytd') return `${today.slice(0, 4)}-01-01`;
  return earliest || today;
}

// Longest run of `done` days anywhere inside `keys`, not just up to today.
function streakWithin(habitData, habitId, keys) {
  let best = 0;
  let cur = 0;
  for (const k of keys) {
    if (habitData[k]?.[habitId]) {
      cur += 1;
      if (cur > best) best = cur;
    } else {
      cur = 0;
    }
  }
  return best;
}

// Group day keys by 'YYYY-MM', preserving order. Month buckets drive the
// habits bar chart.
function groupByMonth(keys) {
  const out = new Map();
  for (const k of keys) {
    const m = k.slice(0, 7);
    if (!out.has(m)) out.set(m, []);
    out.get(m).push(k);
  }
  return out;
}

// Group day keys by ISO week (Monday start), for the tasks chart.
function weekStartKey(key) {
  const d = dateFromKey(key);
  const offset = (d.getDay() + 6) % 7;
  return addDays(key, -offset);
}

function groupByWeek(keys) {
  const out = new Map();
  for (const k of keys) {
    const w = weekStartKey(k);
    if (!out.has(w)) out.set(w, []);
    out.get(w).push(k);
  }
  return out;
}

// Short date for a column heading: "3 Nov". Year is left out on purpose —
// every column is inside one window, and the tooltip carries the full date.
function shortDate(key) {
  const [, m, d] = key.split('-').map(Number);
  return new Date(2000, m - 1, d).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric'
  });
}

// The columns of the habit matrix.
//
// A 30-day window spans one or two months, which is a number rather than a
// trend, so short windows bucket by week. A year in weekly columns is
// unreadable, so longer windows bucket by month instead.
function habitBucketsFor(keys, dayCount) {
  if (dayCount <= 60) {
    return [...groupByWeek(keys).entries()].map(([id, weekKeys]) => ({
      id,
      label: shortDate(id),
      keys: weekKeys
    }));
  }
  return [...groupByMonth(keys).entries()].map(([id, monthKeys]) => ({
    id,
    label: monthLabel(Number(id.slice(0, 4)), Number(id.slice(5, 7)) - 1),
    keys: monthKeys
  }));
}

// Correlation between two paired series, or null when there is not enough
// data or one of the series does not move at all.
function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    const a = xs[i] - mx;
    const b = ys[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  const den = Math.sqrt(dx * dy);
  return den === 0 ? null : num / den;
}

// Percentage change between two numbers. Null when there is no baseline, so
// the UI can say "nothing to compare against" rather than inventing a number.
function deltaPct(now, before) {
  if (now == null || before == null) return null;
  if (before === 0) return now === 0 ? 0 : null;
  return Math.round(((now - before) / before) * 100);
}

// Everything the headline strip reports, measured over one window. The same
// function runs over the current window and the one before it, so the two are
// always measured the same way.
function windowSummary({ windowKeys, habitData, habitTotal, dailyData, journalData, tasks }) {
  if (!windowKeys.length) {
    return {
      days: 0,
      habitCompletions: 0,
      perfectDays: 0,
      activeDays: 0,
      checkIns: 0,
      daysWritten: 0,
      tasksDone: 0,
      onTimeRate: null
    };
  }

  let habitCompletions = 0;
  let perfectDays = 0;
  let activeDays = 0;
  let checkIns = 0;
  let daysWritten = 0;
  for (const k of windowKeys) {
    const n = countCompleted(habitData[k]);
    habitCompletions += n;
    if (n > 0) activeDays += 1;
    if (habitTotal > 0 && n >= habitTotal) perfectDays += 1;
    const e = dailyData[k];
    if (e && (e.vibe != null || e.stress != null || e.energy != null)) checkIns += 1;
    if (hasJournalEntry(journalData, k)) daysWritten += 1;
  }

  const from = windowKeys[0];
  const to = windowKeys[windowKeys.length - 1];
  let tasksDone = 0;
  let withDeadline = 0;
  let onTime = 0;
  for (const t of tasks) {
    if (t.status !== 'done' || t.completedAt == null) continue;
    const k = todayKey(new Date(t.completedAt));
    if (k < from || k > to) continue;
    tasksDone += 1;
    if (t.deadlineAt != null) {
      withDeadline += 1;
      if (t.completedAt <= t.deadlineAt) onTime += 1;
    }
  }

  return {
    days: windowKeys.length,
    habitCompletions,
    perfectDays,
    activeDays,
    checkIns,
    daysWritten,
    tasksDone,
    onTimeRate: withDeadline ? Math.round((onTime / withDeadline) * 100) : null
  };
}

// One day in a single line: "Mon, 3 Nov 2026 · Courage · 9/10 habits ·
// stress 2 · energy 9".
function describeDay(d, habitTotal) {
  const bits = [];
  if (d.level) bits.push(d.level.name);
  if (habitTotal) bits.push(`${d.habits}/${habitTotal} habits`);
  if (d.stress != null) bits.push(`stress ${d.stress}`);
  if (d.energy != null) bits.push(`energy ${d.energy}`);
  return `${formatDate(d.key)} · ${bits.join(' · ')}`;
}

// The sections of the analytics view, in the order they appear. The jump bar
// exists because the page is long and scrolling is not a way of finding things.
const ANALYTICS_SECTIONS = [
  { id: 'analytics-habits', label: 'Habits' },
  { id: 'analytics-consistency', label: 'Consistency' },
  { id: 'analytics-wellbeing', label: 'Wellbeing' },
  { id: 'analytics-tasks', label: 'Tasks' },
  { id: 'analytics-weight', label: 'Weight' }
];

function AnalyticsView({
  habitData,
  habits,
  dailyData,
  taskData,
  journalData,
  weightData,
  weightUnit,
  today
}) {
  const [period, setPeriod] = useState('30d');

  // Every task across every area, tagged with its area where the row lacks one.
  const allTasks = useMemo(() => {
    const out = [];
    for (const a of AREAS) {
      for (const t of taskData[a.id] || []) {
        out.push(t.areaId ? t : { ...t, areaId: a.id });
      }
    }
    return out;
  }, [taskData]);

  const earliest = useMemo(
    () => earliestLoggedKey({ habitData, dailyData, journalData, weightData, tasks: allTasks }),
    [habitData, dailyData, journalData, weightData, allTasks]
  );

  const startKey = resolvePeriodStart(period, today, earliest);

  // Inclusive list of every day in the window. Every panel iterates this, so
  // they are all guaranteed to describe the same span.
  const keys = useMemo(() => {
    if (startKey > today) return [];
    const out = [];
    let k = startKey;
    while (k <= today) {
      out.push(k);
      k = addDays(k, 1);
    }
    return out;
  }, [startKey, today]);

  const dayCount = keys.length;

  // The window immediately before this one, the same length. Every headline
  // number is compared against it, because a raw total cannot say whether
  // things are getting better. "All" has no previous window, so it gets none.
  const prevKeys = useMemo(() => {
    if (period === 'all' || !keys.length) return [];
    const out = [];
    let k = addDays(startKey, -1);
    while (out.length < keys.length) {
      out.push(k);
      k = addDays(k, -1);
      if (out.length > 2000) break;
    }
    return out.reverse();
  }, [period, keys.length, startKey]);

  const summary = useMemo(
    () =>
      windowSummary({
        windowKeys: keys,
        habitData,
        habitTotal: habits.length,
        dailyData,
        journalData,
        tasks: allTasks
      }),
    [keys, habitData, habits.length, dailyData, journalData, allTasks]
  );

  const prevSummary = useMemo(
    () =>
      prevKeys.length
        ? windowSummary({
            windowKeys: prevKeys,
            habitData,
            habitTotal: habits.length,
            dailyData,
            journalData,
            tasks: allTasks
          })
        : null,
    [prevKeys, habitData, habits.length, dailyData, journalData, allTasks]
  );

  // ---- Habits -------------------------------------------------------------

  const habitTotal = habits.length;

  // The columns of the matrix: weeks for a short window, months for a long
  // one, so every period shows a trend rather than a single number.
  const habitBuckets = useMemo(() => habitBucketsFor(keys, dayCount), [keys, dayCount]);

  const habitRows = useMemo(() => {
    const half = Math.max(1, Math.floor(dayCount / 2));
    const firstHalf = keys.slice(0, half);
    const secondHalf = keys.slice(half);
    const rate = (subset, id) => {
      const done = subset.filter((k) => habitData[k]?.[id]).length;
      return subset.length ? done / subset.length : 0;
    };
    return habits
      .map((h) => {
        const done = keys.filter((k) => habitData[k]?.[h.id]).length;
        const before = rate(firstHalf, h.id);
        const after = rate(secondHalf, h.id);
        return {
          habit: h,
          done,
          pct: dayCount ? Math.round((done / dayCount) * 100) : 0,
          current: computeStreak(habitData, h.id, today),
          best: streakWithin(habitData, h.id, keys),
          // Rounded so a 1-day difference in a short window does not read as
          // a dramatic swing.
          trend: Math.round((after - before) * 100),
          // One cell per bucket: the share of that bucket's days the habit
          // was kept.
          cells: habitBuckets.map((b) => {
            const d = b.keys.filter((k) => habitData[k]?.[h.id]).length;
            return {
              id: b.id,
              label: b.label,
              done: d,
              days: b.keys.length,
              pct: b.keys.length ? Math.round((d / b.keys.length) * 100) : 0
            };
          })
        };
      })
      .sort((a, b) => b.pct - a.pct);
  }, [habits, keys, habitData, dayCount, today, habitBuckets]);

  // One line above the matrix: how many habits are carrying their weight, and
  // which one is dragging the set down.
  const habitHeadline = useMemo(() => {
    if (!habitRows.length) return null;
    const strong = habitRows.filter((r) => r.pct >= 60).length;
    return { strong, total: habitRows.length, weakest: habitRows[habitRows.length - 1] };
  }, [habitRows]);

  // ---- Wellbeing ----------------------------------------------------------

  // Counted per level, never averaged. Bands give a three-way read that stays
  // stable no matter which levels happen to be common.
  const vibeLevels = useMemo(() => {
    const counts = new Map();
    for (const k of keys) {
      const v = dailyData[k]?.vibe;
      if (v == null) continue;
      counts.set(v, (counts.get(v) || 0) + 1);
    }
    const rows = [...counts.entries()]
      .map(([value, count]) => ({ value, count, level: HAWKINS_BY_VALUE[value] }))
      .filter((r) => r.level)
      .sort((a, b) => a.value - b.value);
    const total = rows.reduce((s, r) => s + r.count, 0);
    return { rows, total };
  }, [keys, dailyData]);

  const vibeBands = useMemo(() => {
    const out = HAWKINS_BANDS.map((b) => ({ ...b, count: 0 }));
    const index = Object.fromEntries(out.map((b, i) => [b.id, i]));
    for (const k of keys) {
      const v = dailyData[k]?.vibe;
      const level = v == null ? null : HAWKINS_BY_VALUE[v];
      if (!level) continue;
      out[index[level.band]].count += 1;
    }
    return out;
  }, [keys, dailyData]);

  // Seven-day trailing mean, so one bad day does not look like a trend.
  // Unlogged days are skipped rather than counted as zero.
  const wellbeingMean = useMemo(() => {
    const WINDOW = 7;
    const out = [];
    for (let i = 0; i < keys.length; i++) {
      const from = Math.max(0, i - WINDOW + 1);
      let sSum = 0;
      let sN = 0;
      let eSum = 0;
      let eN = 0;
      for (let j = from; j <= i; j++) {
        const e = dailyData[keys[j]];
        if (!e) continue;
        if (e.stress != null) {
          sSum += e.stress;
          sN += 1;
        }
        if (e.energy != null) {
          eSum += e.energy;
          eN += 1;
        }
      }
      out.push({
        key: keys[i],
        stress: sN >= 2 ? sSum / sN : null,
        energy: eN >= 2 ? eSum / eN : null
      });
    }
    return out;
  }, [keys, dailyData]);

  // Raw values and the smoothed line on one chart.
  const wellbeingChart = useMemo(
    () =>
      keys.map((k, i) => ({
        key: k,
        stress: dailyData[k]?.stress ?? null,
        energy: dailyData[k]?.energy ?? null,
        stressAvg: wellbeingMean[i]?.stress ?? null,
        energyAvg: wellbeingMean[i]?.energy ?? null
      })),
    [keys, dailyData, wellbeingMean]
  );

  // The same two numbers against each other, with the correlation that says
  // whether they really move together.
  const stressEnergy = useMemo(() => {
    const pts = [];
    for (const k of keys) {
      const e = dailyData[k];
      if (!e || e.stress == null || e.energy == null) continue;
      pts.push({ key: k, stress: e.stress, energy: e.energy });
    }
    return {
      pts,
      paired: pts.length,
      r: pearson(
        pts.map((p) => p.stress),
        pts.map((p) => p.energy)
      )
    };
  }, [keys, dailyData]);

  // Which day of the week is hardest. Seven averages answer "when am I
  // worst" far better than a line chart does.
  const weekdayAverages = useMemo(() => {
    const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const buckets = names.map(() => ({ stress: [], energy: [] }));
    for (const k of keys) {
      const e = dailyData[k];
      if (!e) continue;
      const dow = (dateFromKey(k).getDay() + 6) % 7;
      if (e.stress != null) buckets[dow].stress.push(e.stress);
      if (e.energy != null) buckets[dow].energy.push(e.energy);
    }
    return buckets.map((b, i) => ({
      day: names[i],
      n: b.stress.length + b.energy.length,
      stress: b.stress.length ? b.stress.reduce((a, c) => a + c, 0) / b.stress.length : null,
      energy: b.energy.length ? b.energy.reduce((a, c) => a + c, 0) / b.energy.length : null
    }));
  }, [keys, dailyData]);

  // Median level per week: the trend the level histogram cannot show.
  const levelTrend = useMemo(() => {
    return [...groupByWeek(keys).entries()].map(([week, weekKeys]) => {
      const ranks = weekKeys.map((k) => vibeRankFor(k, dailyData)).filter((r) => r != null);
      const median = medianOf(ranks);
      return {
        week,
        label: shortDate(week),
        days: weekKeys.length,
        logged: ranks.length,
        median,
        level: levelForRank(median)
      };
    });
  }, [keys, dailyData]);

  const wellbeingAverages = useMemo(() => {
    let stressSum = 0;
    let stressN = 0;
    let energySum = 0;
    let energyN = 0;
    for (const k of keys) {
      const e = dailyData[k];
      if (!e) continue;
      if (e.stress != null) {
        stressSum += e.stress;
        stressN += 1;
      }
      if (e.energy != null) {
        energySum += e.energy;
        energyN += 1;
      }
    }
    return {
      stress: stressN ? stressSum / stressN : null,
      energy: energyN ? energySum / energyN : null
    };
  }, [keys, dailyData]);

  // ---- Tasks --------------------------------------------------------------

  const taskStats = useMemo(() => {
    const weeks = groupByWeek(keys);
    const createdByWeek = new Map();
    const doneByWeek = new Map();

    for (const t of allTasks) {
      if (t.createdAt != null) {
        const w = weekStartKey(todayKey(new Date(t.createdAt)));
        if (w >= weekStartKey(keys[0] || today) && w <= weekStartKey(today)) {
          createdByWeek.set(w, (createdByWeek.get(w) || 0) + 1);
        }
      }
      if (t.status === 'done' && t.completedAt != null) {
        const w = weekStartKey(todayKey(new Date(t.completedAt)));
        if (w >= weekStartKey(keys[0] || today) && w <= weekStartKey(today)) {
          doneByWeek.set(w, (doneByWeek.get(w) || 0) + 1);
        }
      }
    }

    // Created and completed per week, plus what was still open at the end of
    // each week. The backlog line is the honest question behind "am I keeping
    // up": more created than completed means the list is growing.
    const chart = [...weeks.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([w, weekKeys]) => {
        const end = weekKeys[weekKeys.length - 1];
        const endMs = dateFromKey(end).getTime() + 86399999;
        let openAt = 0;
        for (const t of allTasks) {
          if (t.createdAt == null || t.createdAt > endMs) continue;
          if (t.status === 'rejected') continue;
          if (t.status === 'done' && t.completedAt != null && t.completedAt <= endMs) continue;
          openAt += 1;
        }
        return {
          week: w,
          label: shortDate(w),
          created: createdByWeek.get(w) || 0,
          completed: doneByWeek.get(w) || 0,
          open: openAt
        };
      });

    let open = 0;
    let overdue = 0;
    let doneInWindow = 0;
    let withDeadline = 0;
    let onTime = 0;
    const cycleDays = [];
    const leadDays = [];
    const overdueList = [];
    for (const t of allTasks) {
      if (t.status === 'done') {
        const k = t.completedAt != null ? todayKey(new Date(t.completedAt)) : null;
        if (k && k >= startKey && k <= today) {
          doneInWindow += 1;
          if (t.deadlineAt != null) {
            withDeadline += 1;
            if (t.completedAt <= t.deadlineAt) onTime += 1;
          }
          if (t.createdAt != null) {
            const d = Math.round((t.completedAt - t.createdAt) / 86400000);
            if (d >= 0) cycleDays.push(d);
          }
        }
        continue;
      }
      if (t.status === 'rejected') continue;
      open += 1;
      if (t.deadlineAt != null) {
        const dk = todayKey(new Date(t.deadlineAt));
        if (dk < today) {
          overdue += 1;
          overdueList.push({
            id: t.id,
            title: t.title,
            area: AREA_BY_ID[t.areaId]?.name,
            daysLate: daysBetween(dk, today)
          });
        }
        if (t.createdAt != null) {
          const d = Math.round((t.deadlineAt - t.createdAt) / 86400000);
          if (d >= 0) leadDays.push(d);
        }
      }
    }

    // Which life area is actually getting the work, and what is on the books.
    const byArea = AREAS.map((a) => {
      const inArea = allTasks.filter((t) => t.areaId === a.id);
      const done = inArea.filter((t) => t.status === 'done').length;
      const stillOpen = inArea.filter((t) => t.status !== 'done' && t.status !== 'rejected').length;
      return {
        area: a,
        done,
        open: stillOpen,
        pct: done + stillOpen ? Math.round((done / (done + stillOpen)) * 100) : 0
      };
    });

    const statusMix = TASK_STATUS.map((s) => ({
      ...s,
      count: allTasks.filter((t) => t.status === s.id).length
    }));

    return {
      chart,
      open,
      overdue,
      doneInWindow,
      onTimeRate: withDeadline ? Math.round((onTime / withDeadline) * 100) : null,
      cycleDays: medianOf(cycleDays),
      leadDays: medianOf(leadDays),
      byArea,
      statusMix,
      overdueList: overdueList.sort((a, b) => b.daysLate - a.daysLate).slice(0, 5)
    };
  }, [allTasks, keys, startKey, today]);

  // ---- Zone streaks ---------------------------------------------------------

  // Hawkins frames progress as dwell time rather than peaks: you do not change
  // by touching a high level once. So this tracks *runs* at or above his two
  // dividing lines, not a best-ever reading. A day with no check-in breaks a
  // run -- there is no evidence for that day, so it is neither in nor out.
  const zoneStreaks = useMemo(() => {
    return VIBE_ZONES.map((zone) => {
      let current = 0;
      let best = 0;
      let days = 0;
      for (const k of keys) {
        const level = vibeFor(k, dailyData);
        if (!level) continue; // unlogged day: does not count either way
        if (level.value >= zone.min) {
          days += 1;
          current += 1;
          if (current > best) best = current;
        } else {
          current = 0;
        }
      }
      // The current run should still be alive if today is unlogged.
      return {
        ...zone,
        days,
        pct: keys.length ? Math.round((days / keys.length) * 100) : 0,
        best,
        current
      };
    });
  }, [keys, dailyData]);

  // ---- Consistency ---------------------------------------------------------

  // Longest run of days with an entry, and the run still alive at the end of
  // the window.
  const journalStreaks = useMemo(() => {
    let best = 0;
    let run = 0;
    for (const k of keys) {
      if (hasJournalEntry(journalData, k)) {
        run += 1;
        if (run > best) best = run;
      } else {
        run = 0;
      }
    }
    let current = 0;
    for (let i = keys.length - 1; i >= 0; i--) {
      if (!hasJournalEntry(journalData, keys[i])) break;
      current += 1;
    }
    return { current, best };
  }, [keys, journalData]);

  // The best and the hardest day of the window. Scored on level first and
  // habits second: one line each is worth more than a table of averages.
  const highlights = useMemo(() => {
    const days = [];
    for (const k of keys) {
      const e = dailyData[k];
      const habits = countCompleted(habitData[k]);
      if (!e && !habits) continue;
      const rank = vibeRankFor(k, dailyData);
      days.push({
        key: k,
        level: vibeFor(k, dailyData),
        habits,
        energy: e?.energy ?? null,
        stress: e?.stress ?? null,
        score: (rank ?? 0) * 10 + habits * 2 + (e?.energy ?? 0) - (e?.stress ?? 0) / 2
      });
    }
    if (!days.length) return null;
    let best = days[0];
    let worst = days[0];
    for (const d of days) {
      if (d.score > best.score) best = d;
      if (d.score < worst.score) worst = d;
    }
    return { best, worst };
  }, [keys, dailyData, habitData]);

  // ---- Weight --------------------------------------------------------------

  // The weight data was already loaded and never charted here. Everything is
  // stored in kg; only the display unit changes.
  const weightStats = useMemo(() => {
    const inWindow = new Set(keys);
    const series = weightSeries(weightData).filter((p) => inWindow.has(p.key));
    if (!series.length) return null;
    const values = series.map((p) => p.kg);
    const mean = rollingMean(series);
    const meanByKey = new Map(mean.map((m) => [m.key, m.mean]));
    return {
      chart: series.map((p) => ({ key: p.key, kg: p.kg, mean: meanByKey.get(p.key) ?? null })),
      latest: values[values.length - 1],
      change: series.length > 1 ? values[values.length - 1] - values[0] : null,
      rate: weeklyRate(series),
      min: Math.min(...values),
      max: Math.max(...values),
      readings: series.length,
      domain: [Math.min(...values) - 1, Math.max(...values) + 1]
    };
  }, [keys, weightData]);

  const thinData = dayCount > 0 && summary.activeDays < 14;

  // Full-year grid for the level heatmap. The 20-700 values are exponential
  // (~1.24x per level), so a linear axis would squeeze the entire range people
  // actually live in -- Fear through Reason, ~4 of 16 intervals -- into the
  // bottom fifth of the chart. Equal spacing per named level is the honest
  // rendering, and the swatch carries the value.
  const levelYear = Number(today.slice(0, 4));
  const levelGrid = useMemo(() => buildYearGrid(levelYear), [levelYear]);

  const levelTip = (key) => {
    const level = vibeFor(key, dailyData);
    if (!level) return [];
    const out = [`${level.name} · ${level.value}`];
    const e = dailyData[key];
    if (e?.stress != null) out.push(`Stress ${e.stress}`);
    if (e?.energy != null) out.push(`Energy ${e.energy}`);
    return out;
  };

  const levelsPresent = vibeLevels.rows.length > 0;

  // Scroll to a section without fighting anyone who has asked for less motion.
  const jumpTo = (id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <section className="analytics-view">
      <header className="section-header analytics-header">
        <div>
          <div className="section-eyebrow">Trends</div>
          <h1 className="section-title-lg">Analytics</h1>
        </div>
        <div className="analytics-periods" role="group" aria-label="Period">
          {PERIODS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`analytics-period ${period === p.id ? 'is-active' : ''}`}
              aria-pressed={period === p.id}
              onClick={() => setPeriod(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </header>

      <p className="analytics-span">
        {formatDate(startKey)} – {formatDate(today)} · {dayCount} days
        {earliest && period === 'all' ? ' · all logged data' : ''}
      </p>

      <nav className="analytics-jump" aria-label="Jump to section">
        {ANALYTICS_SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            className="analytics-jump-btn"
            onClick={() => jumpTo(s.id)}
          >
            {s.label}
          </button>
        ))}
      </nav>

      {thinData && (
        <p className="analytics-note">
          Only {summary.activeDays} days with habits logged in this window.
          Trends below are directional at best — widen the period if you can.
        </p>
      )}

      {/* Headline strip. Every number carries its change against the same
          length of time immediately before this window. */}
      <div className="analytics-stats">
        <Stat
          label="Habit completions"
          value={summary.habitCompletions.toLocaleString()}
          delta={deltaPct(summary.habitCompletions, prevSummary?.habitCompletions)}
        />
        <Stat
          label="Perfect days"
          value={summary.perfectDays.toLocaleString()}
          delta={deltaPct(summary.perfectDays, prevSummary?.perfectDays)}
        />
        <Stat
          label="Check-ins"
          value={summary.checkIns.toLocaleString()}
          delta={deltaPct(summary.checkIns, prevSummary?.checkIns)}
        />
        <Stat
          label="Days written"
          value={summary.daysWritten.toLocaleString()}
          delta={deltaPct(summary.daysWritten, prevSummary?.daysWritten)}
        />
        <Stat
          label="Tasks done"
          value={summary.tasksDone.toLocaleString()}
          delta={deltaPct(summary.tasksDone, prevSummary?.tasksDone)}
        />
        <Stat
          label="On time"
          value={summary.onTimeRate == null ? '—' : `${summary.onTimeRate}%`}
          delta={
            summary.onTimeRate == null || prevSummary?.onTimeRate == null
              ? null
              : summary.onTimeRate - prevSummary.onTimeRate
          }
          deltaSuffix=" pts"
        />
      </div>

      {prevSummary && (
        <p className="analytics-compare">
          Deltas compare the last {dayCount} days with the {dayCount} days before
          them.
        </p>
      )}

      {/* ---- Zone streaks + level heatmap ---- */}
      <section className="analytics-card">
        <header className="analytics-card-head">
          <span className="control-label">Consciousness level</span>
          <span className="analytics-card-sub">{vibeLevels.total} days logged</span>
        </header>

        {/* Dwell time, not peaks. The two thresholds are Hawkins' own lines. */}
        <div className="analytics-zones">
          {zoneStreaks.map((z) => (
            <div key={z.id} className="analytics-zone">
              <div className="analytics-zone-head">
                <span className="analytics-zone-label">≥ {z.label}</span>
                <span className="analytics-zone-pct">{z.pct}% of days</span>
              </div>
              <div className="analytics-zone-track">
                <div
                  className="analytics-zone-fill"
                  style={{ width: `${Math.max(2, z.pct)}%` }}
                />
              </div>
              <div className="analytics-zone-meta">
                <span>
                  current <strong>{z.current}d</strong>
                </span>
                <span>
                  best <strong>{z.best}d</strong>
                </span>
                <span>
                  {z.days} {z.days === 1 ? 'day' : 'days'} at or above {z.min}
                </span>
              </div>
            </div>
          ))}
        </div>

        {levelsPresent ? (
          <>
            <div className="analytics-level-heatmap">
              <YearHeatmap
                grid={levelGrid}
                today={today}
                year={levelYear}
                levelFor={(k) => levelFromVibe(dailyData[k]?.vibe)}
                tipFor={levelTip}
                cellColorFor={(k) => {
                  const level = vibeFor(k, dailyData);
                  // No entry: fall back to the shared empty-cell colour rather
                  // than an invisible `undefined` background.
                  return level ? level.color : '#161616';
                }}
                legendHint="· each day in its own level colour"
              />
            </div>
            <p className="analytics-explain">
              One square per day, coloured by the exact level you logged. Levels
              are equally spaced rather than plotted on the raw 20–700 score,
              because that score grows roughly 1.24× per level — a linear axis
              would flatten everything between Fear and Reason into one band.
            </p>
          </>
        ) : (
          <p className="analytics-note">No vibe logged in this period.</p>
        )}
      </section>

      {/* Habits */}
      <section className="analytics-card" id="analytics-habits">
        <header className="analytics-card-head">
          <span className="control-label">Habits</span>
          <span className="analytics-card-sub">
            {habitTotal > 0
              ? `${Math.round(
                  (summary.habitCompletions / (habitTotal * Math.max(1, dayCount))) * 100
                )}% average`
              : '—'}
          </span>
        </header>

        {habitHeadline && (
          <p className="analytics-habit-headline">
            {habitHeadline.strong} of {habitHeadline.total} habits above 60%
            {habitHeadline.weakest
              ? ` · ${habitHeadline.weakest.habit.name} lowest at ${habitHeadline.weakest.pct}%`
              : ''}
          </p>
        )}

        {/* One row per habit, one column per week or month. Each cell is the
            share of that bucket's days the habit was kept. */}
        {habitBuckets.length > 0 && (
          <div className="analytics-habit-scroll">
            <div
              className="analytics-habit-matrix"
              style={{ '--matrix-cols': habitBuckets.length }}
            >
              <span className="analytics-habit-matrix-corner">habit</span>
              {habitBuckets.map((b) => (
                <span key={b.id} className="analytics-habit-matrix-col">
                  {b.label}
                </span>
              ))}
              <span className="analytics-habit-matrix-col is-end">streak</span>

              {habitRows.map((r) => (
                <Fragment key={r.habit.id}>
                  <span className="analytics-habit-name" title={r.habit.note}>
                    {r.habit.name}
                    <span className="analytics-habit-name-pct">{r.pct}%</span>
                    <span
                      className={`analytics-habit-trend ${
                        r.trend > 0 ? 'is-up' : r.trend < 0 ? 'is-down' : ''
                      }`}
                    >
                      {r.trend > 0 ? `▲ ${r.trend}` : r.trend < 0 ? `▼ ${Math.abs(r.trend)}` : '–'}
                    </span>
                  </span>
                  {r.cells.map((c) => (
                    <span
                      key={c.id}
                      className="analytics-habit-cell"
                      style={{ '--fill': `${Math.max(4, c.pct)}%` }}
                      title={`${r.habit.name} · ${c.label}: ${c.done} of ${c.days} days (${c.pct}%)`}
                    >
                      {c.pct}
                    </span>
                  ))}
                  <span
                    className="analytics-habit-streak"
                    title="Current / best streak in range"
                  >
                    {r.current}/{r.best}d
                  </span>
                </Fragment>
              ))}
            </div>
          </div>
        )}
        <p className="analytics-explain">
          Each cell is the share of that {dayCount > 60 ? 'month' : 'week'}'s
          days you kept the habit. Short windows break into weeks so there is
          always a trend to read; longer windows break into months.
        </p>
      </section>

      {/* ---- Consistency ---- */}
      <section className="analytics-card" id="analytics-consistency">
        <header className="analytics-card-head">
          <span className="control-label">Consistency</span>
          <span className="analytics-card-sub">
            {summary.checkIns} check-ins · {summary.daysWritten} written
          </span>
        </header>

        <div className="analytics-averages">
          <Stat label="Days written" value={`${summary.daysWritten}/${dayCount}`} />
          <Stat label="Days checked in" value={`${summary.checkIns}/${dayCount}`} />
          <Stat label="Longest write streak" value={`${journalStreaks.best}d`} />
          <Stat label="Current write streak" value={`${journalStreaks.current}d`} />
        </div>

        {highlights && (
          <div className="analytics-highlights">
            <div className="analytics-highlight">
              <span className="analytics-highlight-tag is-best">Best day</span>
              <span className="analytics-highlight-body">
                {describeDay(highlights.best, habitTotal)}
              </span>
            </div>
            <div className="analytics-highlight">
              <span className="analytics-highlight-tag is-worst">Hardest day</span>
              <span className="analytics-highlight-body">
                {describeDay(highlights.worst, habitTotal)}
              </span>
            </div>
          </div>
        )}
        <p className="analytics-explain">
          A day counts as written if it has a journal entry. The best and hardest
          day are scored on level first, then habits kept, then energy.
        </p>
      </section>

      {/* Wellbeing */}
      <section className="analytics-card" id="analytics-wellbeing">
        <header className="analytics-card-head">
          <span className="control-label">Vibe, stress &amp; energy</span>
          <span className="analytics-card-sub">{summary.checkIns} check-ins</span>
        </header>

        {/* Bands first: three numbers that stay readable at any sample size. */}
        <div className="analytics-bands">
          {vibeBands.map((b) => {
            const pct =
              vibeLevels.total > 0 ? Math.round((b.count / vibeLevels.total) * 100) : 0;
            return (
              <div key={b.id} className="analytics-band">
                <div className="analytics-band-track">
                  <div className="analytics-band-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="analytics-band-label">{b.label}</div>
                <div className="analytics-band-value">{pct}%</div>
              </div>
            );
          })}
        </div>

        {vibeLevels.total === 0 ? (
          <p className="analytics-note">No vibe logged in this period.</p>
        ) : (
          <>
            <p className="analytics-explain">
              Vibe is an ordinal scale of 17 named stages, so it is counted by
              level rather than averaged — a mean across those stages would not
              mean anything. The weekly median is the trend behind the level
              heatmap above.
            </p>
            {levelTrend.filter((w) => w.logged > 0).length > 1 && (
              <div className="analytics-leveltrend">
                {levelTrend
                  .filter((w) => w.logged > 0)
                  .map((w) => (
                    <div key={w.week} className="analytics-leveltrend-col">
                      <div className="analytics-leveltrend-track">
                        <div
                          className="analytics-leveltrend-bar"
                          style={{
                            height: w.median == null ? 2 : `${Math.max(6, ((w.median + 1) / 17) * 100)}%`,
                            background: w.level ? w.level.color : 'var(--surface-3)'
                          }}
                          title={`Week of ${w.label}: ${w.level ? w.level.name : '—'} (${w.logged} of ${w.days} days logged)`}
                        />
                      </div>
                      <div className="analytics-leveltrend-label">{w.label}</div>
                    </div>
                  ))}
              </div>
            )}
          </>
        )}

        {wellbeingAverages.stress != null && (
          <div className="analytics-averages">
            <Stat
              label="Avg stress"
              value={`${wellbeingAverages.stress.toFixed(1)} · ${metricLabel(
                Math.round(wellbeingAverages.stress),
                STRESS_LABELS
              )}`}
            />
            <Stat
              label="Avg energy"
              value={`${wellbeingAverages.energy.toFixed(1)} · ${metricLabel(
                Math.round(wellbeingAverages.energy),
                ENERGY_LABELS
              )}`}
            />
            <Stat label="Days checked in" value={`${summary.checkIns}/${dayCount}`} />
          </div>
        )}

        {/* One shared axis — the inverse relationship is the point. The faint
            line is each reading; the solid one is the 7-day average, so one
            bad day does not read as a trend. */}
        <div className="analytics-chart">
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={wellbeingChart} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
              <CartesianGrid stroke="var(--border)" vertical={false} />
              <XAxis
                dataKey="key"
                tick={{ fontSize: 10, fill: 'var(--text-faint)' }}
                minTickGap={40}
              />
              <YAxis
                domain={[1, 10]}
                ticks={[1, 4, 7, 10]}
                tick={{ fontSize: 10, fill: 'var(--text-faint)' }}
              />
              <Tooltip content={<WellbeingTooltip />} />
              <Line
                type="monotone"
                dataKey="energy"
                stroke="var(--accent-journal)"
                strokeWidth={1}
                strokeOpacity={0.3}
                dot={false}
                connectNulls
              />
              <Line
                type="monotone"
                dataKey="stress"
                stroke="var(--accent-areas)"
                strokeWidth={1}
                strokeOpacity={0.3}
                dot={false}
                connectNulls
              />
              <Line
                type="monotone"
                dataKey="energyAvg"
                stroke="var(--accent-journal)"
                strokeWidth={2}
                dot={false}
                connectNulls
              />
              <Line
                type="monotone"
                dataKey="stressAvg"
                stroke="var(--accent-areas)"
                strokeWidth={2}
                dot={false}
                connectNulls
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <p className="analytics-legend">
          <span className="analytics-legend-key" style={{ background: 'var(--accent-journal)' }} />
          energy
          <span className="analytics-legend-key" style={{ background: 'var(--accent-areas)' }} />
          stress
          <span className="analytics-legend-note">bold line is the 7-day average</span>
        </p>

        {/* The same two numbers against each other. */}
        {stressEnergy.paired >= 5 && (
          <>
            <div className="analytics-chart">
              <ResponsiveContainer width="100%" height={200}>
                <ScatterChart margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis
                    type="number"
                    dataKey="stress"
                    domain={[1, 10]}
                    ticks={[1, 4, 7, 10]}
                    tick={{ fontSize: 10, fill: 'var(--text-faint)' }}
                  />
                  <YAxis
                    type="number"
                    dataKey="energy"
                    domain={[1, 10]}
                    ticks={[1, 4, 7, 10]}
                    tick={{ fontSize: 10, fill: 'var(--text-faint)' }}
                  />
                  <Tooltip content={<ScatterTooltip />} cursor={false} />
                  <Scatter data={stressEnergy.pts} fill="var(--accent-daily)" />
                </ScatterChart>
              </ResponsiveContainer>
            </div>
            {stressEnergy.r != null && (
              <p className="analytics-explain">
                Each dot is one day: stress on the horizontal, energy on the
                vertical.{' '}
                {stressEnergy.r < 0
                  ? `They pull against each other (r = ${stressEnergy.r.toFixed(2)}) — busier days cost energy.`
                  : `They move together (r = ${stressEnergy.r.toFixed(2)}) — the good days look good on both.`}
              </p>
            )}
          </>
        )}

        {/* Which day of the week is hardest. */}
        {weekdayAverages.some((w) => w.n > 0) && (
          <div className="analytics-weekdays">
            {weekdayAverages.map((w) => (
              <div key={w.day} className="analytics-weekday">
                <div className="analytics-weekday-day">{w.day}</div>
                <div className="analytics-weekday-stress">
                  {w.stress == null ? '—' : w.stress.toFixed(1)}
                </div>
                <div className="analytics-weekday-energy">
                  {w.energy == null ? '—' : w.energy.toFixed(1)}
                </div>
              </div>
            ))}
          </div>
        )}
        <p className="analytics-legend">
          <span className="analytics-legend-key" style={{ background: 'var(--accent-areas)' }} />
          stress
          <span className="analytics-legend-key" style={{ background: 'var(--accent-journal)' }} />
          energy
          <span className="analytics-legend-note">averages per weekday</span>
        </p>
      </section>

      {/* Tasks */}
      <section className="analytics-card" id="analytics-tasks">
        <header className="analytics-card-head">
          <span className="control-label">Tasks</span>
          <span className="analytics-card-sub">
            {taskStats.open} open{taskStats.overdue > 0 ? ` · ${taskStats.overdue} overdue` : ''}
          </span>
        </header>

        {taskStats.chart.length > 0 ? (
          <div className="analytics-chart">
            <ResponsiveContainer width="100%" height={200}>
              <ComposedChart data={taskStats.chart} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10, fill: 'var(--text-faint)' }}
                  minTickGap={20}
                />
                <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: 'var(--text-faint)' }} />
                <Tooltip content={<TasksTooltip />} />
                <Bar dataKey="created" fill="var(--accent-areas)" fillOpacity={0.35} />
                <Bar dataKey="completed" fill="var(--accent-daily)" />
                <Line
                  type="monotone"
                  dataKey="open"
                  stroke="var(--accent-journal)"
                  strokeWidth={2}
                  dot={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="analytics-note">No tasks created in this period.</p>
        )}
        <p className="analytics-legend">
          <span className="analytics-legend-key" style={{ background: 'var(--accent-areas)' }} />
          created
          <span className="analytics-legend-key" style={{ background: 'var(--accent-daily)' }} />
          completed
          <span className="analytics-legend-key" style={{ background: 'var(--accent-journal)' }} />
          still open
        </p>

        <div className="analytics-averages">
          <Stat
            label="On time"
            value={taskStats.onTimeRate == null ? '—' : `${taskStats.onTimeRate}%`}
          />
          <Stat
            label="Median cycle time"
            value={taskStats.cycleDays == null ? '—' : `${taskStats.cycleDays}d`}
          />
          <Stat
            label="Median lead time"
            value={taskStats.leadDays == null ? '—' : `${taskStats.leadDays}d`}
          />
        </div>
        <p className="analytics-explain">
          Cycle time is from raising a task to finishing it; lead time is from
          raising it to its deadline. Open and overdue count every task still on
          the books, not only the ones from this window.
        </p>

        {/* Which life area the work is actually landing in. */}
        {taskStats.byArea.some((a) => a.done + a.open > 0) && (
          <div className="analytics-areas">
            {taskStats.byArea
              .filter((a) => a.done + a.open > 0)
              .map((a) => (
                <div key={a.area.id} className="analytics-area">
                  <span className="analytics-area-name" style={{ color: a.area.color }}>
                    {a.area.name}
                  </span>
                  <span className="analytics-area-bar">
                    <span
                      className="analytics-area-fill"
                      style={{ width: `${a.pct}%`, background: a.area.color }}
                    />
                  </span>
                  <span className="analytics-area-count">
                    {a.done} done · {a.open} open
                  </span>
                </div>
              ))}
          </div>
        )}

        {/* What is on the books, by status. */}
        {taskStats.statusMix.some((s) => s.count > 0) && (
          <div className="analytics-mix">
            {taskStats.statusMix
              .filter((s) => s.count > 0)
              .map((s) => (
                <span key={s.id} className="analytics-mix-item">
                  <span className="analytics-mix-dot" style={{ background: s.color }} />
                  {s.label} {s.count}
                </span>
              ))}
          </div>
        )}

        {/* The tasks that have been waiting longest. */}
        {taskStats.overdueList.length > 0 && (
          <div className="analytics-overdue">
            <div className="control-label">Most overdue</div>
            {taskStats.overdueList.map((t) => (
              <div key={t.id} className="analytics-overdue-row">
                <span className="analytics-overdue-title">{t.title}</span>
                <span className="analytics-overdue-area">{t.area}</span>
                <span className="analytics-overdue-days">{t.daysLate}d late</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Weight */}
      <section className="analytics-card" id="analytics-weight">
        <header className="analytics-card-head">
          <span className="control-label">Weight</span>
          <span className="analytics-card-sub">
            {weightStats
              ? `${weightStats.readings} reading${weightStats.readings === 1 ? '' : 's'}`
              : '—'}
          </span>
        </header>

        {weightStats ? (
          <>
            <div className="analytics-averages">
              <Stat label="Latest" value={formatWeight(weightStats.latest, weightUnit)} />
              <Stat
                label="Change"
                value={weightStats.change == null ? '—' : formatDelta(weightStats.change, weightUnit)}
              />
              <Stat
                label="Per week"
                value={weightStats.rate == null ? '—' : formatDelta(weightStats.rate, weightUnit)}
              />
              <Stat
                label="Range"
                value={`${formatWeight(weightStats.min, weightUnit)} – ${formatWeight(
                  weightStats.max,
                  weightUnit
                )}`}
              />
            </div>
            <div className="analytics-chart">
              <ResponsiveContainer width="100%" height={200}>
                <LineChart data={weightStats.chart} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis
                    dataKey="key"
                    tick={{ fontSize: 10, fill: 'var(--text-faint)' }}
                    minTickGap={40}
                  />
                  <YAxis
                    domain={weightStats.domain}
                    tick={{ fontSize: 10, fill: 'var(--text-faint)' }}
                  />
                  <Tooltip content={<AnalyticsWeightTooltip unit={weightUnit} />} />
                  <Line
                    type="monotone"
                    dataKey="kg"
                    stroke="var(--accent-daily)"
                    strokeWidth={1}
                    strokeOpacity={0.35}
                    dot={false}
                    connectNulls
                  />
                  <Line
                    type="monotone"
                    dataKey="mean"
                    stroke="var(--accent-daily)"
                    strokeWidth={2}
                    dot={false}
                    connectNulls
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <p className="analytics-legend">
              <span className="analytics-legend-key" style={{ background: 'var(--accent-daily)' }} />
              7-day average
              <span className="analytics-legend-note">faint line is each reading</span>
            </p>
          </>
        ) : (
          <p className="analytics-note">No weight logged in this period.</p>
        )}
      </section>
    </section>
  );
}

function WellbeingTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const names = {
    energy: 'Energy',
    stress: 'Stress',
    energyAvg: 'Energy (7d)',
    stressAvg: 'Stress (7d)'
  };
  return (
    <div className="tip">
      <div className="tip-date">{formatDate(label)}</div>
      {payload.map((p) => (
        <div key={p.dataKey} className="tip-count">
          {names[p.dataKey] || p.dataKey} {p.value == null ? '—' : p.value.toFixed(1)}
        </div>
      ))}
    </div>
  );
}

function ScatterTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const p = payload[0]?.payload;
  if (!p) return null;
  return (
    <div className="tip">
      <div className="tip-date">{formatDate(p.key)}</div>
      <div className="tip-count">
        Stress {p.stress} · Energy {p.energy}
      </div>
    </div>
  );
}

// The analytics weight chart plots kg directly, so it does not need the unit
// conversion the Daily view's tooltip does.
function AnalyticsWeightTooltip({ active, payload, label, unit }) {
  if (!active || !payload?.length) return null;
  const p = payload[0]?.payload;
  return (
    <div className="tip">
      <div className="tip-date">{formatDate(label)}</div>
      {p?.kg != null && <div className="tip-count">{formatWeight(p.kg, unit)}</div>}
      {p?.mean != null && (
        <div className="tip-count">7-day avg {formatWeight(p.mean, unit)}</div>
      )}
    </div>
  );
}

function TasksTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const names = { created: 'Created', completed: 'Completed', open: 'Still open' };
  return (
    <div className="tip">
      <div className="tip-date">Week of {formatDate(label)}</div>
      {payload.map((p) => (
        <div key={p.dataKey} className="tip-count">
          {names[p.dataKey] || p.dataKey} {p.value ?? 0}
        </div>
      ))}
    </div>
  );
}

function DailyView({
  dailyData,
  taskData,
  habitData,
  habits,
  journalData,
  journalDrafts,
  viewingDate,
  setViewingDate,
  today,
  onTaskSave,
  onOpenTask,
  onOpenHabits,
  onOpenJournal,
  onSaveCheckIn,
  onClearCheckIn,
  onSaveWeight,
  onClearWeight,
  weightData,
  weightUnit,
  setWeightUnit
}) {
  const [checkInOpen, setCheckInOpen] = useState(false);
  // Local create-drawer state. Reuses the same TaskDrawer the Areas view
  // uses, driven in 'create' mode, so a task made here is indistinguishable
  // from one made there -- same validation, same fields, same save path.
  const [createTaskOpen, setCreateTaskOpen] = useState(false);
  const currentYear = Number(today.slice(0, 4));
  const [graphYear, setGraphYear] = useState(currentYear);

  const entry = dailyData[viewingDate] || null;
  const vibeInfo = entry?.vibe != null ? HAWKINS_BY_VALUE[entry.vibe] : null;

  // Year grid behind the check-in graph.
  const graphGrid = useMemo(() => buildYearGrid(graphYear), [graphYear]);

  // Aggregate tasks across all areas for the deadline overview.
  const allTasks = useMemo(() => {
    const out = [];
    for (const a of AREAS) {
      for (const t of taskData[a.id] || []) {
        out.push(t.areaId ? t : { ...t, areaId: a.id });
      }
    }
    return out;
  }, [taskData]);

  // Group open tasks by deadline horizon.
  const grouped = useMemo(() => {
    const overdue = [];
    const todayList = [];
    const tomorrowList = [];
    const weekList = [];
    const tomorrowKey = addDays(viewingDate, 1);
    const weekEndKey = addDays(viewingDate, 7);
    for (const t of allTasks) {
      if (t.status === 'done' || t.status === 'rejected') continue;
      if (t.deadlineAt == null) continue;
      const dk = deadlineDateKey(t.deadlineAt);
      if (!dk) continue;
      if (dk < viewingDate) overdue.push(t);
      else if (dk === viewingDate) todayList.push(t);
      else if (dk === tomorrowKey) tomorrowList.push(t);
      else if (dk <= weekEndKey) weekList.push(t);
    }
    // Sort by time within each bucket (earliest first).
    const byTime = (a, b) =>
      getDeadlineTs(a.deadlineAt) - getDeadlineTs(b.deadlineAt);
    overdue.sort(byTime);
    todayList.sort(byTime);
    tomorrowList.sort(byTime);
    weekList.sort(byTime);
    return { overdue, today: todayList, tomorrow: tomorrowList, week: weekList };
  }, [allTasks, viewingDate]);

  // Habits done today.
  const habitsToday = useMemo(() => {
    const dayData = habitData[viewingDate] || {};
    let done = 0;
    for (const h of habits) {
      if (dayData[h.id]) done++;
    }
    return { done, total: habits.length };
  }, [habitData, habits, viewingDate]);

  // Journal preview for today.
  const journalEntry = journalData[viewingDate];
  const journalPreview = journalEntry?.text
    ? journalEntry.text.length > 140
      ? journalEntry.text.slice(0, 140) + '…'
      : journalEntry.text
    : null;
  const journalMood = journalEntry?.mood
    ? MOODS.find((m) => m.id === journalEntry.mood)
    : null;
  // A draft has not been saved yet, so it is not in journalData -- but the
  // card must not claim there is nothing for this day when there is.
  const journalDraft = journalDrafts[viewingDate];

  // ---- Weight ------------------------------------------------------------
  // One reading per day, stored in kg regardless of display unit.
  const weightForDate = weightData[viewingDate] || null;
  const weightKg = weightForDate?.kg ?? null;
  const series = useMemo(() => weightSeries(weightData), [weightData]);
  const meanSeries = useMemo(() => rollingMean(series), [series]);
  const changeAllTime = useMemo(() => totalChange(series), [series]);
  const ratePerWeek = useMemo(() => weeklyRate(series), [series]);

  // Tooltip lines for a day's check-in. Also the cell's aria-label.
  const tipForDay = (key) => {
    const e = dailyData[key];
    if (!e || (e.vibe == null && e.stress == null && e.energy == null)) {
      return ['No check-in'];
    }
    const out = [];
    if (e.vibe != null) {
      const v = HAWKINS_BY_VALUE[e.vibe];
      out.push(v ? `Vibe ${v.value} · ${v.name}` : `Vibe ${e.vibe}`);
    }
    if (e.stress != null)
      out.push(`Stress ${e.stress} · ${metricLabel(e.stress, STRESS_LABELS)}`);
    if (e.energy != null)
      out.push(`Energy ${e.energy} · ${metricLabel(e.energy, ENERGY_LABELS)}`);
    return out;
  };

  const tomorrowKey = addDays(viewingDate, 1);
  const isToday = viewingDate === today;
  const isPast = viewingDate < today;
  const isEmpty =
    grouped.overdue.length === 0 &&
    grouped.today.length === 0 &&
    grouped.tomorrow.length === 0 &&
    grouped.week.length === 0;

  return (
    <section className="daily-view">
      <div className="daily-graph">
        <header className="year-header daily-graph-header">
          <div>
            <div className="year-eyebrow">Check-in year</div>
            <h2 className="section-title daily-graph-title">{graphYear}</h2>
          </div>
          <div className="year-nav">
            <button
              type="button"
              className="year-nav-btn"
              onClick={() => setGraphYear((y) => y - 1)}
              aria-label="Previous year"
            >
              ←
            </button>
            {graphYear !== currentYear && (
              <button
                type="button"
                className="year-today-btn"
                onClick={() => setGraphYear(currentYear)}
              >
                Today
              </button>
            )}
            <button
              type="button"
              className="year-nav-btn"
              onClick={() => setGraphYear((y) => Math.min(currentYear, y + 1))}
              disabled={graphYear >= currentYear}
              aria-label="Next year"
            >
              →
            </button>
          </div>
        </header>
        <YearHeatmap
          grid={graphGrid}
          today={today}
          year={graphYear}
          levelFor={(k) => levelFromVibe(dailyData[k]?.vibe)}
          tipFor={tipForDay}
          onSelect={(k) => {
            setViewingDate(k);
            setGraphYear(Number(k.slice(0, 4)));
          }}
          legendHint="· click any day to open it"
        />
      </div>

      <div className="daily-overview">
        <header className="section-header daily-overview-header">
          <div>
            <div className="section-eyebrow">
              {isToday ? 'Today' : isPast ? 'Past' : 'Future'}
            </div>
            <h1 className="section-title-lg">{formatDate(viewingDate)}</h1>
          </div>
          <div className="daily-overview-actions">
            {/* <input
              type="date"
              className="date-input"
              value={viewingDate}
              max={today}
              onChange={(e) => {
                const next = e.target.value;
                if (!next) return;
                setViewingDate(next > today ? today : next);
              }}
              aria-label="Viewing date"
            /> */}
            {!isToday && (
              <button
                type="button"
                className="today-btn"
                onClick={() => setViewingDate(today)}
              >
                ← Today
              </button>
            )}
            <button
              type="button"
              className="daily-new-task-btn"
              onClick={() => setCreateTaskOpen(true)}
            >
              <span aria-hidden="true">+</span> Task
            </button>
          </div>
        </header>

        {/* Check-in summary card */}
        <button
          type="button"
          className={`daily-checkin-card ${entry ? 'is-filled' : 'is-empty'}`}
          onClick={() => setCheckInOpen(true)}
        >
          <div className="daily-checkin-vibe">
            <span
              className="daily-summary-swatch"
              style={{
                backgroundColor: vibeInfo ? vibeInfo.color : 'transparent',
                borderColor: vibeInfo ? vibeInfo.color : 'var(--border)'
              }}
            />
            <div className="daily-summary-text">
              <span className="daily-summary-eyebrow">vibe</span>
              <span className="daily-summary-value">
                {vibeInfo ? `${vibeInfo.name} · ${vibeInfo.value}` : 'Not set'}
              </span>
            </div>
          </div>
          <div className="daily-checkin-meta">
            <div className="daily-checkin-meta-item">
              <span className="daily-checkin-meta-key">stress</span>
              <span className="daily-checkin-meta-value">
                {entry?.stress != null ? `${entry.stress} · ${metricLabel(entry.stress, STRESS_LABELS)}` : '—'}
              </span>
            </div>
            <div className="daily-checkin-meta-item">
              <span className="daily-checkin-meta-key">energy</span>
              <span className="daily-checkin-meta-value">
                {entry?.energy != null ? `${entry.energy} · ${metricLabel(entry.energy, ENERGY_LABELS)}` : '—'}
              </span>
            </div>
            {/* Change is week-over-week and all-time, never day-over-day:
                day-to-day movement is mostly water and would be misleading. */}
            <div className="daily-checkin-meta-item">
              <span className="daily-checkin-meta-key">weight</span>
              <span className="daily-checkin-meta-value">
                {weightKg != null ? formatWeight(weightKg, weightUnit) : '—'}
              </span>
            </div>
            <div className="daily-checkin-meta-item">
              <span className="daily-checkin-meta-key">change</span>
              <span className="daily-checkin-meta-value">
                {changeAllTime != null ? `${formatDelta(changeAllTime, weightUnit)} all` : '—'}
                {ratePerWeek != null && ` · ${formatDelta(ratePerWeek, weightUnit)}/wk`}
              </span>
            </div>
          </div>
          <span className="daily-checkin-edit">
            {entry ? 'Edit' : 'Log →'}
          </span>
        </button>

        {/* Journal preview — sits directly under the check-in card so
            "how I am" and "what I wrote" read as one block. */}
        <section className="daily-journal-card">
          <header className="daily-journal-head">
            <span className="control-label">Journal</span>
            <button
              type="button"
              className="daily-journal-open"
              onClick={onOpenJournal}
            >
              {journalPreview ? 'Open →' : 'Write →'}
            </button>
          </header>
          {journalPreview ? (
            <div className="daily-journal-body">
              {journalMood && (
                <span className="daily-journal-mood">
                  <span className="mood-emoji">{journalMood.emoji}</span>
                  <span className="mood-label">{journalMood.label}</span>
                </span>
              )}
              <p className="daily-journal-preview">{journalPreview}</p>
            </div>
          ) : journalDraft?.dirty ? (
            <p className="daily-journal-empty">
              Unsaved draft — open the journal to finish it.
            </p>
          ) : (
            <p className="daily-journal-empty">No entry for this day.</p>
          )}
        </section>

        {/* Habits today mini-summary */}
        <button
          type="button"
          className="daily-habits-mini"
          onClick={() => onOpenHabits && onOpenHabits()}
          title="Open habits view"
        >
          <span className="daily-habits-mini-label">Habits</span>
          <span className="daily-habits-mini-count">
            {habitsToday.done} / {habitsToday.total}
          </span>
          <div className="daily-habits-mini-dots">
            {habits.map((h) => (
              <span
                key={h.id}
                className={`daily-habits-mini-dot ${
                  habitData[viewingDate]?.[h.id] ? 'is-done' : ''
                }`}
                title={h.name}
              />
            ))}
          </div>
        </button>

        {/* Overdue */}
        {grouped.overdue.length > 0 && (
          <DeadlineSection
            title="Overdue"
            tone="danger"
            tasks={grouped.overdue}
            viewingDate={viewingDate}
            onTaskClick={onOpenTask}
          />
        )}

        {/* Today */}
        <DeadlineSection
          title="Today"
          tone="primary"
          tasks={grouped.today}
          viewingDate={viewingDate}
          onTaskClick={onOpenTask}
          emptyMessage={isToday ? 'Nothing due today' : 'Nothing due this day'}
        />

        {/* Tomorrow */}
        <DeadlineSection
          title={`Tomorrow · ${formatShortDay(tomorrowKey)}`}
          tone="secondary"
          tasks={grouped.tomorrow}
          viewingDate={viewingDate}
          onTaskClick={onOpenTask}
          emptyMessage="Clear tomorrow"
        />

        {/* This week */}
        <DeadlineSection
          title="This week"
          tone="muted"
          tasks={grouped.week}
          viewingDate={viewingDate}
          onTaskClick={onOpenTask}
          emptyMessage="Clear week"
        />

        {/* Empty state if nothing happening */}
        {isEmpty && isToday && (
          <div className="daily-empty">
            <div className="daily-empty-icon">○</div>
            <div className="daily-empty-title">Clear schedule</div>
            <div className="daily-empty-sub">
              No deadlines today or this week. Enjoy the space.
            </div>
          </div>
        )}

        {/* Weight trend: raw readings behind a 7-day mean. Sits at the
            bottom as background context rather than a headline metric. */}
        <WeightChart
          series={series}
          meanSeries={meanSeries}
          changeAllTime={changeAllTime}
          ratePerWeek={ratePerWeek}
          unit={weightUnit}
          onUnitChange={setWeightUnit}
        />
      </div>

      <CheckInDrawer
        open={checkInOpen}
        onClose={() => setCheckInOpen(false)}
        entry={entry}
        dateKey={viewingDate}
        onSave={(newEntry) => {
          onSaveCheckIn(viewingDate, newEntry);
          setCheckInOpen(false);
        }}
        onClear={() => {
          onClearCheckIn(viewingDate);
          setCheckInOpen(false);
        }}
        weightEntry={weightForDate}
        weightUnit={weightUnit}
        onSaveWeight={(kg) => onSaveWeight(viewingDate, kg)}
        onClearWeight={() => onClearWeight(viewingDate)}
      />

      {/* Create-task drawer. `isAll` so the area picker shows -- the Daily
          page is cross-area, so there is no implied area to lock it to. */}
      <TaskDrawer
        open={createTaskOpen}
        mode="create"
        task={null}
        initialAreaId={AREAS[0].id}
        isAll
        onClose={() => setCreateTaskOpen(false)}
        onSave={onTaskSave}
        onDelete={() => {}}
      />
    </section>
  );
}

// ----------------------------------------------------------------------------
// Deadline section — used in Daily overview for overdue/today/tomorrow/week
// ----------------------------------------------------------------------------

function DeadlineSection({
  title,
  tone,
  tasks,
  viewingDate,
  onTaskClick,
  emptyMessage,
  defaultCollapsed = false
}) {
  const [expanded, setExpanded] = useState(!defaultCollapsed);
  const isEmpty = tasks.length === 0;

  return (
    <section className={`daily-section daily-section-${tone}`}>
      <header
        className="daily-section-head"
        onClick={isEmpty ? undefined : () => setExpanded((v) => !v)}
      >
        <span className="daily-section-title">{title}</span>
        <span className="daily-section-count">{tasks.length}</span>
        {!isEmpty && (
          <span className="daily-section-toggle">
            {expanded ? '−' : '+'}
          </span>
        )}
      </header>
      {isEmpty ? (
        <div className="daily-section-empty">{emptyMessage}</div>
      ) : expanded ? (
        <ul className="daily-section-list">
          {tasks.map((t) => {
            const area = AREA_BY_ID[t.areaId] || AREAS[0];
            const dl = fmtDeadline(t.deadlineAt);
            const dk = deadlineDateKey(t.deadlineAt);
            const lateBy =
              tone === 'danger' && dk && viewingDate
                ? daysBetween(dk, viewingDate)
                : 0;
            return (
              <li key={t.id}>
                <button
                  type="button"
                  className="daily-task-row"
                  onClick={() => onTaskClick && onTaskClick(t)}
                  title={dl?.tooltip || ''}
                >
                  <span className="daily-task-title">
                    {t.isEvent && (
                      <span
                        className="task-event-marker"
                        title="Event"
                        aria-label="Event"
                      >
                        ◷
                      </span>
                    )}
                    {t.title || 'Untitled task'}
                  </span>
                  <span
                    className="task-area-pill daily-task-area"
                    style={{ '--accent': area.color }}
                  >
                    <span className="task-area-dot" />
                    {area.name}
                  </span>
                  <span className="daily-task-time">
                    {dl?.timeLabel ||
                      (tone === 'danger'
                        ? `${lateBy}d late`
                        : 'today')}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

// ----------------------------------------------------------------------------
// Check-in drawer — slide-in panel for the daily vibe / stress / energy
// ----------------------------------------------------------------------------

// ----------------------------------------------------------------------------
// Weight — raw daily readings behind a 7-day moving mean
// ----------------------------------------------------------------------------

// The y-domain is deliberately not anchored at zero. A zero-based axis would
// flatten a real 2 kg loss into a straight line; a tightly auto-fitted one
// would render the same loss as a cliff. Pad the actual data range instead,
// and only widen it if the spread is too small to show any shape at all.
function weightDomain(values) {
  if (values.length === 0) return [0, 1];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  // Floor the span so a very steady week still shows some movement.
  const padded = Math.max(span * 1.35, span + 0.6, 1);
  const mid = (max + min) / 2;
  return [mid - padded / 2, mid + padded / 2];
}

function WeightChart({
  series,
  meanSeries,
  changeAllTime,
  ratePerWeek,
  unit,
  onUnitChange
}) {
  // Metric in kg; imperial plotted in lb. A stones axis would need ~0.5 st
  // steps (7 lb), far too coarse to show a 1 lb weekly change, so the axis
  // uses the smaller natural unit and the st·lb compound appears in the
  // readout, tooltip and input instead.
  const toPlot = (kg) => (unit === 'stlb' ? kgToLb(kg) : kg);
  const axisUnit = unit === 'stlb' ? 'lb' : 'kg';

  const raw = series.map((p) => ({ key: p.key, y: toPlot(p.kg) }));
  const meanLookup = {};
  for (const p of meanSeries) meanLookup[p.key] = toPlot(p.mean);
  // Recharts wants one dataset per chart, with each series reading a key
  // from it. Days with no mean are null so the line can span them.
  const chartData = raw.map((p) => ({
    key: p.key,
    reading: p.y,
    mean: meanLookup[p.key] ?? null
  }));
  const domain = weightDomain([...raw.map((p) => p.y), ...meanSeries.map((p) => toPlot(p.mean))]);

  const firstKey = series.length > 0 ? series[0].key : null;

  return (
    <section className="weight-card">
      <header className="weight-card-head">
        <div>
          <span className="control-label">Weight</span>
          <div className="weight-card-figures">
            <span className="weight-card-change">
              {changeAllTime != null ? formatDelta(changeAllTime, unit) : '—'}
            </span>
            <span className="weight-card-change-sub">
              {changeAllTime != null
                ? `since ${formatDate(firstKey)}`
                : 'log a few days to see a trend'}
            </span>
            {ratePerWeek != null && (
              <span className="weight-card-rate">
                {formatDelta(ratePerWeek, unit)}/wk
              </span>
            )}
          </div>
        </div>
        <div className="weight-unit-toggle" role="group" aria-label="Weight unit">
          {WEIGHT_UNITS.map((u) => (
            <button
              key={u.id}
              type="button"
              className={`weight-unit-btn ${unit === u.id ? 'is-active' : ''}`}
              onClick={() => onUnitChange && onUnitChange(u.id)}
              aria-pressed={unit === u.id}
            >
              {u.label}
            </button>
          ))}
        </div>
      </header>

      {raw.length === 0 ? (
        <div className="weight-empty">
          <div className="empty-icon">○</div>
          <div className="empty-title">No weigh-ins yet</div>
          <div className="empty-sub">
            Log your morning weight in the check-in and it will appear here.
          </div>
        </div>
      ) : (
        <div className="weight-chart-wrap">
          <ResponsiveContainer width="100%" height={220}>
            <ComposedChart data={chartData} margin={{ top: 8, right: 12, bottom: 4, left: -8 }}>
              <CartesianGrid stroke="var(--border)" vertical={false} />
              <XAxis
                dataKey="key"
                type="category"
                interval="preserveStartEnd"
                tickCount={6}
                tickFormatter={(k) => formatDate(k)}
                tick={{ fontSize: 10, fill: 'var(--text-faint)' }}
                stroke="var(--border)"
              />
              <YAxis
                domain={domain}
                tick={{ fontSize: 10, fill: 'var(--text-faint)' }}
                stroke="var(--border)"
                width={52}
                tickFormatter={(v) => `${Math.round(v * 10) / 10} ${axisUnit}`}
              />
              <Tooltip
                content={<WeightTooltip unit={unit} />}
                cursor={{ stroke: 'var(--border-strong)' }}
              />
              {/* Raw readings: faint and thin, because day-to-day movement is noise.
                  Drawn as a line so the week reads as one shape rather than
                  loose dots, with small markers kept on so it stays obvious
                  which days were actually weighed in. */}
              <Line
                dataKey="reading"
                name="reading"
                stroke="var(--text-faint)"
                strokeWidth={1}
                strokeOpacity={0.7}
                dot={{ r: 2, fill: 'var(--text-faint)', strokeWidth: 0 }}
                activeDot={{ r: 3, fill: 'var(--text-faint)' }}
                isAnimationActive={false}
              />
              {/* 7-day mean: the actual signal. connectNulls so a gap reads as
                  a continuing trend rather than a break. */}
              <Line
                dataKey="mean"
                name="7-day mean"
                stroke="var(--accent)"
                strokeWidth={2}
                dot={false}
                connectNulls
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
          <div className="weight-legend" aria-hidden="true">
            <span className="weight-legend-item">
              <span className="weight-legend-line is-reading" /> reading
            </span>
            {/* The mean needs 3+ weigh-ins before it has anything to say, so
                the key only appears once there is a line to point at. */}
            {meanSeries.length > 0 && (
              <span className="weight-legend-item">
                <span className="weight-legend-line" /> 7-day mean
              </span>
            )}
          </div>
          {/* Otherwise the chart silently omits a series the legend promised. */}
          {meanSeries.length === 0 && (
            <p className="weight-chart-note">
              The 7-day mean appears from your third weigh-in
              {raw.length === 1 ? '.' : ` — ${raw.length} so far.`}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function WeightTooltip({ active, payload, label, unit }) {
  if (!active || !payload || payload.length === 0) return null;
  const reading = payload.find((p) => p.dataKey === 'reading');
  const avg = payload.find((p) => p.dataKey === 'mean');
  // Plotted values are in lb for imperial; weight.js stores and formats kg.
  const toKg = (v) => (unit === 'stlb' ? lbToKg(v) : v);
  return (
    <div className="weight-tip">
      <div className="tip-date">{formatDate(label)}</div>
      <div className="tip-count">
        {reading ? formatWeight(toKg(reading.value), unit) : 'No reading'}
      </div>
      {avg ? (
        <div className="weight-tip-mean">
          7-day mean {formatWeight(toKg(avg.value), unit)}
        </div>
      ) : null}
    </div>
  );
}

function CheckInDrawer({
  open,
  onClose,
  entry,
  dateKey,
  onSave,
  onClear,
  weightEntry,
  weightUnit,
  onSaveWeight,
  onClearWeight
}) {
  const [vibe, setVibe] = useState(null);
  const [stress, setStress] = useState(null);
  const [energy, setEnergy] = useState(null);
  // Weight lives in its own store, so it keeps its own draft state. Raw
  // strings while typing so partial input like "7." is not clobbered.
  const [wKg, setWKg] = useState('');
  const [wSt, setWSt] = useState('');
  const [wLb, setWLb] = useState('');

  const initialWeightKg = weightEntry?.kg ?? null;

  useEffect(() => {
    if (!open) return;
    setVibe(entry?.vibe ?? null);
    setStress(entry?.stress ?? null);
    setEnergy(entry?.energy ?? null);
    const kg = weightEntry?.kg ?? null;
    if (kg == null) {
      setWKg('');
      setWSt('');
      setWLb('');
    } else if (weightUnit === 'stlb') {
      const { st, lb } = kgToStonesLbs(kg);
      setWSt(String(st));
      setWLb(String(lb));
      setWKg('');
    } else {
      setWKg(kg.toFixed(1));
      setWSt('');
      setWLb('');
    }
  }, [open, entry, weightEntry, weightUnit]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Parse the weight draft into kg, or null if it is blank or implausible.
  const parseWeightKg = () => {
    if (weightUnit === 'stlb') {
      const st = wSt.trim() === '' ? 0 : parseInt(wSt, 10);
      const lb = wLb.trim() === '' ? 0 : parseInt(wLb, 10);
      if (wSt.trim() === '' && wLb.trim() === '') return null;
      if (!Number.isFinite(st) || !Number.isFinite(lb) || st < 0 || lb < 0) return null;
      // 14 lb or more carries into the next stone naturally.
      return isPlausibleKg(stonesLbsToKg(st, lb)) ? stonesLbsToKg(st, lb) : null;
    }
    if (wKg.trim() === '') return null;
    const n = parseFloat(wKg);
    return isPlausibleKg(n) ? n : null;
  };

  const handleSave = () => {
    const hasCheckin = vibe != null || stress != null || energy != null;
    const kg = parseWeightKg();
    const weightBlank = weightUnit === 'stlb'
      ? wSt.trim() === '' && wLb.trim() === ''
      : wKg.trim() === '';

    // Weight saves independently of the check-in record, so you can weigh in
    // without also logging a vibe.
    if (kg != null) {
      if (onSaveWeight) onSaveWeight(kg);
    } else if (weightBlank && initialWeightKg != null) {
      // Cleared a reading that existed: treat as a delete.
      if (onClearWeight) onClearWeight();
    }
    if (hasCheckin && onSave) onSave({ vibe, stress, energy, savedAt: Date.now() });
    onClose();
  };

  const handleClear = () => {
    if (onClear) onClear();
    if (onClearWeight) onClearWeight();
  };

  const vibeInfo = vibe != null ? HAWKINS_BY_VALUE[vibe] : null;

  if (!open) return null;

  return (
    <>
      <div
        className="task-drawer-backdrop"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        className="task-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Check-in"
      >
        <header className="task-drawer-header">
          <div>
            <div className="task-drawer-eyebrow">Check-in</div>
            <h2 className="task-drawer-title">
              {formatDate(dateKey)}
            </h2>
          </div>
          <button
            type="button"
            className="task-drawer-close"
            onClick={onClose}
            aria-label="Close drawer"
          >
            ×
          </button>
        </header>

        <div className="task-drawer-body">
          <div className="task-drawer-field">
            <div className="daily-field-head">
              <span className="task-drawer-label">
                Vibe · Map of Consciousness
              </span>
              {vibeInfo && (
                <button
                  type="button"
                  className="daily-clear-btn"
                  onClick={() => setVibe(null)}
                >
                  Clear
                </button>
              )}
            </div>
            <div className="daily-vibe-bands">
              {HAWKINS_BANDS.map((band) => (
                <div key={band.id} className="daily-vibe-band">
                  <div className="daily-vibe-band-label">{band.label}</div>
                  <div className="daily-vibe-band-grid">
                    {HAWKINS_LEVELS.filter((l) => l.band === band.id).map(
                      (l) => (
                        <button
                          key={l.value}
                          type="button"
                          className={`daily-vibe-item ${
                            vibe === l.value ? 'is-selected' : ''
                          }`}
                          style={{ '--vibe-color': l.color }}
                          onClick={() => setVibe(l.value)}
                        >
                          <span className="daily-vibe-swatch" />
                          <span className="daily-vibe-text">
                            <span className="daily-vibe-name">{l.name}</span>
                            <span className="daily-vibe-value">{l.value}</span>
                          </span>
                        </button>
                      )
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="daily-row">
            <div className="task-drawer-field">
              <div className="daily-field-head">
                <span className="task-drawer-label">Stress</span>
                <span className="daily-field-meta">
                  {metricLabel(stress, STRESS_LABELS)}
                </span>
              </div>
              <div className="daily-meter">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`daily-meter-btn ${
                      stress === n ? 'is-selected' : ''
                    }`}
                    onClick={() => setStress(n)}
                    aria-label={`Stress ${n}`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>

            <div className="task-drawer-field">
              <div className="daily-field-head">
                <span className="task-drawer-label">Energy</span>
                <span className="daily-field-meta">
                  {metricLabel(energy, ENERGY_LABELS)}
                </span>
              </div>
              <div className="daily-meter">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`daily-meter-btn ${
                      energy === n ? 'is-selected' : ''
                    }`}
                    onClick={() => setEnergy(n)}
                    aria-label={`Energy ${n}`}
                >
                  {n}
                </button>
                ))}
              </div>
            </div>
          </div>

          {/* Weight — its own store, saved independently of the check-in */}
          <div className="task-drawer-field">
            <div className="daily-field-head">
              <span className="task-drawer-label">Weight</span>
              <span className="daily-field-meta">
                {initialWeightKg != null
                  ? formatWeight(initialWeightKg, weightUnit)
                  : 'not set'}
              </span>
            </div>
            {weightUnit === 'stlb' ? (
              <div className="weight-input-row">
                <label className="weight-input-group">
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    className="task-drawer-input weight-input"
                    value={wSt}
                    onChange={(e) => setWSt(e.target.value)}
                    placeholder="0"
                    aria-label="Weight in stones"
                  />
                  <span className="weight-input-suffix">st</span>
                </label>
                <label className="weight-input-group">
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    max="13"
                    step="1"
                    className="task-drawer-input weight-input"
                    value={wLb}
                    onChange={(e) => setWLb(e.target.value)}
                    placeholder="0"
                    aria-label="Weight in pounds"
                  />
                  <span className="weight-input-suffix">lb</span>
                </label>
              </div>
            ) : (
              <label className="weight-input-group">
                <input
                  type="number"
                  inputMode="decimal"
                  min={MIN_KG}
                  max={MAX_KG}
                  step="0.1"
                  className="task-drawer-input weight-input"
                  value={wKg}
                  onChange={(e) => setWKg(e.target.value)}
                  placeholder="0.0"
                  aria-label="Weight in kilograms"
                />
                <span className="weight-input-suffix">kg</span>
              </label>
            )}
          </div>
        </div>


        <footer className="task-drawer-footer">
          {(entry || initialWeightKg != null) && (
            <button
              type="button"
              className="task-drawer-delete"
              onClick={handleClear}
            >
              Clear entry
            </button>
          )}
          <div className="task-drawer-footer-right">
            <button
              type="button"
              className="task-drawer-cancel"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="task-drawer-save"
              onClick={handleSave}
            >
              {entry ? 'Save changes' : 'Save check-in'}
            </button>
          </div>
        </footer>
      </aside>
    </>
  );
}

// Short weekday label, e.g. 'Wed 28'.
function formatShortDay(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const month = dt.toLocaleDateString(undefined, { month: 'short' });
  const day = dt.getDate();
  const weekday = dt.toLocaleDateString(undefined, { weekday: 'short' });
  return `${weekday} ${month} ${day}`;
}
