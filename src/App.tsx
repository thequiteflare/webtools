import { useState, useEffect, useRef, useCallback } from "react";
import { Header } from "./components/layout/Header";
import { Sidebar } from "./components/layout/Sidebar";
import { Dashboard } from "./components/dashboard/Dashboard";
import { ToolViewer } from "./components/layout/ToolViewer";
import { CommandMenu } from "./components/layout/CommandMenu";
import { KeyboardShortcutsModal } from "./components/layout/KeyboardShortcutsModal";
import { useTheme } from "./hooks/useTheme";
import { usePWAInstall } from "./hooks/usePWAInstall";
import { TOOLS } from "./config/tools";
import { APP_VERSION } from "./config/version";
import { applyDocumentSeo } from "./lib/seo";
import type { ToolCategory } from "./types/tool";

function resolveToolIdFromLocation(): string | null {
  if (typeof window === "undefined") return null;

  const rawHash = window.location.hash.replace("#", "");
  const hash = rawHash.split("?")[0];
  if (hash && TOOLS.some((t) => t.id === hash)) {
    return hash;
  }

  const pathSegment = window.location.pathname.replace(/^\/+|\/+$/g, "").split("/")[0];
  if (pathSegment && TOOLS.some((t) => t.id === pathSegment)) {
    return pathSegment;
  }

  return null;
}

export function App() {
  const { theme, toggleTheme } = useTheme();
  const { isInstallable, promptInstall } = usePWAInstall();
  const [selectedCategory, setSelectedCategory] = useState<
    ToolCategory | "all"
  >("all");
  const [selectedToolId, setSelectedToolId] = useState<string | null>(resolveToolIdFromLocation);
  const [isCommandOpen, setIsCommandOpen] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const mainContentRef = useRef<HTMLElement>(null);

  // Sync with browser URL path & legacy hash
  useEffect(() => {
    const normalizeHashIfTool = () => {
      if (!window.location.hash) return;
      const rawHash = window.location.hash.replace("#", "");
      const [hashId, hashQuery] = rawHash.split("?");
      if (hashId && TOOLS.some((t) => t.id === hashId)) {
        const nextUrl = hashQuery ? `/${hashId}?${hashQuery}` : `/${hashId}`;
        history.replaceState(null, "", nextUrl);
      }
    };

    const syncFromLocation = () => {
      const resolved = resolveToolIdFromLocation();
      normalizeHashIfTool();
      setSelectedToolId(resolved);
    };

    normalizeHashIfTool();

    window.addEventListener("popstate", syncFromLocation);
    window.addEventListener("hashchange", syncFromLocation);
    return () => {
      window.removeEventListener("popstate", syncFromLocation);
      window.removeEventListener("hashchange", syncFromLocation);
    };
  }, []);

  const handleSelectTool = useCallback((id: string | null) => {
    setSelectedToolId(id);
    const targetPath = id ? `/${id}` : "/";
    if (window.location.pathname !== targetPath || window.location.hash) {
      history.pushState(null, "", targetPath);
    }
    requestAnimationFrame(() => {
      mainContentRef.current?.focus({ preventScroll: false });
    });
  }, []);

  // Global keyboard shortcuts
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      if (target.isContentEditable) return true;
      return Boolean(target.closest(".cm-editor"));
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsShortcutsOpen(false);
        setIsCommandOpen((prev) => !prev);
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const key = e.key.toLowerCase();
        if (key === "h") {
          e.preventDefault();
          handleSelectTool(null);
          return;
        }
        if (key === "t") {
          e.preventDefault();
          toggleTheme();
          return;
        }
        if (key === "m") {
          e.preventDefault();
          setIsSidebarOpen((prev) => !prev);
          return;
        }
      }

      if (isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      if (e.key === "/" && !isCommandOpen && !isShortcutsOpen) {
        e.preventDefault();
        setIsCommandOpen(true);
      } else if (e.key === "?" && !isCommandOpen) {
        e.preventDefault();
        setIsShortcutsOpen((prev) => !prev);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleSelectTool, isCommandOpen, isShortcutsOpen, toggleTheme]);

  const activeTool = selectedToolId
    ? TOOLS.find((t) => t.id === selectedToolId)
    : null;

  useEffect(() => {
    applyDocumentSeo(activeTool);
  }, [activeTool]);

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground transition-colors duration-150">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-xl focus:bg-primary focus:text-primary-foreground focus:text-xs focus:font-semibold focus:shadow-lg"
      >
        Skip to main content
      </a>

      {/* Header */}
      <Header
        onOpenCommand={() => setIsCommandOpen(true)}
        onOpenShortcuts={() => setIsShortcutsOpen(true)}
        onSelectTool={handleSelectTool}
        theme={theme}
        onToggleTheme={toggleTheme}
        isSidebarOpen={isSidebarOpen}
        onToggleSidebar={() => setIsSidebarOpen((prev) => !prev)}
        isInstallable={isInstallable}
        onInstall={promptInstall}
      />

      {/* Main Body */}
      <div className="flex-1 flex max-w-7xl w-full mx-auto px-4 sm:px-6">
        {/* Sidebar Navigation */}
        <Sidebar
          selectedCategory={selectedCategory}
          onSelectCategory={setSelectedCategory}
          selectedToolId={selectedToolId}
          onSelectTool={handleSelectTool}
          isOpen={isSidebarOpen}
          onClose={() => setIsSidebarOpen(false)}
        />

        {/* Content Area */}
        <main
          id="main-content"
          ref={mainContentRef}
          tabIndex={-1}
          className="flex-1 min-w-0 py-6 sm:px-6 md:px-8 focus:outline-none"
        >
          {activeTool ? (
            <ToolViewer
              tool={activeTool}
              onBack={() => handleSelectTool(null)}
              onSelectCategory={setSelectedCategory}
            />
          ) : (
            <Dashboard
              selectedCategory={selectedCategory}
              onSelectCategory={setSelectedCategory}
              onSelectTool={handleSelectTool}
              isInstallable={isInstallable}
              onInstall={promptInstall}
            />
          )}
        </main>
      </div>

      {/* Global Command Palette */}
      <CommandMenu
        isOpen={isCommandOpen}
        onClose={() => setIsCommandOpen(false)}
        onSelectTool={handleSelectTool}
      />

      {/* Keyboard Shortcuts Help Modal */}
      <KeyboardShortcutsModal
        isOpen={isShortcutsOpen}
        onClose={() => setIsShortcutsOpen(false)}
      />

      {/* Footer */}
      <footer className="border-t border-border/80 bg-card/40 py-6 text-center text-xs text-muted-foreground">
        <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-3">
          <p>Webtools v{APP_VERSION} — Free & Open Source</p>
          <p className="flex items-center gap-1 font-mono text-[11px]">
            Zero servers • Zero tracking • Zero analytics
          </p>
        </div>
      </footer>
    </div>
  );
}

export default App;
