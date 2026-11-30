import { Pencil, Trash2 } from 'lucide-react';
import { formatClock, formatDuration, type Contraction } from '../lib/contractions';

type Props = {
  contraction: Contraction;
  durationSeconds: number;
  /** Seconds from the previous contraction's start, or null for the first one. */
  intervalSeconds: number | null;
  onEdit: () => void;
  onDelete: () => void;
};

/** Read-only summary of one recorded contraction in the history list. */
export default function ContractionRow({ contraction: c, durationSeconds, intervalSeconds, onEdit, onDelete }: Props) {
  return (
    <div className="flex items-center justify-between">
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-2 flex-wrap">
          {c.source === 'manual' && <span className="text-xs text-ink-300">Manual</span>}
          <span className="text-sm text-ink-200 tabular-nums">{formatClock(c.start)} – {formatClock(c.end!)}</span>
          <span className="text-sm text-ink-300">Duration <strong className="font-display text-xl font-medium text-rose-300 tabular-nums">{formatDuration(durationSeconds)}</strong></span>
        </div>
        <div className="text-xs text-ink-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
          {c.intensity ? (
            <span>intensity {c.intensity}/10</span>
          ) : null}
          {intervalSeconds !== null && (
            <span>Spacing {formatDuration(intervalSeconds)} · start to start</span>
          )}
          {c.note && <span className="truncate">— {c.note}</span>}
        </div>
      </div>
      <div className="flex items-center gap-0.5 ml-2">
        <button
          onClick={onEdit}
          className="min-w-11 min-h-11 p-2 text-ink-300 active:text-rose-300 transition-colors"
          aria-label="Edit"
        >
          <Pencil className="w-4 h-4" strokeWidth={1.5} />
        </button>
        <button
          onClick={onDelete}
          className="min-w-11 min-h-11 p-2 text-ink-300 active:text-rose-300 transition-colors"
          aria-label="Delete"
        >
          <Trash2 className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}
