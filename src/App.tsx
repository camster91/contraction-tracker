import { Capacitor } from '@capacitor/core';
import { exportTextFile } from './lib/exportFile';
import { shareSummary } from './lib/shareSummary';
import { isShareCancellation } from './lib/shareCancellation';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Plus,
  Trash2,
  AlertTriangle,
  Pencil,
  X,
  Check,
  Volume2,
  VolumeX,
  Undo2,
  Tag,
  PictureInPicture2,
  ChevronDown,
  Cog,
  Clock,
} from 'lucide-react';
import {
  type Contraction,
  COMMON_TAGS,
  allTags,
  buildCareSummary,
  durationSeconds,
  summarizeRecentContractions,
  formatClock,
  formatDuration,
  formatElapsed,
  formatRelative,
  getTags,
  intervalSeconds,
  isCarePlanPattern,
  isHour12Preferred,
  secondsSinceLastFinish,
  setHour12Preferred,
} from './lib/contractions';
import { load, save, commitLocalStorageBatch, uid, isQuotaExceeded, clearQuotaExceeded } from './lib/storage';
import { autoBackup, autoBackupJourney, loadAutoBackup, saveCurrentToIdb, clearCurrentFromIdb, loadCurrentBackup } from './lib/idb';
import {
  buildBackup,
  downloadBackup,
  readBackupFile,
  mergeBackup,
  migrateBackup,
  clearRetiredBackupCopies,
  validateBackup,
  validateContractionRecord,
} from './lib/backup';
import { initSync, broadcastContractions, broadcastCurrent } from './lib/sync';
import {
  chimeAlert,
  chimeStart,
  chimeStop,
  setMuted,
  setInQuietHours,
  speak,
  stopSpeaking,
  unlockAudio,
} from './lib/audio';
import { disableWakeLock, enableWakeLock, installWakeLockVisibilityHandler, isWakeLockHeld } from './lib/wakelock';
import {
  getMuteSchedule,
  getCarePlan,
  normalizeCarePlan,
  isBigText,
  isInQuietHours,
  setBigText,
  setMuteSchedule,
  setCarePlan,
  type CarePlan,
  type MuteSchedule,
} from './lib/settings';
import { useUndo } from './lib/undo';
import { syncNativeTimerNotification } from './lib/nativeTimer';
import { timerFeedback } from './lib/timerFeedback';
import ManualContractionSheet from './components/ManualContractionSheet';
import ManualShareSheet from './components/ManualShareSheet';
import { withClockTime, withEndOffset, withStartOffset } from './lib/contractionTime';
import SessionsSheet from './components/SessionsSheet';
import ActiveTimerControl from './components/ActiveTimerControl';
import PeopleSheet from './components/PeopleSheet';
import ChecklistSheet from './components/ChecklistSheet';
import SettingsSheet from './components/SettingsSheet';
import HospitalSheet from './components/HospitalSheet';
import ViewSessionModal from './components/ViewSessionModal';
import ActiveLaborBanner from './components/ActiveLaborBanner';
import PainLocationPicker from './components/PainLocationPicker';
import ToastHost from './components/ToastHost';
import { toast } from './lib/toast';
import {
  contractionsInSession,
  sessionDisplayName,
  getSessions,
  getActiveSessionId,
  getPeople,
  migrateContractionsToSessions,
  type Session,
  type Person,
} from './lib/sessions';
import { getChecklist, type ChecklistItem } from './lib/checklist';
import { getExams, type CervicalExam } from './lib/hospital';
import Onboarding from './components/Onboarding';
import { BrandWordmark } from './components/Brand';
import TagFilter from './components/TagFilter';
import HistoryHeader from './components/HistoryHeader';
import JourneySheet from './components/JourneySheet';
import {
  getJourney,
  getJourneyAsync,
  mergeJourney,
  saveJourney,
  updateJourneyPhase,
  type JourneyDocument,
  type JourneyPhase,
} from './lib/journey';

const STORAGE_KEY = 'contraction-tracker:v1';
const SESSION_KEY = 'contraction-tracker:current';
// Resolved at build time from package.json via vite.config.ts (define).
// vite/client types this as string | undefined; the fallback to '0.0.0'
// is a paranoia guard against an unset build environment. In practice
// every real build has VITE_APP_VERSION set.
const APP_VERSION = import.meta.env.VITE_APP_VERSION ?? '0.0.0';
const MUTED_KEY = 'contraction-tracker:muted';

type Stored = {
  contractions: Contraction[];
  savedAt?: string;
};

function formatDurationSpoken(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  if (m === 0) return `${s} second${s === 1 ? '' : 's'}`;
  if (s === 0) return `${m} minute${m === 1 ? '' : 's'}`;
  return `${m} minute${m === 1 ? '' : 's'} and ${s} second${s === 1 ? '' : 's'}`;
}

function pluralContraction(n: number): string {
  return `${n} contraction${n === 1 ? '' : 's'}`;
}

export default function App() {
  const [initialHistory] = useState(() => {
    const stored = load<Stored>(STORAGE_KEY, { contractions: [] });
    // Validate: ensure contractions is an array, each has at least id + start
    if (!stored || !Array.isArray(stored.contractions)) {
      return { contractions: [] as Contraction[], damaged: true };
    }
    const valid = stored.contractions.filter((c: any) => c && typeof c.id === 'string' && typeof c.start === 'string');
    return { contractions: valid, damaged: valid.length < stored.contractions.length };
  });
  const [contractions, setContractions] = useState<Contraction[]>(initialHistory.contractions);
  const [current, setCurrent] = useState<Contraction | null>(() => load(SESSION_KEY, null));
  const [recoveryLoaded, setRecoveryLoaded] = useState(false);
  const [nativeTimerUnavailable, setNativeTimerUnavailable] = useState(false);
  const [now, setNow] = useState(Date.now());
  const timerButtonRef = useRef<HTMLButtonElement>(null);
  const previousTimer = useRef(current);
  useEffect(() => {
    if (Boolean(previousTimer.current) !== Boolean(current)) {
      const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
      const dialogAction = dialog?.querySelector<HTMLButtonElement>('button');
      (dialogAction ?? timerButtonRef.current)?.focus();
    }
    previousTimer.current = current;
  }, [current]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [timingDraft, setTimingDraft] = useState<Contraction | null>(null);
  const [intensityDraft, setIntensityDraft] = useState<string>('');
  const [noteDraft, setNoteDraft] = useState<string>('');
  const [muted, setMutedState] = useState<boolean>(() => load<boolean>(MUTED_KEY, false));
  const [bigText, setBigTextState] = useState<boolean>(() => isBigText());
  const [muteSchedule, setMuteScheduleState] = useState<MuteSchedule>(() => getMuteSchedule());
  const [startCorrection, setStartCorrection] = useState<{ id: string; start: string } | null>(null);
  const [carePlan, setCarePlanState] = useState<CarePlan>(() => getCarePlan());
  const [journey, setJourney] = useState<JourneyDocument>(() => getJourney());
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [tagsDraft, setTagsDraft] = useState<string[]>([]);
  const [showSettings, setShowSettings] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [manualShareText, setManualShareText] = useState<string | null>(null);
  const [showSessions, setShowSessions] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const [sessions, setSessions] = useState<Session[]>(() => getSessions());
  const [activeSessionId, setActiveId] = useState<string>(() => getActiveSessionId());
  const sessionContractions = useMemo(
    () => contractionsInSession(contractions, activeSessionId),
    [contractions, activeSessionId],
  );
  const activeSessionName = sessionDisplayName(sessions.find((session) => session.id === activeSessionId));
  const commitJourneyChange = (next: JourneyDocument): boolean => {
    if (!saveJourney(next)) {
      toast.error('Could not save that change. Your saved journey is unchanged. Free some storage and try again.');
      return false;
    }
    setJourney(next);
    return true;
  };



  // Viewing an ended session read-only (without switching active session)
  const [viewingSessionId, setViewingSessionId] = useState<string | null>(null);

  // Hospital bag checklist sheet
  const [showChecklist, setShowChecklist] = useState(false);

  // Hospital sheet (cervical exams)
  const [showHospital, setShowHospital] = useState(false);
  const [showJourney, setShowJourney] = useState(false);
  const [journeyInitialView, setJourneyInitialView] = useState<'home' | 'plan'>('home');
  const [returnToJourney, setReturnToJourney] = useState(false);
  const journeyReturnFocus = useRef<HTMLElement | null>(null);
  const openJourney = (view: 'home' | 'plan' = 'home') => {
    if (!returnToJourney && document.activeElement instanceof HTMLElement) journeyReturnFocus.current = document.activeElement;
    setJourneyInitialView(view);
    setShowJourney(true);
  };
  const openJourneyTool = (tool: 'checklist' | 'exams' | 'contacts') => {
    setShowJourney(false);
    setReturnToJourney(true);
    if (tool === 'checklist') setShowChecklist(true);
    if (tool === 'exams') setShowHospital(true);
    if (tool === 'contacts') setShowPeople(true);
  };
  const closeJourneyTool = () => {
    setShowChecklist(false); setShowHospital(false); setShowPeople(false);
    if (returnToJourney) openJourney();
    setReturnToJourney(false);
  };

  // Pain location draft (edit panel)
  const [painLocationsDraft, setPainLocationsDraft] = useState<string[]>([]);

  // Preserve existing stored choices; calm is Olive Night, cool is Olive Day.
  const [themeVariant, setThemeVariant] = useState<'calm' | 'cool'>(() => {
    try {
      return localStorage.getItem('contraction-tracker:theme') === 'cool' ? 'cool' : 'calm';
    } catch {
      return 'calm';
    }
  });

  useEffect(() => {
    const day = themeVariant === 'cool';
    document.documentElement.dataset.appearance = day ? 'day' : 'night';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', day ? '#F5F1E7' : '#26382C');
    if (Capacitor.isNativePlatform()) {
      void import('@capacitor/status-bar').then(async ({ StatusBar, Style }) => {
        await StatusBar.setStyle({ style: day ? Style.Light : Style.Dark });
        if (Capacitor.getPlatform() === 'android') await StatusBar.setBackgroundColor({ color: day ? '#F5F1E7' : '#26382C' });
      }).catch(() => { /* In-app controls remain available without the status bar plugin. */ });
    }
  }, [themeVariant]);

  // 12-hour time format toggle. Defaults to 24h.
  const [hour12, setHour12] = useState<boolean>(() => isHour12Preferred());
  // Bump a counter when this changes so consumers re-read the preference.
  // (formatClock reads localStorage on every call, so a simple state change
  // is enough — React re-renders and all the formatted clocks update.)

  // Data integrity toast — shown when corrupted data was detected and recovered
  const [dataDamagedToast, setDataDamagedToast] = useState(initialHistory.damaged);
  const [quotaToast, setQuotaToast] = useState(false);

  // Pending restore: when IDB has a saved current timer that localStorage doesn't have,
  // this holds it so we can show the "Resume?" prompt at the top of the screen.
  const [pendingRestore, setPendingRestore] = useState<Contraction | null>(null);
  const [pendingRestoreAt, setPendingRestoreAt] = useState<string | null>(null);

  const [backupError, setBackupError] = useState<string | null>(null);

  // Status update prompt removed in v1.0.1 (replaced by the inline
  // composer + Baby is here button, see commit history). The old
  // StatusUpdatePrompt component still exists in src/components/
  // for now but is no longer mounted from App.tsx.
  // Hidden file input for importing backups
  const fileInputRef = useRef<HTMLInputElement>(null);
  const journeyOpenerRef = useRef<HTMLButtonElement>(null);

  // Onboarding tooltip steps: null = dismissed, 0/1/2 = step
  const [onboardingStep, setOnboardingStep] = useState<number | null>(() => {
    try {
      return localStorage.getItem('contraction-tracker:onboarding-seen') ? null : 0;
    } catch {
      return 0;
    }
  });

  const undo = useUndo();
  const dismissUndo = undo.dismiss;
  // Separate timestamp for re-alert tracking (10-minute repeat interval)
  const lastAlertAtRef = useRef<number>(0);
  const lastAnnouncedMinuteRef = useRef<number>(0);

  // Remove in-app backup copies written by older builds (see lib/backup.ts).
  useEffect(() => { clearRetiredBackupCopies(); }, []);

  // Check for data integrity issues surfaced by validateStoredData on load.
  // If the primary was corrupted but shadow restored, show the recovery toast.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const raw = sessionStorage.getItem('olive:data-damaged');
      if (raw) {
        sessionStorage.removeItem('olive:data-damaged');
        setDataDamagedToast(true);
        // Store the id in the closure so the cleanup can clear it
        // if the user navigates away within the 6s window. Without
        // the cleanup, setState fires on an unmounted component —
        // React 18+ ignores silently but it's a footgun for future
        // maintainers.
        timer = setTimeout(() => setDataDamagedToast(false), 6000);
      }
    } catch { /* ignore */ }
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, []);

  // Quota exceeded check — runs every time contractions or current change.
  // If a save failed due to localStorage being full, surface a persistent
  // warning until the user takes action (export a backup, free space).
  useEffect(() => {
    if (isQuotaExceeded()) {
      setQuotaToast(true);
    }
  }, [contractions, current, recoveryLoaded]);

  // Clear quota flag when user dismisses the toast or successfully exports.
  const handleDismissQuota = () => {
    clearQuotaExceeded();
    setQuotaToast(false);
  };

  // Auto-discard stale in-progress timer. If a "current" contraction has been
  // running for more than 12 hours, it's almost certainly a forgotten timer
  // from days ago (app left open, phone put in a drawer, etc.). Surface a
  // 4h amber warning as before, but at 12h silently discard it and offer an
  // undo from the toast stack.
  //
  // The dep array used to be [current && current.start] (non-idiomatic
  // but correct: triggers when current becomes truthy or when its start
  // changes). The `lastSeenStartRef` makes the intent explicit: re-run
  // the effect only when the start time of the current timer differs
  // from what we last inspected. Same semantics, more readable.
  //
  // The dep array is [current] intentionally — `contractions` and `undo`
  // are captured at effect-fire time, which is when `current` changes
  // (the only meaningful trigger for this logic). Re-running on
  // `contractions` would cause the effect to fire on every contraction
  // add/remove, which is wasteful and would re-evaluate the stale timer
  // check for unchanged timers. `undo.push` is a stable reference from
  // `useUndo` (push is wrapped in useCallback with empty deps).
  const lastSeenStartRef = useRef<string | null>(null);
  useEffect(() => {
    if (!current || current.end) {
      // No active timer. Clear the ref so a future timer's start
      // re-triggers the check.
      lastSeenStartRef.current = null;
      return;
    }
    if (lastSeenStartRef.current === current.start) return; // already handled
    lastSeenStartRef.current = current.start;
    const ageMs = Date.now() - new Date(current.start).getTime();
    const TWELVE_HOURS = 12 * 60 * 60 * 1000;
    if (ageMs <= TWELVE_HOURS) return;
    const snapshot = current;
    setCurrent(null);
    undo.push({
      kind: 'discard',
      label: `Discarded stale timer (${formatDuration((ageMs - TWELVE_HOURS) / 1000 + TWELVE_HOURS / 1000)})`,
      contractions,
      current: snapshot,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  // Read recovery copies before any effects mirror the initial local state.
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const local = load<Stored>(STORAGE_KEY, { contractions: [] });
        const [backup, timer, recoveredJourney] = await Promise.all([
          loadAutoBackup<Contraction>(), loadCurrentBackup<Contraction>(), getJourneyAsync(),
        ]);
        if (!mounted) return;
        setJourney(recoveredJourney);
        const localContractions = Array.isArray(local?.contractions)
          ? local.contractions.filter((c) => c && typeof c.id === 'string' && typeof c.start === 'string' && Number.isFinite(Date.parse(c.start)))
          : [];
        // The IndexedDB record is a full snapshot, not a log, so never union it
        // with local data (that would bring back deleted contractions). Use it
        // only when localStorage was wiped (no savedAt) or the snapshot is
        // strictly newer than the local copy (a local write was lost).
        const localSavedAt = Date.parse(local?.savedAt ?? '');
        const backupSavedAt = Date.parse(backup?.savedAt ?? '');
        const localWiped = !Number.isFinite(localSavedAt) && localContractions.length === 0;
        if (backup && Array.isArray(backup.contractions) &&
            (localWiped || (Number.isFinite(localSavedAt) && Number.isFinite(backupSavedAt) && backupSavedAt > localSavedAt))) {
          const recovered = backup.contractions.filter((c) =>
            validateContractionRecord(c) && Number.isFinite(Date.parse(c.start)));
          const sameIds = recovered.length === localContractions.length &&
            recovered.every((c) => localContractions.some((l) => l.id === c.id));
          if (!sameIds && (recovered.length > 0 || !localWiped)) {
            setContractions([...recovered].sort((x, y) => x.start.localeCompare(y.start)));
            if (recovered.length > localContractions.length) setDataDamagedToast(true);
          }
        }
        const candidate = timer?.current ?? backup?.current;
        if (!load(SESSION_KEY, null) && candidate && !candidate.end &&
            typeof candidate.id === 'string' && Number.isFinite(Date.parse(candidate.start)) &&
            Date.parse(candidate.start) <= Date.now()) {
          setPendingRestore(candidate);
          setPendingRestoreAt(timer?.savedAt ?? backup?.savedAt ?? null);
        }
      } catch { /* Local storage remains available when IndexedDB is unavailable. */ }
      finally { if (mounted) setRecoveryLoaded(true); }
    })();
    return () => { mounted = false; };
  }, []);

  // Back up the running timer to IndexedDB whenever it changes.
  // This guards against localStorage wipe (iOS tab kill, quota pressure).
  // The record does not change while the timer runs, so one write is enough.
  useEffect(() => {
    if (!recoveryLoaded || pendingRestore) return;
    if (!current || current.end) {
      clearCurrentFromIdb().catch(() => {});
      return;
    }
    saveCurrentToIdb(current).catch(() => {});
  }, [current, recoveryLoaded, pendingRestore]);

  // BroadcastChannel sync — keep other tabs up to date when data changes
  useEffect(() => {
    initSync(
      (incoming) => { dismissUndo(); setContractions(incoming); },
      (incoming) => { dismissUndo(); setCurrent(incoming); },
    );
  }, [dismissUndo]);

  // Save each piece of state to localStorage only when that piece changes.
  // broadcastContractions/broadcastCurrent dedupe by content hash (see
  // lib/sync.ts), so no isReceiving() guard is needed here.
  useEffect(() => {
    if (!recoveryLoaded) return;
    save(STORAGE_KEY, { contractions, savedAt: new Date().toISOString() });
    broadcastContractions(contractions);
  }, [contractions, recoveryLoaded]);
  // One IndexedDB mirror write per change of either piece.
  useEffect(() => {
    if (!recoveryLoaded) return;
    void autoBackup(contractions, current);
  }, [contractions, current, recoveryLoaded]);
  useEffect(() => {
    if (!recoveryLoaded) return;
    autoBackupJourney(journey).catch(() => {});
  }, [journey, recoveryLoaded]);

  useEffect(() => {
    if (!recoveryLoaded) return;
    save(SESSION_KEY, current);
    broadcastCurrent(current);
  }, [current, recoveryLoaded]);

  useEffect(() => {
    const running = current && !current.end ? current.start : null;
    let mounted = true;
    void syncNativeTimerNotification(running).then((available) => {
      if (mounted) setNativeTimerUnavailable(Boolean(running) && !available);
    });
    return () => { mounted = false; };
  }, [current]);

  useEffect(() => {
    // Persistent tick — uses rAF for smooth display but only fires setState
    // when the second actually changes. This prevents 60fps re-renders when
    // the display value is the same (which is 59 out of 60 frames).
    let frame = 0;
    let lastSec = -1;
    const tick = () => {
      const now = Date.now();
      const sec = Math.floor(now / 1000);
      if (sec !== lastSec) {
        lastSec = sec;
        setNow(now);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []); // mount once, never restart

  // Worker for contraction tick — managed separately so the
  // main rAF loop above never pauses.
  useEffect(() => {
    const inProgress = current && !current.end;
    if (!inProgress) return;
    const worker = new Worker('/timer-worker.js');
    worker.onmessage = (e) => {
      if (e.data.type === 'tick') setNow(e.data.now);
    };
    worker.postMessage({ type: 'start' });
    return () => {
      worker.postMessage({ type: 'stop' });
      worker.terminate();
    };
  }, [current]);

  useEffect(() => {
    // Install the visibility-change re-acquire handler for the wake lock
    installWakeLockVisibilityHandler();
    // Release the wake lock if the page is being torn down
    return () => { disableWakeLock(); };
  }, []);

  // Keep the audio module in sync with the muted state
  useEffect(() => {
    setMuted(muted);
    save(MUTED_KEY, muted);
    if (muted) stopSpeaking();
  }, [muted]);

  // Keep audio module in sync with the mute schedule. Re-evaluated every minute
  // so quiet-hours transition happens without a page reload.
  useEffect(() => {
    setMuteSchedule(muteSchedule);
    setInQuietHours(isInQuietHours(muteSchedule));
    const id = window.setInterval(() => {
      setInQuietHours(isInQuietHours(muteSchedule));
    }, 60_000);
    return () => window.clearInterval(id);
  }, [muteSchedule]);

  // Apply big-text mode to <html> so CSS can scale appropriately
  useEffect(() => {
    setBigText(bigText);
    document.documentElement.classList.toggle('big-text', bigText);
  }, [bigText]);

  // Commit user changes before presenting them as saved. History and the
  // active timer form one record so Undo and Stop cannot partially succeed.
  const commitRecording = (next: Contraction[], nextCurrent: Contraction | null = current): boolean => {
    if (!commitLocalStorageBatch([
      { key: STORAGE_KEY, value: JSON.stringify({ contractions: next, savedAt: new Date().toISOString() }), shadow: true },
      { key: SESSION_KEY, value: JSON.stringify(nextCurrent), shadow: true },
    ])) {
      toast.error('Could not save this change. Your previous record is unchanged. Free up space and try again.');
      return false;
    }
    setContractions(next);
    setCurrent(nextCurrent);
    undo.dismiss();
    return true;
  };

  const handleStart = () => {
    if (current && !current.end) return;
    // iOS: the start tap counts as a user gesture, so the audio context can unlock here
    unlockAudio();
    if (!commitRecording(contractions, { id: uid(), start: new Date().toISOString(), end: null, intensity: null, sessionId: activeSessionId, source: 'timer' })) return;
    chimeStart();
    enableWakeLock();
    // Tactile feedback — vital when phone is in a pillow or screen is dim
    void timerFeedback('start');
  };

  const handleStop = () => {
    if (!current || current.end) return;
    const stoppedAt = Date.now();
    const finished: Contraction = { ...current, end: new Date(stoppedAt).toISOString() };
    // Render statistics against the saved end time immediately; the display
    // tick can otherwise lag behind it and briefly exclude the new record.
    if (!commitRecording([...contractions, finished], null)) return;
    setNow(stoppedAt);
    disableWakeLock();
    chimeStop();
    // Tactile feedback — distinct double-pulse for stop so the user can
    // feel the difference between start and stop without looking.
    void timerFeedback('stop');
    // Voice readout of the contraction we just finished
    const dur = durationSeconds(finished);
    speak(`That was ${formatDurationSpoken(dur)}.`);
    // Do not open intensity/pain/tags after Stop — next Start must stay one tap away.
    // Save the state *before* this contraction was added so undo can remove it
    undo.push({
      kind: 'stop',
      label: `Saved contraction (${formatDuration(dur)})`,
      contractions: contractions,
      current: null,
    });
  };

  const shortenLast = (seconds: number) => {
    const last = [...sessionContractions].reverse().find((c) => c.end);
    if (!last?.end) return;
    const changed = withEndOffset(last, -seconds);
    if (!changed) { toast.error('That adjustment would create an invalid duration.'); return; }
    commitRecording(contractions.map((c) => (c.id === last.id ? { ...c, ...changed } : c)));
  };

  const startRef = useRef(handleStart);
  const stopRef = useRef(handleStop);
  startRef.current = handleStart;
  stopRef.current = handleStop;

  useEffect(() => {
    let cancelled = false;
    let remove: (() => void) | undefined;
    const run = (url: string) => {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'olive:') return;
        const action = parsed.host || parsed.pathname.replace(/^\//, '');
        if (action === 'start') startRef.current();
        if (action === 'stop') stopRef.current();
      } catch {
        /* not an olive link */
      }
    };
    void import('@capacitor/app').then(async ({ App }) => {
      if (cancelled) return;
      const sub = await App.addListener('appUrlOpen', (event) => run(event.url));
      remove = () => { void sub.remove(); };
      if (cancelled) { remove(); return; }
      const launch = await App.getLaunchUrl();
      if (!cancelled && launch?.url) run(launch.url);
    }).catch(() => {});
    return () => {
      cancelled = true;
      remove?.();
    };
  }, []);

  // The PiP draw loop outlives the render that started it, so it reads live
  // state from this ref instead of the closure (which would go stale after
  // Start/Stop while the window is open).
  const pipStateRef = useRef({ current, sessionContractions, carePlan });
  pipStateRef.current = { current, sessionContractions, carePlan };
  const [pipOpen, setPipOpen] = useState(false);

  const canUsePip = !Capacitor.isNativePlatform() && !!document.pictureInPictureEnabled;
  const handleEnterPip = async () => {
    if (!canUsePip) return;
    let rafId: number | null = null;
    let video: HTMLVideoElement | null = null;
    const cleanup = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = null;
      setPipOpen(false);
      try { video?.srcObject && (video.srcObject as MediaStream).getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
      video = null;
    };
    try {
      // If we already have a PiP window open, exit
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        return;
      }
      // Create a canvas, render the timer to it, then PiP via a video element
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 120;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      // Live-render the timer into the canvas while PiP is open.
      // Display adapts to the current state so the window is never blank:
      //   - Active contraction: huge MM:SS countdown, rose tint
      //   - Between contractions: "since last" gap (the most important number)
      //   - Saved care-plan reminder: amber background, reminder text
      const draw = () => {
        if (!ctx) return;
        const { current, sessionContractions, carePlan } = pipStateRef.current;
        const inProgress = current && !current.end;
        const carePlanMatch = isCarePlanPattern(sessionContractions, carePlan, Date.now());
        // Background — amber when the saved reminder matches, otherwise dark plum
        ctx.fillStyle = carePlanMatch ? '#3a2410' : '#26382C';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        // Top status row
        ctx.fillStyle = carePlanMatch ? '#fbbf24' : '#E8AD8B';
        ctx.font = '500 14px Inter, system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(
          carePlanMatch ? 'CARE-PLAN REMINDER' : (inProgress ? 'CONTRACTION' : 'SINCE LAST'),
          20, 28,
        );
        // Big number — different per state
        ctx.fillStyle = carePlanMatch ? '#fef3c7' : '#F5F1E7';
        ctx.font = '64px Fraunces, Georgia, serif';
        ctx.textAlign = 'center';
        let bigText = '0:00';
        if (inProgress) {
          bigText = formatDuration(durationSeconds(current!, Date.now()));
        } else {
          const gap = secondsSinceLastFinish(sessionContractions, Date.now());
          if (gap !== null) bigText = formatDuration(gap);
        }
        ctx.fillText(bigText, canvas.width / 2, 84);
        // Subtitle for the since-last case
        if (!inProgress && !carePlanMatch) {
          const finished = sessionContractions.filter((c) => c.end);
          if (finished.length > 0) {
            ctx.fillStyle = '#B8C5A2';
            ctx.font = '500 11px Inter, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(`${finished.length} contraction${finished.length === 1 ? '' : 's'} so far`, canvas.width / 2, 105);
          }
        }
        rafId = requestAnimationFrame(draw);
      };
      draw();
      // Create a video from canvas stream
      const stream = canvas.captureStream(30);
      video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      await video.play();
      await video.requestPictureInPicture();
      setPipOpen(true);
      // Stop the rAF loop and free the stream once PiP closes.
      video.addEventListener('leavepictureinpicture', cleanup, { once: true });
    } catch {
      cleanup();
    }
  };

  const handleSaveEdit = () => {
    if (!editingId) return;
    // Number('abc') returns NaN, and Math.max(1, NaN) === NaN. That NaN
    // would propagate into localStorage and silently break later code
    // that does `c.intensity > 5`. Number.isFinite gates the parse.
    const n = Number(intensityDraft);
    const intensity =
      intensityDraft && Number.isFinite(n) ? Math.max(1, Math.min(10, n)) : null;
    const note = noteDraft.trim();
    // De-dupe tags and strip empty
    const cleanTags = Array.from(new Set(tagsDraft.filter(Boolean)));
    const next = contractions.map((c) => (c.id === editingId
        ? {
            ...c,
            start: timingDraft?.id === c.id ? timingDraft.start : c.start,
            end: timingDraft?.id === c.id ? timingDraft.end : c.end,
            intensity,
            note: note || undefined,
            tags: cleanTags.length ? cleanTags : undefined,
            painLocations: painLocationsDraft.length ? painLocationsDraft : undefined,
          }
        : c));
    if (!commitRecording(next)) return;
    setEditingId(null);
    setTimingDraft(null);
    setIntensityDraft('');
    setNoteDraft('');
    setTagsDraft([]);
    setPainLocationsDraft([]);
  };
  const handleCancelEdit = () => {
    // Recording is already saved by Stop. Cancel only abandons the edit draft.
    setEditingId(null);
    setTimingDraft(null);
    setIntensityDraft('');
    setNoteDraft('');
    setTagsDraft([]);
    setPainLocationsDraft([]);
  };

  const handleDelete = (id: string) => {
    const target = contractions.find((c) => c.id === id);
    if (!target) return;
    if (!commitRecording(contractions.filter((c) => c.id !== id))) return;
    undo.push({
      kind: 'delete',
      label: `Deleted contraction (${formatDuration(durationSeconds(target, now))})`,
      contractions: contractions,
      current: current,
    });
  };

  const handleUndo = () => {
    const entry = undo.take();
    if (!entry) return;
    if (!commitRecording(entry.contractions, entry.current)) return;
    // Close any open edit panel that referenced a now-restored entry
    setEditingId(null);
    setTimingDraft(null);
    setIntensityDraft('');
    setNoteDraft('');
    setTagsDraft([]);
    undo.dismiss();
  };

  const handleReadSummary = () => {
    if (finished.length === 0) {
      speak('No contractions recorded yet.');
      return;
    }
    const last = finished[finished.length - 1];
    const prev = finished[finished.length - 2];
    const lastDur = durationSeconds(last, now);
    const lastGap = prev ? intervalSeconds(prev, last) : null;
    const sinceFinish = secondsSinceLastFinish(sessionContractions, now);
    // Each part is a clause. We join with ", " and add a final period so the
    // voice reads naturally without double periods.
    const parts: string[] = [];
    parts.push(`${pluralContraction(finished.length)} so far`);
    parts.push(`last contraction was ${formatDurationSpoken(lastDur)}`);
    if (lastGap !== null) {
      parts.push(`started ${formatDurationSpoken(lastGap)} after the previous one`);
    }
    if (sinceFinish !== null && !current) {
      parts.push(`${formatDurationSpoken(sinceFinish)} since the last one`);
    }
    const summary = parts.join(', ') + '.';
    speak(summary);
  };

  const handleMuteToggle = () => {
    unlockAudio();
    setMutedState((m) => !m);
  };

  const handleShare = async () => {
    const text = `Session: ${activeSessionName}\n\n${buildCareSummary(sessionContractions, carePlan, now)}`;
    try {
      const result = await shareSummary(text);
      if (result === 'copied') toast.success('Summary copied to clipboard');
      if (result === 'manual') setManualShareText(text);
    } catch {
      setManualShareText(text);
    }
  };

  const handleDownload = async () => {
    try { await exportTextFile(`Session: ${activeSessionName}\n\n${buildCareSummary(sessionContractions, carePlan, now)}`, `olive-care-summary-${new Date().toISOString().slice(0, 10)}.txt`, 'text/plain', 'Olive care summary'); }
    catch { toast.error('Could not export the care summary. Please try again.'); }
  };

  // ---- Backup export ----
  const handleExportBackup = async () => {
    const sessions = getSessions();
    const people = getPeople();
    // Dynamically import to avoid circular deps and use proper ESM types
    const exams: Record<string, unknown[]> = {};
    for (const s of sessions) {
      exams[s.id] = getExams(s.id);
    }
    const checklists: Record<string, unknown[]> = {};
    for (const s of sessions) {
      checklists[s.id] = getChecklist(s.id);
    }
    const data = buildBackup({
      contractions,
      current,
      sessions,
      people,
      exams,
      checklists,
      journey,
    });
    try {
      return await downloadBackup(data);
    } catch {
      toast.error('Could not export the backup. Please try again.');
      return false;
    }
  };

  // ---- Backup import ----
  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await readBackupFile(file);
      if (!validateBackup(parsed)) {
        setBackupError('This file is not a valid Olive backup.');
        return;
      }
      const migrated = migrateBackup(parsed, new Date().toISOString(), journey.profile.id);
      // Build existing maps using proper types. Previously these
      // were Map<string, { id: string }> with `as never[]` casts on
      // the write-back. The casts hid real type errors — if the merged
      // data shape was wrong, TS couldn't catch it. Using Person/
      // CervicalExam/ChecklistItem means TS will check both the read
      // and the write.
      const allPeople = getPeople();
      const existingContractions = new Map<string, Contraction>(contractions.map((c) => [c.id, c]));
      const liveSessions = getSessions();
      const existingSessions = new Map<string, Session>(liveSessions.map((s) => [s.id, s]));
      const existingPeople = new Map<string, Person>(allPeople.map((p) => [p.id, p]));
      const existingExams = new Map<string, Map<string, CervicalExam>>();
      const existingChecklists = new Map<string, Map<string, ChecklistItem>>();

      for (const s of liveSessions) {
        existingExams.set(s.id, new Map(getExams(s.id).map((x) => [x.id, x])));
      }
      for (const s of liveSessions) {
        existingChecklists.set(s.id, new Map(getChecklist(s.id).map((i) => [i.id, i])));
      }

      const result = mergeBackup(migrated, {
        contractions: existingContractions,
        sessions: existingSessions,
        people: existingPeople,
        exams: existingExams,
        checklists: existingChecklists,
      });

      const nextContractions = [...existingContractions.values()];
      const nextSessions = [...existingSessions.values()];
      const nextPeople = [...existingPeople.values()];
      const nextJourney = mergeJourney(journey, migrated.journey);
      const entries = [
        { key: STORAGE_KEY, value: JSON.stringify({ contractions: nextContractions }), shadow: true },
        { key: 'contraction-tracker:sessions', value: JSON.stringify(nextSessions), shadow: true },
        { key: 'contraction-tracker:people', value: JSON.stringify(nextPeople), shadow: true },
        { key: 'olive:journey:v1', value: JSON.stringify(nextJourney), shadow: true },
      ];
      for (const [sid, exams] of existingExams) entries.push({ key: `contraction-tracker:cervical-exams:${sid}`, value: JSON.stringify([...exams.values()]), shadow: true });
      for (const [sid, items] of existingChecklists) entries.push({ key: `contraction-tracker:checklist:${sid}`, value: JSON.stringify([...items.values()]), shadow: true });
      if (!commitLocalStorageBatch(entries)) throw new Error('Storage could not save this backup. Your previous data has been retained.');
      setContractions(nextContractions);
      setSessions(nextSessions);
      setJourney(nextJourney);
      const importedTimer = migrated.current as Contraction | null;
      if (!current && importedTimer && typeof importedTimer.id === 'string' && !importedTimer.end &&
          Number.isFinite(Date.parse(importedTimer.start)) && Date.parse(importedTimer.start) <= Date.now()) {
        setPendingRestore(importedTimer);
        setPendingRestoreAt(migrated.savedAt);
      }
      setBackupError(null);
      toast.success(
        `Imported ${pluralContraction(result.contractions)}, ${result.sessions} ${result.sessions === 1 ? 'session' : 'sessions'}, ${result.people} ${result.people === 1 ? 'contact' : 'contacts'}, ${result.exams} ${result.exams === 1 ? 'exam' : 'exams'}.`,
        { duration: 5000 },
      );
    } catch (err) {
      setBackupError('Failed to import: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // ---- Send via share (Web Share API with file) ----
  const handleSendVia = async () => {
    const sessions = getSessions();
    const people = getPeople();
    const exams: Record<string, unknown[]> = {};
    for (const s of sessions) {
      exams[s.id] = getExams(s.id);
    }
    const checklists: Record<string, unknown[]> = {};
    for (const s of sessions) {
      checklists[s.id] = getChecklist(s.id);
    }
    const data = buildBackup({
      contractions,
      current,
      sessions,
      people,
      exams,
      checklists,
      journey,
    });
    if (Capacitor.isNativePlatform()) {
      try { await downloadBackup(data); }
      catch { toast.error('Could not share the backup. Please try again.'); }
      return;
    }
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const date = new Date().toISOString().split('T')[0];
    const file = new File([blob], `olive-backup-${date}.json`, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Olive backup', text: 'Full Olive backup, including private records and care details.' });
        return;
      } catch (error) {
        if (!isShareCancellation(error)) toast.error('Could not share the backup. Try Export backup instead.');
        return;
      }
    }
    // A full backup can contain private notes and contact details. Fall back
    // to an explicit file download rather than copying it to the clipboard.
    await handleExportBackup();
  };

  const finished = useMemo(
    () => sessionContractions.filter((c) => c.end).sort((a, b) => a.start.localeCompare(b.start)),
    [sessionContractions],
  );

  // One-time migration: stamp old contractions (no sessionId) with the primary
  // session. Idempotent — only writes if any are missing the field.
  //
  // We used to also call setSessions(getSessions()) here, "to make sure
  // the primary session exists in the sessions list". But that's a
  // no-op: the useState initializer on line ~174 already loaded
  // sessions via getSessions(), and no edits can happen between the
  // first render and the mount-effect. The extra call was dead code
  // and would silently overwrite any in-memory session edits if
  // they ever did land in this 0-tick window. Removed.
  useEffect(() => {
    const migrated = migrateContractionsToSessions(contractions);
    if (migrated !== contractions) {
      setContractions(migrated);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const guidancePaused = journey.profile.phase === 'archived';
  const showAlert = !guidancePaused && isCarePlanPattern(sessionContractions, carePlan, now);

  // Care-plan progress: count recent contractions near the saved duration.

  const currentElapsed = current && !current.end ? durationSeconds(current, now) : 0;
  const secondsSinceFinish = secondsSinceLastFinish(sessionContractions, now);
  const hasRecentTiming = secondsSinceFinish !== null && secondsSinceFinish < 3600;
  const laborView = current !== null || journey.profile.phase === 'labor' || hasRecentTiming;
  const firstStart = finished[0]?.start;
  const totalLogElapsedSec = firstStart
    ? Math.max(0, Math.round((now - new Date(firstStart).getTime()) / 1000))
    : 0;
  // Filtered list when a tag filter is active
  const visibleFinished = useMemo(() => {
    if (!tagFilter) return finished;
    return finished.filter((c) => getTags(c).includes(tagFilter));
  }, [finished, tagFilter]);
  // All tags used anywhere, for the filter chip row
  const knownTags = useMemo(() => allTags(sessionContractions), [sessionContractions]);

  const [snoozedUntil, setSnoozedUntil] = useState<number>(() => {
    const stored = load<unknown>('contraction-tracker:reminder-paused-until', 0);
    return typeof stored === 'number' && Number.isFinite(stored) ? stored : 0;
  });
  const remindersPaused = snoozedUntil > now;
  const pauseReminders = (until: number) => {
    if (!save('contraction-tracker:reminder-paused-until', until)) {
      toast.error('Could not save the reminder setting. Free up space and try again.');
      return;
    }
    setSnoozedUntil(until);
    stopSpeaking();
  };

  // Use the timer clock so a sustained saved pattern can repeat every ten
  // minutes. Sound preference, quiet hours and the persisted pause all apply.
  useEffect(() => {
    if (!showAlert || remindersPaused || muted || isInQuietHours(muteSchedule, new Date(now))) return;
    if (lastAlertAtRef.current && now - lastAlertAtRef.current < 10 * 60 * 1000) return;
    lastAlertAtRef.current = now;
    chimeAlert();
    speak(`Your saved timing reminder is showing: every ${carePlan.intervalMinutes} minutes, lasting at least ${carePlan.durationSeconds} seconds, for ${carePlan.windowMinutes} minutes. Follow the plan from your care team.`);
  }, [showAlert, remindersPaused, muted, muteSchedule, now, carePlan]);

  // Periodic "X minutes in" voice readouts while a contraction is running.
  // Only on whole minutes; rate-limited to once per minute.
  useEffect(() => {
    if (!current || current.end) return;
    const minutes = Math.floor(currentElapsed / 60);
    if (minutes < 1) return;
    if (lastAnnouncedMinuteRef.current === minutes) return;
    lastAnnouncedMinuteRef.current = minutes;
    speak(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'} in.`);
  }, [currentElapsed, current]);

  return (
    <div data-timer-active={!!current} className="olive-app flex flex-col h-dvh text-ink-50 max-w-md mx-auto w-full">
      {/* Data integrity recovery toast — shown when corrupted primary was healed from shadow */}
      {dataDamagedToast && (
        <div
          className="fixed inset-x-0 top-6 z-50 flex justify-center pointer-events-none"
          role="alert"
          aria-live="assertive"
        >
          <div className="pointer-events-auto mx-4 flex items-start gap-3 bg-amber-300/15 border border-amber-300/40 backdrop-blur-xl rounded-2xl px-4 py-3 shadow-[0_8px_32px_-8px_rgba(0,0,0,0.6)] max-w-sm animate-fade-in">
            <AlertTriangle className="w-4 h-4 text-amber-300 flex-shrink-0 mt-0.5" strokeWidth={2} />
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-amber-200">Data restored</div>
              <div className="text-xs text-ink-300 mt-0.5">
                Some data was repaired automatically. If anything looks wrong, try restoring from a backup.
              </div>
            </div>
            <button
              onClick={() => setDataDamagedToast(false)}
              className="p-1 text-ink-400 active:text-ink-200 flex-shrink-0"
              aria-label="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Quota exceeded toast — shown when localStorage is full and data is at risk */}
      {quotaToast && (
        <div
          className="fixed inset-x-0 top-6 z-50 flex justify-center pointer-events-none"
          role="alert"
          aria-live="assertive"
        >
          <div className="pointer-events-auto mx-4 flex items-start gap-3 bg-rose-300/15 border border-rose-300/40 backdrop-blur-xl rounded-2xl px-4 py-3 shadow-[0_8px_32px_-8px_rgba(0,0,0,0.6)] max-w-sm animate-fade-in">
            <AlertTriangle className="w-4 h-4 text-rose-300 flex-shrink-0 mt-0.5" strokeWidth={2} />
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-rose-200">Storage full</div>
              <div className="text-xs text-ink-300 mt-0.5">
                Contractions may not be saved. Export a backup to free space.
              </div>
            </div>
            <button
              onClick={handleDismissQuota}
              className="p-1 text-ink-400 active:text-ink-200 flex-shrink-0"
              aria-label="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Timer restore prompt — shown when IDB has an in-progress timer but localStorage doesn't */}
      {pendingRestore && (
        <div
          className="flex-shrink-0 mx-5 mt-4 rounded-2xl border border-amber-300/40 bg-amber-300/10 px-4 py-3 flex items-start gap-3 animate-fade-in"
        >
          <div className="w-8 h-8 rounded-full bg-amber-300/15 flex items-center justify-center flex-shrink-0">
            <Clock className="w-4 h-4 text-amber-300" strokeWidth={2} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold text-amber-200 font-display">In-progress timer found</div>
            <div className="text-xs text-ink-300 mt-0.5 leading-relaxed">
              {pendingRestoreAt ? `Saved at ${new Date(pendingRestoreAt).toLocaleTimeString()}. ` : ''}
              Resume tracking from where you left off?
            </div>
            <div className="flex gap-2 mt-2">
              <button
                onClick={() => {
                  setCurrent(pendingRestore);
                  clearCurrentFromIdb().catch(() => {});
                  setPendingRestore(null);
                  setPendingRestoreAt(null);
                }}
                className="text-xs px-3 py-1.5 rounded-lg bg-amber-300/20 text-amber-200 font-semibold active:bg-amber-300/30 transition-colors"
              >
                Resume
              </button>
              <button
                onClick={() => {
                  clearCurrentFromIdb().catch(() => {});
                  setPendingRestore(null);
                  setPendingRestoreAt(null);
                }}
                className="text-xs text-ink-400 hover:text-ink-200 active:text-ink-100 transition-colors px-2 py-1.5"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {manualShareText !== null && <ManualShareSheet title="care summary" text={manualShareText} onClose={() => setManualShareText(null)} />}

      {/* Hidden file input for backup import */}
      {backupError && (
        <div role="alert" className="fixed bottom-20 inset-x-5 z-50 mx-auto max-w-sm rounded-xl border border-red-400/30 bg-red-400/10 px-4 py-3 text-xs text-red-200 animate-fade-in shadow-[0_4px_24px_-8px_rgba(248,113,113,0.3)] flex items-center gap-2">
          <span className="flex-1">{backupError}</span>
          <button onClick={() => setBackupError(null)} className="text-red-300 font-medium">Dismiss</button>
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleImportBackup}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />

      {/* Settings sheet — bottom overlay */}
      {showManual && (
        <ManualContractionSheet
          onClose={() => setShowManual(false)}
          onSave={(start, end) => {
            const next = [...contractions, { id: uid(), start, end, intensity: null, sessionId: activeSessionId, source: 'manual' as const }].sort((a, b) => a.start.localeCompare(b.start));
            if (commitRecording(next)) setShowManual(false);
          }}
        />
      )}

      {showSettings && (
        <SettingsSheet
          bigText={bigText}
          setBigTextState={setBigTextState}
          muteSchedule={muteSchedule}
          setMuteScheduleState={setMuteScheduleState}
          themeVariant={themeVariant}
          setThemeVariant={(v) => {
            setThemeVariant(v);
            try { localStorage.setItem('contraction-tracker:theme', v); } catch { /* ignore */ }
          }}
          hour12={hour12}
          setHour12={(v) => {
            setHour12(v);
            setHour12Preferred(v);
          }}
          handleExportBackup={handleExportBackup}
          handleSendVia={handleSendVia}
          fileInputRef={fileInputRef}
          appVersion={APP_VERSION}
          onClose={() => setShowSettings(false)}
        />
      )}

      {/* Sessions sheet — drops from the Olive wordmark */}
      {showJourney && (
        <JourneySheet
          journey={journey}
          carePlan={carePlan}
          onCarePlanChange={(value) => {
            const normalized = normalizeCarePlan(value);
            if (!setCarePlan(normalized)) {
              toast.error('Could not save your care-team details. Free some storage and try again.');
              return false;
            }
            setCarePlanState(normalized);
            return true;
          }}
          initialView={journeyInitialView}
          onOpenChecklist={() => openJourneyTool('checklist')}
          onOpenExams={() => openJourneyTool('exams')}
          onOpenContacts={() => openJourneyTool('contacts')}
          onJourneyChange={commitJourneyChange}
          onPhaseChange={(nextPhase: JourneyPhase) => {
            const saved = commitJourneyChange(updateJourneyPhase(journey, nextPhase));
            if (saved && nextPhase === 'archived') stopSpeaking();
            return saved;
          }}
          onClose={() => {
            setShowJourney(false);
            requestAnimationFrame(() => { if (journeyReturnFocus.current?.isConnected) journeyReturnFocus.current.focus(); });
          }}
        />
      )}

      {showSessions && !showPeople && (
          <SessionsSheet
            contractions={contractions}
            activeSessionId={activeSessionId}
            runningSessionId={current && !current.end ? current.sessionId : undefined}
            onSessionsChange={setSessions}
            onActiveChange={(id) => {
              undo.dismiss();
              setActiveId(id);
              setTagFilter(null);
              setEditingId(null);
              setTimingDraft(null);
              setShowSessions(false);
            }}
            onClose={() => setShowSessions(false)}
            onViewSession={(s) => {
              setViewingSessionId(s.id);
              setShowSessions(false);
            }}
          />
      )}

      {/* People sheet — closes both sheets when dismissed */}
      {showPeople && (
        <>
          <div
            className="fixed inset-0 z-30"
            onClick={() => {
              setShowPeople(false);
              setShowSessions(false);
            }}
            aria-hidden="true"
          />
          <PeopleSheet onClose={closeJourneyTool} finished={finished} />
        </>
      )}

      {/* Header */}
      <header className="flex-shrink-0 px-5 pt-5 pb-3 flex flex-wrap gap-2 items-center justify-between relative">
        <div className="flex items-center gap-3">
        <h1 aria-label="Olive" className="flex items-center"><BrandWordmark /></h1>
        <button
          onClick={(event) => {
            // Safari touch clicks do not focus buttons automatically. Capture a
            // real opener so the modal can return focus after it closes.
            event.currentTarget.focus();
            setShowSessions((s) => !s);
            setShowSettings(false);
          }}
          className="min-h-11 flex items-center gap-2 active:opacity-70"
          aria-label="Sessions"
          aria-haspopup="dialog"
          aria-expanded={showSessions}
        >
          <span className="text-xs text-ink-200 font-medium">Sessions</span>
          <ChevronDown className="w-3.5 h-3.5 text-ink-400" strokeWidth={2} />
        </button>
        </div>
        <div className="flex items-center gap-0.5">
          {/* Sound on/off */}
          <button
            onClick={handleMuteToggle}
            className={`min-h-11 min-w-11 inline-flex items-center justify-center p-2 rounded-lg transition-colors ${
              muted ? 'text-ink-500 active:text-ink-300' : 'text-ink-300 active:text-rose-300'
            }`}
            aria-label={muted ? 'Sound off — tap to enable' : 'Sound on — tap to mute'}
            title={muted ? 'Sound off' : 'Sound on'}
          >
            {muted ? <VolumeX className="w-4 h-4" strokeWidth={1.75} /> : <Volume2 className="w-4 h-4" strokeWidth={1.75} />}
          </button>
          {/* Settings */}
          <button
            onClick={(event) => {
              event.currentTarget.focus();
              setShowSettings((s) => !s);
            }}
            className="min-h-11 min-w-11 inline-flex items-center justify-center p-2 rounded-lg text-ink-300 active:text-rose-300 active:bg-ink-100/10 transition-colors"
            aria-label="Settings"
            title="Settings"
          >
            <Cog className="w-4 h-4" strokeWidth={1.75} />
          </button>
          {/* Voice is off the labor screen: Web Speech inside Capacitor is unreliable at 3am. */}
        </div>

      </header>

      <main className="flex-1 min-h-0 overflow-y-auto px-5 pb-8 w-full">
        <p className="pt-1 pb-2 text-center text-xs text-ink-300">Session: <span className="font-semibold text-ink-100">{activeSessionName}</span></p>
        {/* Hero CTA */}
        <div className="pt-2 pb-6">
          {!current ? (
            <button
              ref={timerButtonRef}
              onClick={handleStart}
              className="w-full min-h-[200px] rounded-3xl bg-gradient-to-br from-rose-300 via-rose-400 to-rose-500 text-plum-950 active:scale-[0.99] transition-transform duration-150 flex flex-col items-center justify-center px-6 py-8"
            >
              <div className="w-14 h-14 rounded-full bg-plum-950/10 backdrop-blur-sm flex items-center justify-center mb-3">
                <Play className="w-6 h-6" fill="currentColor" strokeWidth={0} />
              </div>
              <div className="font-display text-3xl font-medium tracking-tight leading-none">Start</div>
              <div className="text-xs uppercase tracking-[0.18em] opacity-70 mt-2 font-semibold text-center">
                Tap when it begins
              </div>
            </button>
          ) : (
            <div className="w-full">
              <ActiveTimerControl elapsed={currentElapsed} onStop={handleStop} buttonRef={timerButtonRef} />
              <div className="flex flex-col items-center mt-3">
              <span role="timer" aria-label={`Elapsed contraction time: ${formatDurationSpoken(currentElapsed)}`} className="sr-only">{formatDuration(currentElapsed)}</span>
              <div className="flex items-center gap-2 mb-3">
                <div className="w-2 h-2 rounded-full bg-rose-300 animate-pulse-live" />
                <div className="text-xs uppercase tracking-[0.25em] text-rose-300 font-semibold">
                  <span role="status">In progress</span>
                </div>
                {canUsePip && !pipOpen && (
                  <button
                    onClick={handleEnterPip}
                    className="ml-1 p-1 rounded text-rose-300/60 active:text-rose-300 active:bg-rose-300/10 transition-colors"
                    aria-label="Open floating timer"
                    title="Open floating timer (stays visible while you use other apps)"
                  >
                    <PictureInPicture2 className="w-4 h-4" strokeWidth={1.75} />
                  </button>
                )}
                {canUsePip && pipOpen && (
                  <button
                    onClick={handleEnterPip}
                    className="ml-1 p-1 rounded text-rose-300/60 active:text-rose-300 active:bg-rose-300/10 transition-colors"
                    aria-label="Close floating timer"
                    title="Close floating timer"
                  >
                    <X className="w-4 h-4" strokeWidth={1.75} />
                  </button>
                )}
              </div>
              <div className="text-xs text-ink-300 mt-3 text-center">
                <span>Started at {formatClock(current.start)}</span>
                <details className="mt-1">
                  <summary className="min-h-11 cursor-pointer flex items-center justify-center text-ink-300">Adjust start time</summary>
                <input
                  type="time"
                  step="1"
                  value={current.start ? `${String(new Date(current.start).getHours()).padStart(2,'0')}:${String(new Date(current.start).getMinutes()).padStart(2,'0')}:${String(new Date(current.start).getSeconds()).padStart(2,'0')}` : ''}
                  onChange={(e) => {
                    const changed = withClockTime(current, 'start', e.target.value);
                    if (!changed) { toast.error('Choose a valid start time within the last four hours.'); return; }
                    if (commitRecording(contractions, { ...current, start: changed.start })) {
                      setStartCorrection({ id: current.id, start: current.start });
                    }
                  }}
                  className="bg-transparent text-ink-400 border-none outline-none focus:underline focus:text-rose-300 cursor-pointer"
                  aria-label="Edit start time"
                />
                <div className="flex flex-wrap justify-center gap-2 mt-2">
                  {[10, 30, 60].map((seconds) => <button key={seconds} type="button" className="min-h-11 rounded-xl border border-ink-200/30 px-3 text-sm text-ink-200" onClick={() => {
                    const changed = withStartOffset(current, -seconds);
                    if (!changed) { toast.error('That adjustment would exceed four hours.'); return; }
                    if (commitRecording(contractions, { ...current, start: changed.start })) {
                      setStartCorrection({ id: current.id, start: current.start });
                    }
                  }}>Started {seconds}s earlier</button>)}
                  {startCorrection?.id === current.id && <button type="button" className="min-h-11 px-3 text-sm text-sage-300" onClick={() => { if (commitRecording(contractions, { ...current, start: startCorrection.start })) setStartCorrection(null); }}>Undo start adjustment</button>}
                </div>
                </details>
              </div>
              <div className="text-xs text-sage-300/80 mt-1.5 tracking-wide flex items-center gap-1.5">
                <span className={`w-1.5 h-1.5 rounded-full ${isWakeLockHeld() ? 'bg-sage-300/70' : 'bg-amber-300/70'}`} />
                <span>{isWakeLockHeld() ? 'Screen will stay on' : 'Screen may dim — tap to keep awake'}</span>
              </div>
              </div>
            </div>
          )}
        </div>

        {(!current || carePlan.providerPhone) && <nav aria-label="Care access" className={`grid gap-2 mb-4 ${current ? 'grid-cols-1' : 'grid-cols-2'}`}>
          {carePlan.providerPhone ? <a href={`tel:${carePlan.providerPhone.replace(/[^+\d]/g, '')}`} className="min-h-11 rounded-xl border border-sage-300/40 px-3 py-3 text-sm text-sage-300 text-center break-words">Call {carePlan.providerName || 'care team'}</a> : <button type="button" onClick={(event) => { event.currentTarget.focus(); openJourney('plan'); }} className="min-h-11 rounded-xl border border-ink-200/30 px-3 py-3 text-sm text-ink-200">Set care-team contact</button>}
          {!current && <button type="button" onClick={(event) => { event.currentTarget.focus(); setShowPeople(true); }} className="min-h-11 rounded-xl border border-ink-200/30 px-3 py-3 text-sm text-ink-200">Care contacts</button>}
        </nav>}

      {/* User-configured care-plan reminder */}
      {showAlert && (
        <div className="flex-shrink-0 mb-3 rounded-2xl border border-rose-300/60 bg-rose-300/15 px-4 py-3 flex items-start gap-3 animate-fade-in shadow-[0_4px_24px_-8px_rgba(232,149,122,0.3)]">
          <div className="w-8 h-8 rounded-full bg-rose-300/15 flex items-center justify-center flex-shrink-0">
            <AlertTriangle className="w-4 h-4 text-rose-300" strokeWidth={2} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold text-rose-200 font-display">Saved care-plan reminder</div>
            <div className="text-xs text-ink-300 mt-0.5 leading-relaxed">
              The timing now matches your saved reminder: every {carePlan.intervalMinutes} minutes, lasting at least {carePlan.durationSeconds} seconds, for {carePlan.windowMinutes} minutes. This is not a diagnosis. Follow the plan from {carePlan.providerName || 'your care team'}.
            </div>
            {carePlan.providerPhone && (
              <a
                href={`tel:${carePlan.providerPhone.replace(/[^+\d]/g, '')}`}
                className="mt-2 inline-flex min-h-11 items-center max-w-full whitespace-normal break-words rounded-xl bg-rose-300 px-4 py-2 text-xs font-semibold text-plum-950"
              >
                Call {carePlan.providerName || 'care provider'}
              </a>
            )}
            {remindersPaused && <p role="status" className="mt-2 text-sm text-ink-200">Reminder sounds paused until {new Date(snoozedUntil).toLocaleString()}. The timing summary and care-team call remain available.</p>}
            <button
              onClick={() => pauseReminders(remindersPaused ? 0 : Date.now() + 24 * 60 * 60 * 1000)}
              className="mt-2 min-h-11 px-2 text-sm text-ink-200 active:text-ink-100"
            >
              {remindersPaused ? 'Resume reminder sounds' : 'Pause reminder sounds for 24 hours'}
            </button>
          </div>
        </div>
      )}

      {/* Stale in-progress timer warning.
          If a current contraction is older than 4 hours, it's almost certainly
          a forgotten timer from a previous session. Surface a warning + discard
          option instead of just showing a 4-hour duration on the clock. */}
      {current && !current.end && Date.now() - new Date(current.start).getTime() > 4 * 60 * 60 * 1000 && (
        <div className="flex-shrink-0 mb-3 rounded-2xl border border-amber-300/40 bg-amber-300/10 px-4 py-3 flex items-start gap-3 animate-fade-in">
          <div className="w-8 h-8 rounded-full bg-amber-300/15 flex items-center justify-center flex-shrink-0">
            <AlertTriangle className="w-4 h-4 text-amber-300" strokeWidth={2} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold text-amber-200 font-display">Old timer</div>
            <div className="text-xs text-ink-300 mt-0.5 leading-relaxed">
              This contraction started {formatRelative(new Date(current.start), now)}. Did you forget to stop it?
            </div>
            <button
              onClick={() => commitRecording(contractions, null)}
              className="text-xs bg-amber-300/20 active:bg-amber-300/30 text-amber-200 rounded-lg px-3 py-1.5 font-semibold mt-2.5 transition-colors"
            >
              Discard timer
            </button>
          </div>
        </div>
      )}

      {/* Active labor indicator */}
      {nativeTimerUnavailable && <p role="status" className="mb-3 rounded-xl border border-ink-200/30 p-3 text-xs text-ink-200">{Capacitor.getPlatform() === 'ios' ? 'Olive is still timing. The timer could not appear on your lock screen. Check that Live Activities are allowed for Olive in Settings, then try again when you time your next contraction.' : 'Olive is still timing. The timer notification could not start. Check that notifications are allowed for Olive in Settings, then try again when you time your next contraction.'}</p>}
      {!guidancePaused && <ActiveLaborBanner contractions={sessionContractions} now={now} />}

        {/* "Since last" hero stat — biggest reading on the page during active
            labor, between contractions. Hidden while a contraction is in
            progress (the in-progress card takes that role) and for the
            first few seconds of the very first contraction. */}
        {!current && finished.length > 0 && secondsSinceFinish !== null && (
          <div className="mb-4 rounded-2xl border border-ink-200/30 bg-gradient-to-br from-ink-100/[0.04] to-transparent px-4 py-4 animate-fade-in">
            <div className="flex items-center justify-between">
              <div className="text-xs uppercase tracking-[0.2em] text-ink-400 font-semibold">{hasRecentTiming ? 'Since last ended' : 'Last recorded'}</div>
            </div>
            <div className="font-display text-4xl font-light text-ink-50 tabular-nums mt-1 leading-none">
              {hasRecentTiming ? formatDuration(secondsSinceFinish) : formatRelative(new Date(finished[finished.length - 1].end!), now)}
            </div>
            <div className="text-xs text-ink-500 mt-1.5">
              {finished.length === 1
                ? guidancePaused ? 'First contraction recorded.' : 'First contraction recorded. Tap Start when the next one begins.'
                : `${pluralContraction(finished.length)} logged · started ${formatElapsed(totalLogElapsedSec)} ago`}
            </div>
            {hasRecentTiming && withEndOffset(finished[finished.length - 1], -10) && <div className="flex items-center gap-1.5 mt-3 text-xs text-ink-300">
              <span>Stopped late?</span>
              {[10, 30].filter((sec) => withEndOffset(finished[finished.length - 1], -sec)).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => shortenLast(sec)}
                  disabled={!withEndOffset(finished[finished.length - 1], -sec)}
                  className="px-2 py-1 rounded-full border border-ink-300/30 text-ink-300 disabled:opacity-40"
                >
                  −{sec}s
                </button>
              ))}
            </div>}
          </div>
        )}

        {laborView && finished.length > 0 && <div className="mb-4"><RecentTimingSummary contractions={finished} now={now} /></div>}

        {/* Onboarding — 2 inline hint cards for first-time users */}
        {onboardingStep !== null && finished.length === 0 && !current && !guidancePaused && (
          <Onboarding onDismiss={() => setOnboardingStep(null)} />
        )}

        {/* Friends banner — reduced; now handled by carousel */}
        {/* Hospital bag pill — reduced; now handled by carousel */}

        {!current && (
          <button
            type="button"
            aria-label="Forgot to tap? Add it as a missed contraction"
            onClick={() => setShowManual(true)}
            className="mb-4 inline-flex items-center gap-1.5 text-sm text-ink-400 active:text-rose-300 rounded-full border border-ink-200/30 bg-ink-100/5 px-3 py-1.5 min-h-[44px] transition-colors"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={1.75} />
            Forgot to tap? Add it
          </button>
        )}

        {/* History list */}
        {finished.length > 0 && (
          <div className="mb-4">
            {!laborView && <RecentTimingSummary contractions={finished} now={now} />}
            <HistoryHeader
              onReadSummary={handleReadSummary}
              onShare={handleShare}
              onDownload={handleDownload}
            />

            {/* Tag filter chips — only shown when there are tagged contractions */}
            <TagFilter
              knownTags={knownTags}
              finishedCount={finished.length}
              tagFilter={tagFilter}
              onSetTagFilter={setTagFilter}
            />
            <ul className="space-y-3">
              {[...visibleFinished].reverse().map((c) => {
                const dur = durationSeconds(c, now);
                const chronologicalIndex = finished.findIndex((item) => item.id === c.id);
                const interval = chronologicalIndex > 0 ? intervalSeconds(finished[chronologicalIndex - 1], c) : null;
                const isEditing = editingId === c.id;
                const editable = isEditing && timingDraft?.id === c.id ? timingDraft : c;
                return (
                  <li
                    key={c.id}
                    className="rounded-2xl border border-ink-200/30 bg-gradient-to-br from-ink-100/[0.04] to-transparent px-4 py-5 overflow-hidden"
                  >
                    {isEditing ? (
                      <div className="space-y-2.5 animate-fade-in">
                        <div className="grid grid-cols-2 gap-3">
                          <label className="text-xs text-ink-300">
                            Start time
                            <div className="mt-1 min-h-11 flex items-center">
                              <input
                                type="time"
                                step="1"
                                value={editable.start ? `${String(new Date(editable.start).getHours()).padStart(2,'0')}:${String(new Date(editable.start).getMinutes()).padStart(2,'0')}:${String(new Date(editable.start).getSeconds()).padStart(2,'0')}` : ''}
                                onChange={(e) => {
                                  const changed = withClockTime(editable, 'start', e.target.value);
                                  if (!changed) { toast.error('Start must be before the end, within four hours, and not in the future.'); return; }
                                  setTimingDraft({ ...editable, ...changed });
                                }}
                                className="font-display text-sm font-medium text-ink-50 bg-transparent border-none outline-none focus:underline focus:text-rose-300 w-[6.5rem] pr-0 tabular-nums cursor-pointer"
                                aria-label="Edit start time"
                              />
                            </div>
                          </label>
                          <label className="text-xs text-ink-300">
                            End time
                            <div className="mt-1 min-h-11 flex items-center">
                              <input
                                type="time"
                                step="1"
                                value={editable.end ? `${String(new Date(editable.end).getHours()).padStart(2,'0')}:${String(new Date(editable.end).getMinutes()).padStart(2,'0')}:${String(new Date(editable.end).getSeconds()).padStart(2,'0')}` : ''}
                                onChange={(e) => {
                                  const changed = withClockTime(editable, 'end', e.target.value);
                                  if (!changed) { toast.error('End must be after the start, within four hours, and not in the future.'); return; }
                                  setTimingDraft({ ...editable, ...changed });
                                }}
                                className="font-display text-sm font-medium text-ink-300 bg-transparent border-none outline-none focus:underline focus:text-rose-300 w-[6.5rem] pr-0 tabular-nums cursor-pointer"
                                aria-label="Edit end time"
                              />
                            </div>
                          </label>
                        </div>

                        <div className="flex items-center justify-between">
                          <div className="font-display text-base font-medium">
                            {formatClock(editable.start)} · {formatDuration(durationSeconds(editable, now))}
                          </div>
                        </div>
                        {/* Quick-adjust end time — for when you stopped late */}
                        <div className="flex items-center gap-1.5 text-xs text-ink-500">
                          <span>Stop was late?</span>
                          {[-5, -10, -15, -30].map((sec) => (
                            <button
                              key={sec}
                              disabled={!withEndOffset(editable, sec)}
                              onClick={() => {
                                const target = timingDraft;
                                if (!target || !target.end) return;
                                const changed = withEndOffset(target, sec);
                                if (!changed) { toast.error('That adjustment would create an invalid duration.'); return; }
                                setTimingDraft({ ...target, ...changed });
                              }}
                              className="px-2 py-0.5 rounded-full border border-ink-300/30 text-ink-400 active:bg-rose-300/10 active:text-rose-300 active:border-rose-300/40 transition-colors"
                            >
                              {sec}s
                            </button>
                          ))}
                        </div>
                        <details className="rounded-xl border border-ink-200/20 p-3">
                          <summary className="min-h-11 cursor-pointer text-sm text-ink-200 flex items-center">Optional details</summary>
                          <div className="space-y-3 pt-2">
                        <div className="flex items-center gap-3">
                          <label className="text-sm uppercase tracking-[0.15em] text-ink-400 font-semibold">
                            Intensity
                          </label>
                          <div className="flex gap-1.5 flex-wrap">
                            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                              <button
                                key={n}
                                onClick={() => setIntensityDraft(intensityDraft === String(n) ? '' : String(n))}
                                className={`w-10 h-10 rounded-full text-[13px] font-semibold transition-colors min-w-[40px] min-h-[40px] ${
                                  intensityDraft === String(n)
                                    ? 'bg-rose-300 text-plum-950 ring-2 ring-rose-200 ring-offset-2 ring-offset-plum-950'
                                    : 'bg-ink-100/10 text-ink-300 active:bg-ink-100/20'
                                }`}
                                aria-label={`Intensity ${n}`}
                                aria-pressed={intensityDraft === String(n)}
                                title={intensityDraft === String(n) ? `${n} of 10 — tap to clear` : `Set intensity to ${n}`}
                              >
                                {n}
                              </button>
                            ))}
                          </div>
                        </div>
                        {/* Quick-tag chips — tap to toggle inclusion on this contraction */}
                        <div className="flex flex-wrap gap-1.5">
                          {COMMON_TAGS.map((t) => {
                            const active = tagsDraft.includes(t);
                            return (
                              <button
                                key={t}
                                aria-pressed={active}
                                onClick={() =>
                                  setTagsDraft((cur) =>
                                    active ? cur.filter((x) => x !== t) : [...cur, t],
                                  )
                                }
                                className={`text-sm uppercase tracking-wider px-3 py-2 rounded-full font-semibold transition-colors flex items-center gap-1 ${
                                  active
                                    ? 'bg-rose-300/20 text-rose-200 border border-rose-300/40'
                                    : 'bg-ink-100/5 text-ink-300 border border-ink-200/30 active:bg-ink-100/10'
                                }`}
                              >
                                <Tag className="w-2.5 h-2.5" />
                                {t}
                              </button>
                            );
                          })}
                          {tagsDraft
                            .filter((t) => !COMMON_TAGS.includes(t as (typeof COMMON_TAGS)[number]))
                            .map((t) => (
                              <button
                                key={t}
                                onClick={() => setTagsDraft((cur) => cur.filter((x) => x !== t))}
                                className="text-xs uppercase tracking-wider px-2.5 py-1.5 rounded-full font-semibold bg-rose-300/20 text-rose-200 border border-rose-300/40 transition-colors flex items-center gap-1"
                              >
                                <Tag className="w-2.5 h-2.5" />
                                {t}
                              </button>
                            ))}
                        </div>
                        {/* Pain location picker */}
                        <PainLocationPicker
                          selected={painLocationsDraft}
                          onChange={setPainLocationsDraft}
                        />
                        <input
                          type="text"
                          aria-label="Note (optional)"
                          placeholder="Note (optional)"
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          className="w-full bg-ink-100/5 border border-ink-200/30 rounded-xl px-3 py-2 text-base text-ink-50 placeholder-ink-400 focus:outline-none focus:border-rose-300/50"
                        />
                          </div>
                        </details>
                        <div className="flex gap-2">
                          <button
                            onClick={handleSaveEdit}
                            className="flex-1 bg-rose-300 active:bg-rose-400 text-plum-950 rounded-xl py-2.5 text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors"
                          >
                            <Check className="w-4 h-4" strokeWidth={2.5} />
                            Save
                          </button>
                          <button
                            onClick={handleCancelEdit}
                            className="flex-1 bg-ink-100/5 border border-ink-200/30 active:bg-ink-100/10 text-ink-200 rounded-xl py-2.5 text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors"
                          >
                            <X className="w-4 h-4" strokeWidth={2.5} />
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-baseline gap-2 flex-wrap">
                            {c.source === 'manual' && <span className="text-xs text-ink-300">Manual</span>}
                            <span className="text-sm text-ink-200 tabular-nums">{formatClock(c.start)} – {formatClock(c.end!)}</span>
                            <span className="text-sm text-ink-300">Duration <strong className="font-display text-xl font-medium text-rose-300 tabular-nums">{formatDuration(dur)}</strong></span>
                          </div>
                          <div className="text-xs text-ink-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                            {c.intensity ? (
                              <span>intensity {c.intensity}/10</span>
                            ) : null}
                            {interval !== null && (
                              <span>Spacing {formatDuration(interval)} · start to start</span>
                            )}
                            {c.note && <span className="truncate">— {c.note}</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-0.5 ml-2">
                          <button
                            onClick={() => {
                              setEditingId(c.id);
                              setTimingDraft({ ...c });
                              setIntensityDraft(c.intensity?.toString() ?? '');
                              setNoteDraft(c.note ?? '');
                              setTagsDraft(c.tags ?? []);
                              setPainLocationsDraft(c.painLocations ?? []);
                            }}
                            className="min-w-11 min-h-11 p-2 text-ink-300 active:text-rose-300 transition-colors"
                            aria-label="Edit"
                          >
                            <Pencil className="w-4 h-4" strokeWidth={1.5} />
                          </button>
                          <button
                            onClick={() => handleDelete(c.id)}
                            className="min-w-11 min-h-11 p-2 text-ink-300 active:text-rose-300 transition-colors"
                            aria-label="Delete"
                          >
                            <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {/* Empty state */}
        {finished.length === 0 && !current && onboardingStep === null && !guidancePaused && (
          <div className="text-center pt-4 pb-2 animate-fade-in">
            <div>
              <div className="font-display text-2xl font-light text-ink-200 tracking-tight">
                When you're ready.
              </div>
              <p className="text-sm text-ink-400 mt-2 leading-relaxed max-w-xs mx-auto">
                Tap the big button when a contraction begins.
              </p>
            </div>
            {/* Pre-open the floating timer so it stays visible while using
                other apps during labor. One tap, then forget about it. */}
            {canUsePip && !pipOpen && (
              <button
                onClick={handleEnterPip}
                className="mt-4 inline-flex items-center gap-1.5 text-sm text-ink-400 active:text-rose-300 border border-ink-200/20 rounded-full px-3 py-1.5 min-h-[44px] transition-colors"
              >
                <PictureInPicture2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                Open floating timer
              </button>
            )}
            {!canUsePip && (
              <p className="mt-2 text-xs text-ink-500 text-center">
                While timing, Olive tries to keep the screen awake.
              </p>
            )}
            {canUsePip && pipOpen && (
              <button
                onClick={handleEnterPip}
                className="mt-4 inline-flex items-center gap-1.5 text-sm text-rose-300 border border-rose-300/30 rounded-full px-3 py-1.5 min-h-[44px] transition-colors"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.75} />
                Close floating timer
              </button>
            )}
          </div>
        )}


        {/* Checklist sheet (hospital bag) — opens from the header Briefcase icon */}


        {showChecklist && (
          <ChecklistSheet sessionId={activeSessionId} onClose={closeJourneyTool} />
        )}

        {/* Hospital sheet (cervical exams) — opens from the Stethoscope icon */}
        {showHospital && (
          <HospitalSheet sessionId={activeSessionId} onClose={closeJourneyTool} />
        )}

        {/* View-session modal — read-only view of an ended session */}
        {viewingSessionId && (() => {
          const sess = sessions.find((s) => s.id === viewingSessionId);
          if (!sess) return null;
          return (
            <ViewSessionModal
              session={sess}
              contractions={contractionsInSession(contractions, viewingSessionId)}
              onClose={() => setViewingSessionId(null)}
            />
          );
        })()}

        {/* Global toast host — renders any active toast from the
            toast store. Mounted last so it sits above other fixed
            elements (Undo, DataRestored, QuotaExceeded). */}
        <ToastHost />
      </main>
      <nav aria-label="Care tools" className="shrink-0 px-5 py-2 border-t border-ink-200/25 bg-plum-950">
        <button type="button" ref={journeyOpenerRef} onClick={(event) => { event.currentTarget.focus(); openJourney(); }} aria-label="Open birth journey" className="w-full min-h-11 rounded-xl border border-ink-200/30 px-4 py-2 text-sm text-ink-200">Birth journey</button>
      </nav>
      {/* Undo toast — in a reserved footer so it never covers the timing summary. */}
      {undo.pending && (
        <div
          className="shrink-0 flex justify-center px-4 py-2 border-t border-ink-200/25 bg-plum-950"
          role="status"
          aria-label="Recent action"
          aria-live="polite"
        >
          <div className="w-full flex items-center gap-3 max-w-sm">
            <span className="text-sm text-ink-100 flex-1">{undo.pending.label}</span>
            <button
              onClick={handleUndo}
              className="min-h-11 min-w-11 text-sm text-rose-300 active:text-rose-200 font-semibold flex items-center gap-1 px-2 py-1 rounded-lg active:bg-rose-300/10"
            >
              <Undo2 className="w-4 h-4" />
              Undo
            </button>
            <button
              onClick={undo.dismiss}
              className="min-h-11 min-w-11 flex items-center justify-center p-1 text-ink-400 active:text-ink-200"
              aria-label="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

    </div>
  );
}

function RecentTimingSummary({ contractions, now }: { contractions: Contraction[]; now: number }) {
  const summary = summarizeRecentContractions(contractions, now);
  return <section aria-label="Recent timing" className="mb-4 rounded-2xl border border-sage-300/25 bg-sage-300/5 px-4 py-4">
    <h2 className="text-sm font-semibold text-ink-200">Last hour</h2>
    <p className="text-xs text-ink-300 mt-1">{summary.count} completed · selected session</p>
    {summary.count > 0 && <dl className="grid grid-cols-2 gap-3 mt-3">
      <div><dt className="text-xs text-ink-300">Average duration</dt><dd className="text-xl font-display text-rose-300 mt-1">{formatDuration(summary.averageDuration!)}</dd></div>
      <div><dt className="text-xs text-ink-300">Between starts</dt><dd className="text-xl font-display text-sage-300 mt-1">{summary.averageSpacing === null ? '—' : formatDuration(summary.averageSpacing)}</dd></div>
    </dl>}
    <p className="text-xs text-ink-300 mt-3">Time between the start of one contraction and the next.{summary.count === 1 ? ' Add another contraction to see spacing.' : ''}</p>
  </section>;
}
