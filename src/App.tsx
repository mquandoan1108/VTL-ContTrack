import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  FleetGroupId,
  FleetStatusResponse,
  VehicleActivityState,
} from './types/fleet';
import { TopBar, type AppView } from './components/TopBar';
import { FleetSidebar } from './components/FleetSidebar';
import { FleetMap } from './components/FleetMap';
import { VehicleDetailDrawer } from './components/VehicleDetailDrawer';
import { FleetTableView } from './components/FleetTableView';
import { RouteHistoryView } from './components/RouteHistoryView';
import { PortalSettingsView } from './components/PortalSettingsView';
import { fetchFleetStatus, syncFleet } from './services/fleetApi';

const SYNC_INTERVAL_SEC = 30;

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('map');
  const [fleet, setFleet] = useState<FleetStatusResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [countdownSec, setCountdownSec] = useState(SYNC_INTERVAL_SEC);

  // Map & Floating Panel filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGroup, setSelectedGroup] = useState<FleetGroupId | 'all'>('all');
  const [selectedActivity, setSelectedActivity] = useState<VehicleActivityState | 'all'>('all');
  const [selectedBks, setSelectedBks] = useState<string | null>(null);
  const [historyTargetBks, setHistoryTargetBks] = useState<string | null>(null);
  const [isPanelOpen, setIsPanelOpen] = useState(true);
  const [isDesktopViewport, setIsDesktopViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );

  useEffect(() => {
    const onResize = () => {
      setIsDesktopViewport(window.innerWidth >= 1024);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const loadInitialStatus = useCallback(async () => {
    setIsLoading(true);
    setErrorBanner(null);
    try {
      const data = await fetchFleetStatus();
      setFleet(data);
    } catch (err: any) {
      setErrorBanner(err?.message || 'Lỗi kết nối máy chủ điều phối.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const triggerSync = useCallback(async () => {
    setIsSyncing(true);
    setErrorBanner(null);
    try {
      const data = await syncFleet();
      setFleet(data);
      setCountdownSec(SYNC_INTERVAL_SEC);
    } catch (err: any) {
      setErrorBanner(err?.message || 'Lỗi đồng bộ dữ liệu thời gian thực.');
    } finally {
      setIsSyncing(false);
    }
  }, []);

  useEffect(() => {
    loadInitialStatus();
  }, [loadInitialStatus]);

  // 30-second automatic real-time sync loop
  useEffect(() => {
    const timer = setInterval(() => {
      setCountdownSec((prev) => {
        if (prev <= 1) {
          triggerSync();
          return SYNC_INTERVAL_SEC;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [triggerSync]);

  const vehicles = fleet?.vehicles ?? [];
  const accounts = fleet?.accounts ?? [];
  const selectedVehicle = vehicles.find((v) => v.bks === selectedBks) ?? null;

  const filteredVehicles = useMemo(
    () =>
      vehicles.filter((v) => {
        if (selectedGroup !== 'all' && v.groupId !== selectedGroup) return false;
        if (selectedActivity !== 'all') {
          if (selectedActivity === 'stopped') {
            if (v.activity !== 'stopped' && v.activity !== 'idle') return false;
          } else if (v.activity !== selectedActivity) {
            return false;
          }
        }
        const q = searchQuery.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (q && !v.bks.includes(q)) return false;
        return true;
      }),
    [vehicles, selectedGroup, selectedActivity, searchQuery],
  );

  const mapFitPadding = useMemo(() => {
    if (!isDesktopViewport) {
      return { top: 80, right: 24, bottom: 80, left: 24 };
    }
    return {
      top: 56,
      bottom: 72,
      left: isPanelOpen ? 395 : 56,
      right: selectedVehicle ? 390 : 88,
    };
  }, [isDesktopViewport, isPanelOpen, selectedVehicle]);

  const handleOpenHistoryFor = (bks: string) => {
    setHistoryTargetBks(bks);
    setActiveView('history');
  };

  const handleShowOnMap = (bks: string) => {
    setSelectedBks(bks);
    setActiveView('map');
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[#faf8f8] text-stone-900 overflow-hidden">
      <TopBar
        activeView={activeView}
        onSelectView={setActiveView}
        onSyncNow={triggerSync}
        isSyncing={isSyncing}
        countdownSec={countdownSec}
      />

      {errorBanner && (
        <div
          role="alert"
          className="bg-[#FDF2F4] border-b border-[#EED0D6] px-4 py-2 text-xs text-[#7D1128] flex items-center justify-between gap-3 shrink-0"
        >
          <span>{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="px-2 py-0.5 rounded text-[#7D1128] hover:bg-[#F9E4E8] underline font-medium transition-colors duration-150 cursor-pointer"
          >
            Đóng
          </button>
        </div>
      )}

      <main className="flex-1 min-h-0 overflow-hidden">
        {activeView === 'map' && (
          <div className="relative h-full w-full min-h-0 overflow-hidden">
            <FleetMap
              vehicles={filteredVehicles}
              accounts={accounts}
              selectedBks={selectedBks}
              onSelectVehicle={(bks) => setSelectedBks(bks)}
              legendOffsetLeftClass={isPanelOpen ? 'lg:left-[408px] left-3' : 'left-3'}
              fitPadding={mapFitPadding}
            />

            <FleetSidebar
              vehicles={vehicles}
              accounts={accounts}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              selectedGroup={selectedGroup}
              onSelectGroup={setSelectedGroup}
              selectedActivity={selectedActivity}
              onSelectActivity={setSelectedActivity}
              selectedBks={selectedBks}
              onSelectVehicle={(bks) => {
                setSelectedBks(bks);
                if (!isDesktopViewport) {
                  setIsPanelOpen(false);
                }
              }}
              isLoading={isLoading}
              isOpen={isPanelOpen}
              onToggleOpen={setIsPanelOpen}
              summary={fleet?.summary}
            />

            <VehicleDetailDrawer
              vehicle={selectedVehicle}
              onClose={() => setSelectedBks(null)}
              onOpenHistory={handleOpenHistoryFor}
            />
          </div>
        )}

        {activeView === 'table' && (
          <FleetTableView
            vehicles={vehicles}
            accounts={accounts}
            onShowOnMap={handleShowOnMap}
            onShowHistory={handleOpenHistoryFor}
          />
        )}

        {activeView === 'history' && (
          <RouteHistoryView
            vehicles={vehicles}
            accounts={accounts}
            initialBks={historyTargetBks}
            onFleetUpdated={(updated) => setFleet(updated)}
            onBackendConfigChanged={loadInitialStatus}
            onOpenSettings={() => setActiveView('settings')}
          />
        )}

        {activeView === 'settings' && (
          <PortalSettingsView
            accounts={accounts}
            onFleetUpdated={(updated) => setFleet(updated)}
            onBackendConfigChanged={loadInitialStatus}
          />
        )}
      </main>
    </div>
  );
}
