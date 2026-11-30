import { useState } from 'react';
import { Check, Tag, X } from 'lucide-react';
import {
  COMMON_TAGS,
  durationSeconds,
  formatClock,
  formatDuration,
  type Contraction,
} from '../lib/contractions';
import { withClockTime, withEndOffset } from '../lib/contractionTime';
import { toast } from '../lib/toast';
import PainLocationPicker from './PainLocationPicker';

type Props = {
  contraction: Contraction;
  now: number;
  /** Persist the edited record. Return false to keep the form open with its drafts. */
  onSave: (updated: Contraction) => boolean;
  onCancel: () => void;
};

function clockValue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

/** Inline edit form for one recorded contraction. Owns its draft values. */
export default function ContractionEditForm({ contraction, now, onSave, onCancel }: Props) {
  const [timingDraft, setTimingDraft] = useState<Contraction>(() => ({ ...contraction }));
  const [intensityDraft, setIntensityDraft] = useState(() => contraction.intensity?.toString() ?? '');
  const [noteDraft, setNoteDraft] = useState(() => contraction.note ?? '');
  const [tagsDraft, setTagsDraft] = useState<string[]>(() => contraction.tags ?? []);
  const [painLocationsDraft, setPainLocationsDraft] = useState<string[]>(() => contraction.painLocations ?? []);

  const handleSave = () => {
    // Number('abc') is NaN and Math.max(1, NaN) is NaN; gate the parse so a
    // bad value never reaches storage.
    const n = Number(intensityDraft);
    const intensity = intensityDraft && Number.isFinite(n) ? Math.max(1, Math.min(10, n)) : null;
    const note = noteDraft.trim();
    const cleanTags = Array.from(new Set(tagsDraft.filter(Boolean)));
    onSave({
      ...contraction,
      start: timingDraft.start,
      end: timingDraft.end,
      intensity,
      note: note || undefined,
      tags: cleanTags.length ? cleanTags : undefined,
      painLocations: painLocationsDraft.length ? painLocationsDraft : undefined,
    });
  };

  const editable = timingDraft;
  return (
    <div className="space-y-2.5 animate-fade-in">
      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs text-ink-300">
          Start time
          <div className="mt-1 min-h-11 flex items-center">
            <input
              type="time"
              step="1"
              value={clockValue(editable.start)}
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
              value={clockValue(editable.end)}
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
              if (!timingDraft.end) return;
              const changed = withEndOffset(timingDraft, sec);
              if (!changed) { toast.error('That adjustment would create an invalid duration.'); return; }
              setTimingDraft({ ...timingDraft, ...changed });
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
          onClick={handleSave}
          className="flex-1 bg-rose-300 active:bg-rose-400 text-plum-950 rounded-xl py-2.5 text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors"
        >
          <Check className="w-4 h-4" strokeWidth={2.5} />
          Save
        </button>
        <button
          onClick={onCancel}
          className="flex-1 bg-ink-100/5 border border-ink-200/30 active:bg-ink-100/10 text-ink-200 rounded-xl py-2.5 text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors"
        >
          <X className="w-4 h-4" strokeWidth={2.5} />
          Cancel
        </button>
      </div>
    </div>
  );
}
