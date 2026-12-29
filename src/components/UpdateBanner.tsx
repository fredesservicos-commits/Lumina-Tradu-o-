import React, { useEffect, useState } from 'react';
import { RefreshCcw } from 'lucide-react';
import {
  isUpdateReady,
  subscribeToUpdate,
  applyUpdateOnce,
  clearReloadGuard,
  SW_RELOAD_GUARD_KEY,
} from '../lib/swUpdate';

const UpdateBanner: React.FC = () => {
  const [needRefresh, setNeedRefresh] = useState(isUpdateReady());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    return subscribeToUpdate(setNeedRefresh);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (!isUpdateReady()) {
        clearReloadGuard();
      }
    }, 8000);
    return () => window.clearTimeout(timer);
  }, []);

  if (!needRefresh) return null;

  const handleUpdate = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const reloaded = await applyUpdateOnce();
      if (!reloaded) {
        // A reload already happened for this update; do not loop.
        sessionStorage.removeItem(SW_RELOAD_GUARD_KEY);
        setNeedRefresh(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] w-[calc(100%-2rem)] max-w-md"
    >
      <div className="glass-panel rounded-2xl px-5 py-4 flex items-center gap-4 border border-primary/30 shadow-2xl shadow-primary/20 backdrop-blur-3xl">
        <RefreshCcw className={`w-5 h-5 text-primary shrink-0 ${busy ? 'animate-spin' : ''}`} />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-black text-white uppercase tracking-widest">Nova versão disponível</p>
          <p className="text-[10px] text-slate-400 font-medium mt-0.5">Clique para atualizar o app.</p>
        </div>
        <button
          type="button"
          onClick={handleUpdate}
          disabled={busy}
          className="shrink-0 bg-primary hover:bg-primary/90 text-white font-black text-[10px] uppercase tracking-widest px-4 py-2 rounded-xl transition-all disabled:opacity-60"
        >
          {busy ? 'Atualizando...' : 'Atualizar'}
        </button>
      </div>
    </div>
  );
};

export default UpdateBanner;
