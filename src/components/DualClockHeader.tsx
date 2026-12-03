import React from 'react';
import { TehranClockSnapshot } from '../utils/time';
import { Clock } from 'lucide-react';

interface DualClockHeaderProps {
  clock: TehranClockSnapshot;
}

export const DualClockHeader: React.FC<DualClockHeaderProps> = ({ clock }) => {
  return (
    <div
      className="flex items-center gap-2.5 bg-slate-50 border border-slate-200/90 rounded-lg px-3.5 py-1.5 text-xs"
      aria-label="ساعت ایران"
      title={`Asia/Tehran — ${clock.tehranDateShortEn}`}
    >
      <Clock className="w-3.5 h-3.5 text-teal-700 shrink-0" aria-hidden="true" />
      <div className="leading-tight">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap">ساعت ایران</span>
          <span className="font-mono tabular-nums font-semibold text-slate-900 ltr-text">
            {clock.tehranTime}
          </span>
        </div>
        <div className="text-[10px] text-slate-500 whitespace-nowrap hidden sm:block">
          {clock.tehranDateFa}
        </div>
      </div>
    </div>
  );
};
