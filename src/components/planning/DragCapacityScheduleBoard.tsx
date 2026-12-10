import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  GripVertical,
  RefreshCw,
  Undo2,
} from 'lucide-react';
import { formatToJalali } from '../../utils/jalali';
import { toPersianDigits } from '../../utils/formatters';
import { FioriMessageStrip } from '../fiori/ui/FioriMessageStrip';
import { FioriDialog } from '../fiori/ui/FioriDialog';

export interface SchedulableMoCard {
  id: string;
  moNumber: string;
  partCode: string;
  partName: string;
  machineId: string;
  scheduledDate: string; // YYYY-MM-DD
  quantity: number;
  requiredHours: number;
  priority: 'URGENT' | 'HIGH' | 'NORMAL' | 'LOW';
}

export interface ScheduleMachineRow {
  id: string;
  code: string;
  name: string;
  dailyCapacityHours: number;
}

export interface DragCapacityScheduleBoardProps {
  machines: ScheduleMachineRow[];
  initialCards: SchedulableMoCard[];
  horizonDays?: number;
  onPersistMove?: (move: {
    moId: string;
    moNumber: string;
    fromMachineId: string;
    toMachineId: string;
    fromDate: string;
    toDate: string;
    reason: string;
  }) => Promise<void>;
}

function buildHorizonDates(days: number): string[] {
  const out: string[] = [];
  const base = new Date();
  for (let i = 0; i < days; i++) {
    const d = new Date(base.getTime() + i * 24 * 3600 * 1000);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/**
 * UX-8: Interactive Drag-and-Drop Capacity Scheduling Board (Daily/Weekly CRP Horizon).
 * - Drag MO cards across machine × day cells
 * - Live >100% overload indicator during hover/drag
 * - Esc cancels drag cleanly
 * - Records move reason & user into SystemAuditLog via backend endpoint
 */
export const DragCapacityScheduleBoard: React.FC<DragCapacityScheduleBoardProps> = ({
  machines,
  initialCards,
  horizonDays = 7,
  onPersistMove,
}) => {
  const [cards, setCards] = useState<SchedulableMoCard[]>(initialCards);
  const [draggingCardId, setDraggingCardId] = useState<string | null>(null);
  const [hoverTarget, setHoverTarget] = useState<{ machineId: string; date: string } | null>(null);
  const [pendingMove, setPendingMove] = useState<{
    card: SchedulableMoCard;
    toMachineId: string;
    toDate: string;
  } | null>(null);
  const [moveReason, setMoveReason] = useState('رفع گلوگاه و توازن بار ایستگاه');
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(
    null
  );
  const [lastUndoSnapshot, setLastUndoSnapshot] = useState<SchedulableMoCard[] | null>(null);

  useEffect(() => {
    setCards(initialCards);
  }, [initialCards]);

  // Cancel active drag cleanly on Escape
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDraggingCardId(null);
        setHoverTarget(null);
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, []);

  const dates = useMemo(() => buildHorizonDates(horizonDays), [horizonDays]);
  const draggingCard = useMemo(
    () => cards.find(c => c.id === draggingCardId) || null,
    [cards, draggingCardId]
  );

  // Compute live utilization % per machine×day (including speculative hover card!)
  const cellLoads = useMemo(() => {
    const map = new Map<string, { hours: number; pct: number; overloaded: boolean }>();
    for (const m of machines) {
      const cap = Math.max(1, m.dailyCapacityHours || 16);
      for (const date of dates) {
        let hours = 0;
        for (const c of cards) {
          if (draggingCard && hoverTarget && c.id === draggingCard.id) {
            if (hoverTarget.machineId === m.id && hoverTarget.date === date) {
              hours += c.requiredHours;
            }
            continue;
          }
          if (c.machineId === m.id && c.scheduledDate === date) {
            hours += c.requiredHours;
          }
        }
        const pct = Math.round((hours / cap) * 100);
        map.set(`${m.id}::${date}`, { hours: Math.round(hours * 10) / 10, pct, overloaded: pct > 100 });
      }
    }
    return map;
  }, [machines, dates, cards, draggingCard, hoverTarget]);

  const overloadedCellCount = useMemo(
    () => Array.from(cellLoads.values()).filter(v => v.overloaded).length,
    [cellLoads]
  );

  const handleConfirmMove = async () => {
    if (!pendingMove) return;
    const { card, toMachineId, toDate } = pendingMove;
    const reason = moveReason.trim() || 'باززمان‌بندی ظرفیت روی بورد درگ';
    setSaving(true);
    setStatusMessage(null);
    const snapshot = [...cards];
    const updated = cards.map(c =>
      c.id === card.id ? { ...c, machineId: toMachineId, scheduledDate: toDate } : c
    );
    setCards(updated);
    setLastUndoSnapshot(snapshot);

    try {
      if (onPersistMove) {
        await onPersistMove({
          moId: card.id,
          moNumber: card.moNumber,
          fromMachineId: card.machineId,
          toMachineId,
          fromDate: card.scheduledDate,
          toDate,
          reason,
        });
      } else {
        await fetch('/api/planning-control/schedule-board/move', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            moId: card.id,
            moNumber: card.moNumber,
            fromMachineId: card.machineId,
            toMachineId,
            fromDate: card.scheduledDate,
            toDate,
            reason,
          }),
        });
      }
      setStatusMessage({
        tone: 'success',
        text: `دستور ساخت ${card.moNumber} جابه‌جا شد و در لاگ ممیزی (SystemAuditLog) ثبت گردید.`,
      });
      setPendingMove(null);
    } catch (err: any) {
      setCards(snapshot);
      setStatusMessage({
        tone: 'error',
        text: err?.message || 'خطا در ذخیره جابه‌جایی زمان‌بندی',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleUndoLast = () => {
    if (!lastUndoSnapshot) return;
    setCards(lastUndoSnapshot);
    setLastUndoSnapshot(null);
    setStatusMessage({ tone: 'success', text: 'آخرین جابه‌جایی زمان‌بندی بازگردانی شد.' });
  };

  return (
    <div dir="rtl" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <Calendar className="w-4 h-4 text-[var(--fiori-brand)]" />
          <span className="font-semibold text-[var(--fiori-text-primary)]">
            بورد تعاملی زمان‌بندی ظرفیت (افق {toPersianDigits(horizonDays)} روزه)
          </span>
          <span className="text-[11px] text-[var(--fiori-text-secondary)]">
            — کارت MO را بکشید و رها کنید؛ کلید <kbd className="px-1 py-0.5 rounded bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] font-mono text-[10px]">Esc</kbd> درگ را لغو می‌کند.
          </span>
        </div>

        <div className="flex items-center gap-2">
          {overloadedCellCount > 0 ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] text-[11px] font-semibold">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>{toPersianDigits(overloadedCellCount)} ایستگاه-روز دارای اضافه‌بار (&gt;۱۰۰٪)</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] text-[11px] font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>ظرفیت کل سالن متوازن است</span>
            </span>
          )}

          {lastUndoSnapshot && (
            <button
              type="button"
              onClick={handleUndoLast}
              className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
            >
              <Undo2 className="w-3 h-3" />
              <span>بازگردانی آخرین جابه‌جایی</span>
            </button>
          )}
        </div>
      </div>

      {statusMessage && (
        <FioriMessageStrip
          tone={statusMessage.tone === 'success' ? 'success' : 'error'}
          onClose={() => setStatusMessage(null)}
        >
          {statusMessage.text}
        </FioriMessageStrip>
      )}

      <div className="overflow-x-auto bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)]">
        <table className="w-full text-right text-xs border-collapse">
          <thead className="bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)]">
            <tr>
              <th className="p-2.5 w-48 sticky right-0 z-10 bg-[var(--fiori-bg-subtle)] border-l border-[var(--fiori-border-default)]">
                ایستگاه / دستگاه
              </th>
              {dates.map(date => (
                <th key={date} className="p-2 text-center min-w-[140px] border-l border-[var(--fiori-border-subtle)]">
                  <div className="font-semibold text-[var(--fiori-text-primary)]">
                    {formatToJalali(date)}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
            {machines.map(machine => (
              <tr key={machine.id}>
                <td className="p-2.5 sticky right-0 z-[5] bg-[var(--fiori-bg-surface)] border-l border-[var(--fiori-border-default)] align-top">
                  <div className="font-semibold text-[var(--fiori-text-primary)]">{machine.name}</div>
                  <div className="text-[10px] text-[var(--fiori-text-secondary)] flex items-center justify-between mt-0.5">
                    <span className="fiori-ltr-code font-mono">{machine.code}</span>
                    <span>ظرفیت: {toPersianDigits(machine.dailyCapacityHours)} ساعت</span>
                  </div>
                </td>
                {dates.map(date => {
                  const key = `${machine.id}::${date}`;
                  const load = cellLoads.get(key) || { hours: 0, pct: 0, overloaded: false };
                  const cellCards = cards.filter(
                    c => c.machineId === machine.id && c.scheduledDate === date
                  );
                  const isHovered =
                    hoverTarget?.machineId === machine.id && hoverTarget?.date === date;

                  return (
                    <td
                      key={key}
                      onDragOver={e => {
                        e.preventDefault();
                        if (!isHovered) setHoverTarget({ machineId: machine.id, date });
                      }}
                      onDragLeave={() => {
                        if (isHovered) setHoverTarget(null);
                      }}
                      onDrop={e => {
                        e.preventDefault();
                        const droppedId = e.dataTransfer.getData('text/plain') || draggingCardId;
                        const targetCard = cards.find(c => c.id === droppedId);
                        setDraggingCardId(null);
                        setHoverTarget(null);
                        if (
                          targetCard &&
                          (targetCard.machineId !== machine.id || targetCard.scheduledDate !== date)
                        ) {
                          setPendingMove({ card: targetCard, toMachineId: machine.id, toDate: date });
                        }
                      }}
                      className={`p-1.5 align-top border-l border-[var(--fiori-border-subtle)] transition-colors ${
                        load.overloaded
                          ? 'bg-[var(--fiori-negative-bg)]/55'
                          : isHovered
                            ? 'bg-[var(--fiori-brand-bg)]/50'
                            : ''
                      }`}
                    >
                      {/* Live capacity progress bar */}
                      <div className="mb-1.5">
                        <div className="flex items-center justify-between text-[10px] mb-0.5">
                          <span className="font-mono text-[var(--fiori-text-secondary)]">
                            {toPersianDigits(load.hours)}h
                          </span>
                          <span
                            className={`font-mono font-bold ${
                              load.overloaded
                                ? 'text-[var(--fiori-negative)]'
                                : load.pct >= 80
                                  ? 'text-[var(--fiori-critical)]'
                                  : 'text-[var(--fiori-positive)]'
                            }`}
                          >
                            {toPersianDigits(load.pct)}٪
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-[var(--fiori-bg-hover)] overflow-hidden">
                          <div
                            className={`h-full transition-all ${
                              load.overloaded
                                ? 'bg-[var(--fiori-negative)]'
                                : load.pct >= 80
                                  ? 'bg-[var(--fiori-critical)]'
                                  : 'bg-[var(--fiori-brand)]'
                            }`}
                            style={{ width: `${Math.min(100, load.pct)}%` }}
                          />
                        </div>
                      </div>

                      <div className="space-y-1 min-h-[42px]">
                        {cellCards.map(card => (
                          <div
                            key={card.id}
                            draggable
                            onDragStart={e => {
                              e.dataTransfer.setData('text/plain', card.id);
                              setDraggingCardId(card.id);
                            }}
                            onDragEnd={() => {
                              setDraggingCardId(null);
                              setHoverTarget(null);
                            }}
                            className={`p-1.5 rounded-[var(--fiori-radius-sm)] border bg-[var(--fiori-bg-surface)] shadow-xs cursor-grab active:cursor-grabbing text-[11px] select-none ${
                              card.priority === 'URGENT'
                                ? 'border-r-2 border-r-[var(--fiori-negative)] border-[var(--fiori-border-default)]'
                                : 'border-r-2 border-r-[var(--fiori-brand)] border-[var(--fiori-border-default)]'
                            } ${draggingCardId === card.id ? 'opacity-45' : 'hover:border-[var(--fiori-brand)]'}`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="fiori-ltr-code font-mono font-semibold text-[10px] text-[var(--fiori-brand)]">
                                {card.moNumber}
                              </span>
                              <GripVertical className="w-3 h-3 text-[var(--fiori-text-muted)] shrink-0" />
                            </div>
                            <div className="truncate text-[10px] text-[var(--fiori-text-primary)] mt-0.5">
                              {card.partName}
                            </div>
                            <div className="flex items-center justify-between text-[10px] text-[var(--fiori-text-secondary)] mt-0.5 font-mono">
                              <span>{toPersianDigits(card.quantity)} عدد</span>
                              <span>{toPersianDigits(card.requiredHours)}h</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Audit Reason Dialog before committing drag move */}
      <FioriDialog
        isOpen={Boolean(pendingMove)}
        onClose={() => setPendingMove(null)}
        title="ثبت جابه‌جایی زمان‌بندی و دلیل در لاگ ممیزی"
        size="sm"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <button
              type="button"
              onClick={() => setPendingMove(null)}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleConfirmMove}
              className="sap-btn-emphasized px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              {saving && <RefreshCw className="w-3 h-3 animate-spin" />}
              <span>تایید و ثبت در برنامه</span>
            </button>
          </div>
        }
      >
        {pendingMove && (
          <div dir="rtl" className="space-y-3 text-xs">
            <div className="p-2.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] space-y-1">
              <div>
                دستور ساخت:{' '}
                <strong className="fiori-ltr-code font-mono">{pendingMove.card.moNumber}</strong>
              </div>
              <div>
                انتقال به تاریخ: <strong>{formatToJalali(pendingMove.toDate)}</strong>
              </div>
            </div>
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)]">
                دلیل جابه‌جایی (ثبت در SystemAuditLog)
              </label>
              <input
                type="text"
                value={moveReason}
                onChange={e => setMoveReason(e.target.value)}
                className="fiori-input w-full px-2.5 py-1.5 text-xs"
                placeholder="علت جابه‌جایی دستور کار..."
              />
            </div>
          </div>
        )}
      </FioriDialog>
    </div>
  );
};
